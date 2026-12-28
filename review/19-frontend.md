# 19 — Frontend (Vue)

**Files reviewed:** `frontend/src/mixins/socket.ts`, `frontend/src/router.ts`,
`frontend/src/sso-handoff.ts` (removed since), `frontend/src/components/stack/StackHeader.vue`,
`StackServices.vue`, `frontend/src/pages/ImageDetail.vue`, `frontend/src/components/images/images.ts`,
`frontend/src/components/signatures/signatures.ts`, `frontend/src/components/templates/TemplateDialog.vue`,
`frontend/src/components/git/*`, `frontend/src/components/Terminal.vue`, plus a sweep of all
`:href` bindings and raw-HTML sinks.

Added in the check of 2026-12-22: `Login.vue`, `Setup.vue`, `HostsCard.vue`, `Users.vue`, `Account.vue`,
`Jobs.vue`, `EnforcementDialog.vue`, `VolumeFiles.vue`, `tasks.ts` and parts of `Compose.vue`, `Networks.vue`, `Volumes.vue`
and `VolumeBackups.vue`. The other components were only searched for raw HTML, `eval`, link targets and
`localStorage`, not read one by one.

Added in the check of 2026-12-28: `hosts.ts`, `HostSwitcher.vue`, `components/containers/*`, and the
changes since `c73b725` in the other components.

Done well: there is **no `v-html`, `innerHTML`, `insertAdjacentHTML` or `document.write`**
anywhere, so server data (logs, compose files, image labels, scan findings, catalog texts) is
always rendered as text. Links built from image labels and provenance are filtered to `http(s)`
(`ociInfo`, `safeUrl`). Template "source" links come from validated `https` URLs or fail earlier.
xterm's link addon is disabled. Hiding pages by role is only cosmetic, but the server enforces
every role check (area 2), which is the right place.

---

## 19.1 "Log out" doesn't end the session, and non-admins get a "permission denied" — Medium (bug)

**Status: ✅ Fixed.** New public `logout` handler: revokes the session, disconnects the socket and every other tab using the same session (`sessionEnded`), and writes a `logout` audit entry instead of `permission_denied`. The UI reloads to the sign-in page. e2e: `review.js`.

`logout()` emits `"logout"` and then deletes the token locally:

```ts
logout() {
    socket.emit("logout", () => { });
    this.storage().removeItem("token");
```

The backend has **no `logout` handler** (no `socket.on("logout")` anywhere). Consequences:
- **The socket stays authenticated.** `socket.userID`/`userRole` stay set on the server. On a
  shared or kiosk computer, the next person can open the dev tools in the "logged out" tab and
  emit any event (`getStack`, `terminalInput`, `deployStack`) as the previous user, until the tab
  is closed.
- **The token stays valid forever.** Tokens have no expiry (1.1) and nothing revokes them, so a
  copy taken earlier (XSS, extension, backup of the browser profile) keeps working after logout.
- **Non-admins are "denied".** `logout` isn't in `permissions.ts`, so it counts as admin-only.
  Every viewer/editor logout writes `Denied logout for user …` to the server log and a
  `permission_denied` entry to the audit log, which is false alarm noise in the security trail
  (see 2.7).

**Fix:** add a public `logout` handler that clears `userID`/`userRole`, leaves all rooms and
terminals, and (ideally) revokes the token. A per-user token version, bumped on logout and
password change, also fixes 1.14. Add `logout` to `PUBLIC_EVENTS`.

## 19.2 The never-expiring token is kept in `localStorage` by default — Medium (design)

**Status: ✅ Fixed.** The token in `localStorage` now expires (30 days by default, adjustable down to 7) and is revoked on logout. It now lives in an `HttpOnly; SameSite=Strict` cookie (`Secure` over HTTPS, also behind a trusted proxy), out of reach of page scripts: sign-ins answer with a one-time ticket that `POST /api/session` trades for the cookie (Origin checked, one use, one minute), and the socket signs in with the handshake's cookie (`loginByCookie`). Without “Remember me” it's a browser-session cookie. A token stored by an older version moves into the cookie once and is removed. Not done: “Remember me” off by default for admins. e2e: `session.js`.

