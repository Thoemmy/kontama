# 4. Multi-host agents

Files reviewed: `backend/agent-manager.ts`, `backend/agent-socket-handler.ts`,
`common/agent-socket.ts`, `backend/socket-handlers/agent-proxy-socket-handler.ts`,
`backend/socket-handlers/manage-agent-socket-handler.ts`, `backend/models/agent.ts`,
the role gate in `backend/kontama-server.ts`.

Added in the check of 2026-12-22: `backend/agent-links.ts`, `backend/agent-home.ts`,
`backend/agent-mode.ts`, `backend/agent-stream.ts`, `backend/agent-update.ts`.

## Summary

The main host connects to each remote host as a socket.io client, logs in
with a stored account, and forwards events. The role check for the real
user happens on the main host, so the stored account usually has to be an
admin. The design works but stores remote admin passwords in plain text,
opens one remote login per browser tab, and trusts whatever the remote
sends back. Since the first review there is a second kind of host: headless
agents, which connect to the main host themselves with their own secret and
share one connection for all users.

## Findings

### 4.1 Remote host passwords are stored in plain text — Medium

`AgentManager.add` (`agent-manager.ts:83`) stores `url`, `username` and
`password` as-is in the `agent` table. Because roles are enforced on the
main host only (see `permissions.ts` header), the stored account on each
remote host needs the highest role any user should have there — in
practice admin. Anyone who obtains `data/kontama.db` of the main host
(backup, volume snapshot, a path traversal anywhere) gets admin — i.e.
root through Docker — on every connected host.

**Fix:** use per-host API tokens (scoped, revocable) instead of passwords,
and/or encrypt the column with a key that is not stored in the same file.
Document that the database file is as sensitive as root on all hosts.

Update: this now only concerns full Kontama instances added as hosts. Headless agents (`/agent-link`) have no password; the main host stores only a hash of their secret. The security model documents how sensitive the data folder is.

### 4.2 Every browser tab opens its own login to every remote host — Medium (bug)

There is one `AgentManager` per browser socket (`kontama-server.ts:318`),
and `connectAll` logs in to every remote host for each one. The remote host now limits only failed logins (1.2), so many tabs no longer lock each other out. What remains:

- a tab whose login failed keeps the host "offline", because the login is not retried until the socket reconnects;
- every tab costs one more connection and one password check (bcrypt, see 1.13) on every remote host.

**Fix:** keep one shared, authenticated connection per remote host in the
main server and multiplex browser requests over it, as headless agents already do (`agent-links.ts`).

### 4.3 Remote hosts can inject events into the browser — Low/Medium

`client.on("agent", ...args => this.socket.emit("agent", ...args))`
(`agent-manager.ts:214`) forwards *everything* a remote host emits to the
user's browser, including the `endpoint` field inside the payload, which
the remote host sets itself. A compromised or malicious remote host can
send data that the UI attributes to another host (for example a fake
stack list for the local host, or fake "update available" information),
and can trigger any client-side handler for `agent` events.

**Fix:** on the main host, overwrite `payload.endpoint` with the endpoint
the connection belongs to before forwarding, and only forward known event
names.

### 4.4 Credentials can travel over plain HTTP — Low

Remote URLs are not validated: `http://` is accepted, so the stored admin
password of the remote host is sent in clear text on every connect, and
every Docker action passes unencrypted. Warn (or refuse) for `http://`
URLs that are not on a private network, and support certificate pinning
for self-signed remote hosts.

### 4.5 `test()` keeps going after `reject()` — Low (bug)

In `AgentManager.test` (`agent-manager.ts:29`), `reject(...)` for "Invalid
Kontama URL" and "URL already exists" is not followed by `return`, so a
socket.io client is still created and a login attempt is made (consuming a
remote rate-limit token). `add()` also doesn't check for an existing row
with the same endpoint, so the same host can be stored twice
(`getAgentList` then silently keeps only one).

