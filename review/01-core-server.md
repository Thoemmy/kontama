# 1. Core server, sockets and settings

Files reviewed: `backend/index.ts`, `backend/kontama-server.ts`, `backend/router.ts`,
`backend/routers/main-router.ts`, `backend/socket-handler.ts`,
`backend/socket-handlers/main-socket-handler.ts`, `backend/util-server.ts`,
`backend/settings.ts`, `backend/database.ts`, `backend/rate-limiter.ts`,
`backend/password-hash.ts`, `backend/env.ts`, `backend/models/user.ts`,
`backend/migrations/*` (user/setting tables).

Added in the check of 2026-12-22: `backend/client-ip.ts`, `backend/http-rate-limit.ts`,
`backend/security-headers.ts`, `backend/session-cookie.ts`, `backend/sessions.ts`.

## Summary

The server is a socket.io app with a role gate in front of every event.
The gate and the handlers work, but authentication has a few weak spots:
session tokens never expire, the login rate limit is global and can be
both bypassed and abused, and client addresses are taken from a spoofable
header. Several smaller bugs are in error handling and settings.

## Findings

### 1.1 Session tokens (JWT) never expire — Medium

**Status: ✅ Fixed.** Tokens carry an expiry and a session id (`backend/sessions.ts`). 24 h without “Remember me”, 30 days with it, both set under Settings → Security → Sessions; an open tab renews its token (`renewToken`). Old tokens without expiry are refused (everyone signs in once after the update). Logging out revokes the session id (`session_revoked` table). e2e: `review.js`.

`User.createJWT` (`backend/models/user.ts:38`) signs `{ username, h }`
with no `exp` claim, and `loginByToken`
(`backend/socket-handlers/main-socket-handler.ts:76`) accepts any token
signed with the secret. A token is only invalidated when the user's
password hash changes (`h`) or the account is deactivated.

- A token stolen from `localStorage` (XSS, shared computer, backup of a
  browser profile) gives permanent access.
- For SSO accounts the password hash is random and never changes
  (`backend/users.ts:420`), so their tokens are valid forever even after
  the person is removed at the identity provider. Only deactivating the
  account in Kontama stops them.

**Fix:** add `expiresIn` (for example 7–30 days, refreshed on use), and
store a per-user `token_version` to revoke sessions without a password
change.

### 1.2 Login rate limiter is global, not per client — Medium

**Status: ✅ Fixed.** Failed sign-ins are limited per client address (30 per 15 min) and per account (growing wait after 5). Successes don't count; the global limiter and its package are gone.

`loginRateLimiter` (`backend/rate-limiter.ts:61`) is one bucket of 20
attempts per minute for the whole server, and successful logins also
consume tokens.

- **Lockout / DoS:** one client sending 20 bad logins per minute keeps
  every real user from signing in.
- **Brute force still possible:** 20/min is ~28,800 guesses per day
  against a chosen account with no per-account backoff.
- `loginByToken` is not rate limited at all (cheap to call, but every call
  logs at `info` and `error` level → log flooding).

**Fix:** key the limiter by client IP *and* by username, only count
failures, and add exponential backoff per account.

### 1.3 `X-Forwarded-For` taken from the left — Medium

**Status: ✅ Fixed.** One function (client-ip.ts) for sockets and HTTP: with KONTAMA_TRUST_PROXY=n the address is the entry n places from the right of X-Forwarded-For; 0 (default) uses the TCP peer. The old trustProxy setting counts as one hop.

`getClientIP` (`backend/kontama-server.ts:561`) returns the *first* entry
of `X-Forwarded-For` when `trustProxy` is set. The left-most value is
whatever the client sent; a proxy appends the real address on the right.
Any client can therefore choose the IP that ends up in the audit log and
in log lines. If the rate limiter is ever keyed by IP (see 1.2), it will
be bypassable the same way.

