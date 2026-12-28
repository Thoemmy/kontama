# 2. Users, roles, permissions and audit log

Files reviewed: `backend/users.ts`, `backend/permissions.ts`,
`backend/socket-handlers/user-socket-handler.ts`, `backend/audit.ts`,
`backend/mask.ts`, `backend/activity.ts` (username cache),
`backend/migrations/2026-12-16-1000-user-roles.ts`,
`backend/migrations/2026-12-17-1000-user-oidc.ts`, `extra/reset-password.ts`.

Added in the check of 2026-12-22: `backend/action-reason.ts`.

## Summary

The role model is simple and mostly fail-closed (unlisted events need
admin). The main risks are the database defaulting new accounts to
`admin`, the password reset script picking an arbitrary account, a few
"viewer can see secrets" cases that follow from the "viewer sees
everything" rule, and the audit log being open to spoofed addresses and
flooding.

## Findings

### 2.1 The `role` column defaults to `admin` — Medium

**Status: ✅ Fixed.** A new migration changes the column default to viewer (existing rows unchanged; checked on a copy of the test database: rows, unique indexes kept, insert without role gets viewer). Every insert path names its role.

`2026-12-16-1000-user-roles.ts` adds
`role ... notNullable().defaultTo("admin")`. That was meant for accounts
that existed before roles, but the default stays forever: any code path
that inserts a user without a role (a future feature, a script, a manual
insert, a restore of an old dump) silently creates an admin. This is
fail-open.

**Fix:** after the backfill (`update({ role: "admin" })`), change the
default to `viewer` (or drop the default so inserts must name a role).

### 2.2 `reset-password` resets the first row, not an admin — Medium (bug)

**Status: ✅ Fixed.** `npm run reset-password` now asks for the username (it lists the local admins and offers the first one as default), or takes `--username <name>`. It refuses accounts from single sign-on, turns a turned-off account on again, and refuses passwords that are too weak, as the settings page does. Checked by hand against a copy of the test database (default admin, weak password refused, unknown name refused).

`extra/reset-password.ts:34` uses `R.findOne("user")`, i.e. the lowest
row. With several users this may be a viewer, an SSO account (which then
gets a password even though password login refuses it) or a deactivated
account. If the first admin was removed, the tool can't help the owner
regain access. It also doesn't re-activate an account or check password
strength.

**Fix:** ask for the username (or list admins), refuse `auth_source =
'oidc'`, set `active = 1`, and check the password with `checkPassword`.

### 2.3 Viewers can read secrets in stacks and logs — Medium (by design, worth a warning)

The "viewer sees everything" rule (`permissions.ts:31`) includes:

- `getStack` → full `compose.yaml` and `.env` content (database
  passwords, API keys).
- `terminalJoin` → following any terminal by name, including
  *interactive container shells* opened by editors (anything typed or
  printed there is visible), see area 7.
- `stackFiles`, `volumeFiles`, `gitStackDiff` → file names and diffs.

For a read-only "viewer" role this is a surprising amount of secret
access. Consider masking `.env` values for viewers, and limiting
`terminalJoin` for viewers to compose output terminals (not
`interactiveTerminal` sessions).

The logs of containers without a stack (`containerLogs`, new since the first review) are open to viewers too.

### 2.4 Last-admin protection has a race — Low

`updateUser` / `deleteUser` (`users.ts:155`, `users.ts:209`) look for another active admin with a password (`checkNotLastLocalAdmin`), then update in a separate statement. Two admins
demoting or deleting each other at the same time can both pass the check
and leave no active admin. Wrap the check and the update in a transaction.

### 2.5 Demotion keeps already-open sessions on remote hosts and shells — Low

`setUserRole` updates `socket.userRole` so new events are checked with the
new role. But resources opened under the old role stay: an interactive
shell started as editor keeps streaming output (only `terminalInput` is
re-checked), and remote host connections made by `connectAll` stay
connected. Consider disconnecting the user's sockets on any role change,
as is already done on deactivation.

### 2.6 Audit log stores spoofable client addresses — Low/Medium

**Status: ✅ Fixed.** `recordAudit` takes the address from `client-ip.ts`, which reads `X-Forwarded-For` from the right and only as far as `KONTAMA_TRUST_PROXY` allows (fixed together with 1.3).

`recordAudit` takes the IP from `server.getClientIP`, which uses the
left-most `X-Forwarded-For` entry when `trustProxy` is set (see 1.3). An
attacker can make their entries show any address, which undermines the
audit log's forensic value.

### 2.7 Audit log can be flooded by any signed-in user — Low

Every denied event writes a `permission_denied` row
(`kontama-server.ts:406`), and failed logins write `login_failed`. There
is no rate limit, and with retention set to "unlimited" the table grows
without bound. A viewer can script thousands of denied calls per second
to fill the disk and bury real entries.

**Fix:** rate-limit or aggregate `permission_denied` per user/event.

### 2.8 Audit masking is by key name and is both over- and under-eager — Low

`SECRET_KEY = /pass|token|secret|auth|credential|private|apikey|api_key/i`
(`audit.ts:79`):

- Over-eager: masks harmless keys like `author`, `authSource`,
  `oauthIssuer`, so useful detail is lost.
- Under-eager: secrets under other keys (`key`, `pem`, `publicKey` is fine
  but `cosignKey`, `sshKey`, `env`, `value`) are stored in plain text
  unless `maskSecrets` happens to match the value pattern. Signature rules
  and Git repositories are recorded with their whole input object
  (`saveSignatureRule`, `gitAddRepo`, `gitUpdateRepo` details).

**Fix:** record an explicit allow-list of fields per action instead of
masking a whole object.

### 2.9 `auditPage` runs a full-table `DISTINCT` on each page — Low

`auditPage` (`audit.ts:398`) loads the list of usernames with a
`DISTINCT` over the whole `audit` table on every page and every "load
more". With unlimited retention this becomes slow. Cache it, or add an
index on `username`.

### 2.10 Calls to all hosts at once are not audited — Low

`AgentProxySocketHandler` (`agent-proxy-socket-handler.ts:27-29`) skips `auditAgentCall` when the endpoint is
`ALL_ENDPOINTS`. The UI only uses this to refresh the stack list, but a hand-made call can send any event
the user's role allows. It then runs on every remote host with no entry in the main host's audit log.

**Fix:** allow only `requestStackList` for `ALL_ENDPOINTS`, or audit these calls like the others.