### 4.6 Removing a host leaves other sessions connected — Low

`remove` (`agent-manager.ts:97`) only disconnects the *current* socket's
client. The other browsers are told to refresh via
`disconnectAllSocketClients`, which closes their sockets and thus their
managers — this works, but it also forcibly reloads every user's page on
any host change (`addAgent`, `updateAgent`, `removeAgent`), losing unsaved
work in the editor for all users.

### 4.7 `updateAgent` has no input validation — Low

`updateAgent` (`manage-agent-socket-handler.ts:155`) passes `name`
(actually the URL) and `updatedName` straight to the database without
checking types or length. A non-string name is stored as `[object
Object]` or fails on store with a confusing error.

### 4.8 The version check for old agents mostly doesn't run — Low

The `info` handler (`agent-manager.ts:218`) checks `res.version`, but the
first `info` a server sends is with `hideVersion = true`
(`kontama-server.ts:340`), so `version` is `undefined` and
`semver.satisfies(undefined, "< 1.4.0")` is false. The check only runs on
the second `info` after login, so incompatible agents are briefly shown
as online and receive the stored password before being rejected.

### 4.9 Errors from proxied calls are swallowed — Low

In `AgentProxySocketHandler` (`agent-proxy-socket-handler.ts:43`), errors
(e.g. "Socket client not connected for endpoint") are only logged; the
callback is never called. The UI waits forever (spinners that never stop)
when a remote host is down. Call the trailing callback with
`{ ok: false, msg }`.

### 4.10 A join that breaks off leaves a host nobody can use — Low (bug)

On the first connection of a headless agent, the server inserts the `agent` row and marks the join token as
used (`agent-links.ts:139-149`) before the agent has received its secret. If the connection drops in between,
the agent has no secret and its token no longer works; the host stays in the list as offline and has to
be removed by hand. The check of the token and its update are also separate statements, so two connections
at the same moment can both use one token.

**Fix:** mark the token with one conditional update (`WHERE used_at IS NULL`), and let the token work
again until the agent has confirmed that it saved its secret.

### 4.11 A lost answer while changing the key locks the agent out — Low (bug)

`rotateAgentKey` (`agent-links.ts:537`) sends the new secret, waits up to 30 seconds and stores the new hash
only after the answer. The agent writes the new secret to its file before it answers (`agent-home.ts:174`).
If the answer is lost or late, the agent has the new key and the main host the old one. The open
connection goes on working, but the next one is refused, and the agent has to join again.

**Fix:** store the new hash next to the old one first, accept both, and drop the old one at the first sign-in
with the new key.

### 4.12 `/agent-link` has no rate limit — Low

The namespace is reachable without signing in. Every connection with an unknown join token writes an
`agent_join_refused` audit entry (`agent-links.ts:131`), so anyone who can reach the port can fill
the audit log (same effect as 2.7). The tokens themselves are too long to guess.

**Fix:** limit refused connections per client address, and write one audit entry per address and period.

### 4.13 An agent update can fail after it reported "started" — Low (bug)

The update helper (`agent-update.ts:81`) mounts the Docker socket and the compose project's working folder, but
passes all compose files of the project. Files outside that folder (`-f /other/place.yaml`, an `include` or an
`env_file` elsewhere) are missing in the helper, so `docker compose up` fails. The helper runs with
`-d --rm`, so its output is gone, and the main host has already shown "started".

**Fix:** mount the folders of all config files, keep the helper's log until it has been read, and report on the
main host when the agent hasn't come back with the new image after some time.

### 4.14 An instance that went offline still counts as signed in — Low (bug)

The `disconnect` handler for a full instance (`agent-manager.ts:206`) reports the host as offline but doesn't
clear its entry in `agentLoggedInList`. After a reconnect, calls are sent before the new login has finished
and fail with "You are not logged in.".

**Fix:** set the entry to `false` on `disconnect`.