`remember` defaults to **on** (`localStorage.remember !== "0"`), so the JWT goes into
`localStorage`. It has no expiry and survives browser restarts. Anything that can run script on
the origin (an XSS, a malicious or compromised browser extension, a shared profile) can read it
and keep a permanent session, including an admin one, which is root on every host (5.2, 7.x).
The SSO handoff puts the token in a URL fragment first (3.5), which adds history/referrer
exposure.

**Fix:** give tokens a lifetime (e.g. 7–30 days with sliding renewal) and server-side
revocation (19.1). Consider an `HttpOnly; Secure; SameSite=Strict` cookie for the socket.io
handshake instead of a token readable by JavaScript. Default "remember me" to off for admin
accounts.

## 19.3 `x-dockge.urls` links are not limited to http(s) — Low

`StackHeader.vue` turns every entry of `x-dockge.urls` from the compose file into
`<a :href="item.url">`, without checking the scheme. Vue 3 does not sanitize `href`, so a stack
can carry a `javascript:` URL. The compose file comes from
editors, linked **Git repositories** (anyone with push access, not necessarily a Kontama user)
and templates.

Today the links have `target="_blank" rel="noopener"`, and modern browsers don't run a
`javascript:` URL in a new noopener tab (the new tab has an opaque origin). The Content-Security-Policy (19.4) blocks `javascript:` URLs too, and the session token is no longer readable by scripts (19.2). So this is not exploitable as-is. It is still worth closing, because a link can carry any other scheme. The other link sources were already filtered for
this exact reason.

**Fix:** filter with the existing `safeUrl()` (`/^https?:\/\//`) and show non-http entries as
plain text.

## 19.4 No Content-Security-Policy as a safety net — Low

**Status: ✅ Fixed.** The server sends a Content-Security-Policy with every response: scripts only from Kontama itself (no inline scripts, no eval), inline styles allowed (CodeMirror, xterm.js and Font Awesome add them at run time), images from Kontama, `data:` and `https:` (template logos), the socket only to the same origin, `object-src 'none'`, `base-uri`/`form-action 'self'`. Framing is forbidden (`frame-ancestors 'none'` and `X-Frame-Options: DENY`); `KONTAMA_FRAME_ANCESTORS` allows dashboards. Also `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. Browsers report blocks to `/api/csp-report`, logged once each; the UI test run fails on any. The logo in the sidebar and setup page was an `<object>` and is an `<img>` now.

The server sends no CSP (1.9). With the `v-html`-free codebase the risk is low, but a CSP like
`default-src 'self'; img-src 'self' https: data:; connect-src 'self' wss:; frame-ancestors 'none'`
would limit any future XSS (no exfiltration to other hosts), stop clickjacking, and make the
remote template logos (9.7) an explicit choice. Vite's build output works with `script-src 'self'`.

## 19.5 A localStorage flag redirects the socket (and the token) to port 5001 — Info

**Status: ✅ Fixed.** The socket always connects to the page's own origin; `localStorage.dev` is gone. In development Vite passes `/socket.io` and `/api` on to port 5001, so the session cookie works as in production.

```ts
if (env === "development" || localStorage.dev === "dev") {
    url = location.protocol + "//" + location.hostname + ":5001";
```

With `localStorage.dev = "dev"` the app connects to port 5001 on the same hostname and sends the
stored token there (`loginByToken`). Setting the flag needs script access or a shared browser
already. But behind a reverse proxy, port 5001 on that hostname may be a *different* service, or
another user's on shared hosting. A development switch shouldn't be reachable in production
builds. Gate it on `import.meta.env.DEV` only.

## 19.6 `/setup` doesn't redirect on an instance that is already set up — Low (bug)

`Setup.vue:68` sends `needSetup` and waits for the answer, but no handler in the backend listens for that event. Opening
`/setup` on a running instance shows the form for a first account; sending it only gives an error.

**Fix:** answer the event (and add it to `PUBLIC_EVENTS`), or decide in the frontend from the `setup` event.