**Fix:** take the right-most address that is not a trusted proxy (or use
Express' `trust proxy` semantics with a configured hop count).

### 1.4 Socket gate lets every event through before sign-in — Medium (defence in depth)

**Status: ✅ Fixed.** The socket gate drops every event outside PUBLIC_EVENTS before sign-in and answers "You are not logged in."; handlers keep checkLogin.

The middleware at `backend/kontama-server.ts:326` calls `next()` for all
events when `socket.userID` is unset ("the handlers answer that
themselves"). Today every handler calls `checkLogin` (verified with a
scan of all `socket.on` / `agentSocket.on` handlers), but a single new
handler that forgets it becomes reachable without authentication — and
handlers run `docker` commands.

**Fix:** in the gate, reject every event that is not in `PUBLIC_EVENTS`
when there is no `userID`. Keep `checkLogin` in handlers as a second line.

### 1.5 First-run setup has a race and no input validation — Low/Medium

`setup` (`main-socket-handler.ts:44`):

- Checks `count === 0` and then inserts. Two concurrent `setup` calls can
  both pass the check and create two admin accounts (the attacker's and
  the owner's). Until setup is done, anyone who can reach the port can
  claim the instance — expected for this kind of app, but worth a warning
  in the README for exposed hosts.
- `username` is not validated (type, length, allowed characters), unlike
  `addUser` in `users.ts`. A non-string or empty username is stored.
- `passwordStrength(password)` throws a `TypeError` for non-string input;
  the error text is sent back to the client.

**Fix:** do the count check and insert in one transaction (or use a
unique "setup done" row), and reuse `USERNAME` / `checkPassword` from
`users.ts`.

### 1.6 `ValidationError` branch in `callbackError` is dead code — Low (bug)

`ValidationError extends Error` (`backend/util-server.ts:48`), so in
`callbackError` the `error instanceof Error` branch always matches first
and the `ValidationError` branch never runs. Clients never receive
`type: ERROR_TYPE_VALIDATION`, so any frontend logic that relies on it is
never triggered.

**Fix:** test `instanceof ValidationError` before `instanceof Error`.

### 1.7 `setSettings` accepts arbitrary keys (mass assignment) — Low

`setSettings` (`main-socket-handler.ts:374`) passes the whole client
object to `Settings.setSettings("general", data)`. New keys are created
with type `general`. It is admin-only and keys of other types are
skipped, but any key can be written, including ones that change security
behaviour and have no UI (for example `trustProxy`, which makes the
server trust `X-Forwarded-For`, see 1.3). Values are not type-checked.

**Fix:** use an allow-list with validators, as `setSetting` already does.

### 1.8 Disabling auth turns every visitor into the first admin — Low (by design, but risky)

With `disableAuth` (`kontama-server.ts:447`), every socket is logged in
as the first active admin. Combined with the console, the Docker socket
and remote hosts, this is full root on every connected host for anyone
who reaches the port. The setting only asks for the password when it is
switched on. Consider refusing `disableAuth` while multiple users or SSO
are configured, and showing a permanent warning banner.

### 1.9 No HTTP security headers — Low

**Status: ✅ Fixed.** Content-Security-Policy with frame-ancestors 'none' (or KONTAMA_FRAME_ANCESTORS), X-Frame-Options DENY, nosniff and Referrer-Policy same-origin on every response (#68).

The Express app (`kontama-server.ts:222`) sets no `X-Frame-Options` /
`Content-Security-Policy: frame-ancestors`, `X-Content-Type-Options` or
`Referrer-Policy`. The UI can be framed by another site (clickjacking of
buttons like "deploy anyway", "delete stack").

**Fix:** add `helmet` or set the headers manually; at least
`frame-ancestors 'none'`.

### 1.10 Debug log prints the TLS key passphrase (development mode) — Low

`log.debug("server", this.config)` (`kontama-server.ts:232`) logs the
whole config including `sslKeyPassphrase`. Debug lines are only printed
and kept for the logs page when `NODE_ENV=development`, so this only
matters for dev or test instances that use a real key — but nothing stops
someone from running with that setting.

### 1.11 Settings cache: `get` mutates its own parameter in the cleaner — Low

The interval created in `Settings.get` (`backend/settings.ts:35`) iterates
with `for (key in Settings.cacheList)`, re-using the function's `key`
parameter instead of a new variable. It works by accident (the closure is
only created once), but it is fragile. Also, settings that are missing in
the database are not cached (`JSON.parse(undefined)` throws), so every
lookup of an unset key hits the database.

### 1.12 Origin check bypass via legacy env variable — Low

**Status: ✅ Fixed.** `UPTIME_KUMA_WS_ORIGIN_CHECK` is no longer read; if set, the server warns that it is ignored. The bypass is `KONTAMA_WS_ORIGIN_CHECK=bypass` now (documented, warned about at start-up), and the same Origin check guards `/api/session`, which sets the session cookie.

`allowRequest` (`kontama-server.ts:265`) skips the WebSocket origin check
when `UPTIME_KUMA_WS_ORIGIN_CHECK=bypass`. The variable is undocumented
and named after another project; anyone who copies an old Uptime Kuma /
Dockge config may disable cross-site WebSocket protection without
knowing it.

### 1.13 Password hashing blocks the event loop — Low

`bcrypt.hashSync` / `compareSync` (`backend/password-hash.ts`) run
synchronously in socket handlers. Each call blocks the whole server
(~50–100 ms at cost 10). Under a login flood this stalls every socket and
terminal. Use the async variants.

### 1.14 `changePassword` leaves the current browser with a dead token — Low (bug)

**Status: ✅ Fixed.** `changePassword` returns a fresh token for the same session. It also failed outright before (`user.resetPassword is not a function`: `doubleCheckPassword` returns a plain bean); it now uses `User.resetPassword`. e2e: `review.js`.

After `changePassword`, the token stored in the browser carries the old
password hash and becomes invalid, but no new token is returned in the
callback. The current tab keeps working until the next reload, then the
user is unexpectedly signed out. Return a fresh token.

### 1.15 Usernames are case-sensitive in SQLite — Low

The migration uses `.collate("utf8_general_ci")`, which has no effect on
SQLite. Login (`username = ?`) and the `UNIQUE` index are case-sensitive,
while `addUser` checks `lower(username)`. `setup` and the database
constraint don't, so "Admin" and "admin" can coexist through setup or
direct inserts. Pick one rule (e.g. `COLLATE NOCASE`).

Update: accounts are now only added through `addUser` and `oidcUser`, which both compare `lower(username)`, so a second spelling needs a race or a direct insert. Signing in is still case-sensitive.

### 1.16 Failed sign-ins can lock out someone else — Low/Medium

`LoginGuard` (`rate-limiter.ts`) counts failures per username and makes the account wait after more
than five, for up to 15 minutes per further failure. The count is kept for 24 hours, and
the wait also applies to the right password. Anyone who can reach the sign-in page and knows a
username can therefore keep that account out with one wrong password every few minutes.

The limit per address has the same effect behind a reverse proxy when `KONTAMA_TRUST_PROXY` is not
set: every visitor then has the proxy's address, and 30 failures from anyone block all sign-ins
for the rest of the window.

**Fix:** count per username *and* address for the long waits, and keep only a short wait per username
alone. Warn in the log when `X-Forwarded-For` arrives while no proxy is trusted.

### 1.17 "Disconnect other clients" doesn't end their sessions — Low

`disconnectOtherSocketClients` (`main-socket-handler.ts:477`) closes the user's other sockets and writes
`sessions_signed_out` to the audit log, but revokes no session. The other browsers are
signed in again with their cookie as soon as the page is reloaded. The frontend doesn't use the event any more, so the audit entry would be the only effect.

**Fix:** remove the event, or revoke the user's other sessions as `logout` does.

### 1.18 Made-up CSP reports can hide real ones — Low

`/api/csp-report` (`security-headers.ts`) needs no sign-in and has no rate limit. It logs each distinct
report once and stops after 200 (`MAX_REPORTED`). Anyone who can reach the port can send 200 invented
reports; until the next restart, real blocks are then no longer logged.

**Fix:** use the HTTP rate limiter that the other public routes have, and forget old entries instead
of stopping at the limit.

### 1.19 Messages of up to 16 MB are read before sign-in — Low

`MAX_MESSAGE_BYTES` (`kontama-server.ts:85`) raises socket.io's limit from 1 MB to 16 MB, because answers from headless
agents can be large. The limit is one for the whole server, so it also holds for browsers that have not signed in. Every
message is received and parsed before the socket gate drops it. Someone who can reach the port can
open many connections, send large messages and use up memory and the event loop more easily than before.

**Fix:** limit connections without a sign-in per client address and close them after a short time, or give the agents a
socket.io server of their own (own `path`) with the higher limit and go back to 1 MB for browsers.
