# 3. Single sign-on (OIDC)

Files reviewed: `backend/oidc.ts`, `backend/users.ts` (`oidcUser`,
`freeUsername`), `backend/socket-handlers/user-socket-handler.ts` (OIDC
events), `frontend/src/sso-handoff.ts` (removed since), `frontend/src/mixins/socket.ts`
(token storage).

## Summary

The OIDC client is carefully written: PKCE, nonce, state, issuer/audience/
expiry checks, no `none` or HMAC algorithms, accounts linked by subject
only. The main gaps are around *who* may sign in (no restriction at all),
the `state` not being bound to the browser (login CSRF), an
unauthenticated way to block SSO, and long-lived session tokens handed
over in the URL.

## Findings

### 3.1 Anyone who can sign in at the provider gets an account — High (with public providers)

**Status: ✅ Fixed.** New setting “Allowed domains” in the single sign-on card (`oidcAllowedDomains`). With a list, an account is only made when the domain of the e-mail (not if the provider marks it `email_verified: false`) or of the username claim is listed; otherwise the sign-in is refused (“Your account's domain isn't allowed here”) and logged as `sso_login_failed`. An empty list means everyone, and the card then warns that anyone who can sign in at the provider gets an account with the default role. Existing accounts are not affected. e2e: `oidc.js`.

`oidcUser` (`backend/users.ts:406`) creates an account with the default
role for every subject the provider vouches for. There is no allow-list
of e-mail domains, groups, roles or a required claim. With providers the
README names — Google, or a Keycloak/Authentik realm with
self-registration — this means *any Google user on the internet* gets a
Kontama account. Even with the default role `viewer`, that person can read
every `compose.yaml` and `.env` (database passwords, API keys, see 2.3) on
every host. If an admin sets the default role to `editor` or `admin`, it is
remote code execution on all hosts (deploying a stack is root on the host).

**Fix:** add "allowed e-mail domains / groups / required claim" settings,
and/or make new SSO accounts *inactive* until an admin approves them. At
minimum, warn in the card when the default role is above viewer.

### 3.2 `state` is not bound to the browser (login CSRF) — Medium

**Status: ✅ Fixed.** /api/oidc/login sets kontama_sso (random, HttpOnly, SameSite=Lax, Path=/api/oidc, 10 min; reused for further tabs) and stores it in the flow; the callback refuses a missing or different value (constant-time compare) and records it in the audit log. e2e: oidc.js.

`flows` (`oidc.ts:75`) is a server-wide map keyed by `state`. The callback
only checks that the state exists, not that the *same browser* started the
flow. An attacker can start a sign-in, authenticate at the provider as
themselves, stop before following the callback, and send the callback URL
(`/api/oidc/callback?code=…&state=…`) to a victim. The victim is then
signed into the attacker's Kontama account; anything they do (paste a
secret into a stack, upload a backup) happens in an account the attacker
controls and can review.

**Fix:** set a short-lived, `HttpOnly`, `SameSite=Lax` cookie with a random
value at `/api/oidc/login` and store it in the flow; reject the callback
when the cookie doesn't match.

### 3.3 Unauthenticated SSO denial of service through the flow limit — Medium

**Status: ✅ Fixed.** Open sign-ins are limited to 10 per client address (FLOWS_MAX 10000 in all), checked before the discovery fetch; the HTTP rate limits (SSO, transfer, session) count per client address through trusted proxies, IPv6 per /56. e2e: oidc.js.

`/api/oidc/login` is public and adds a flow each time; at more than 1000
open flows it refuses all new sign-ins (`oidc.ts:509`) for up to 10
minutes. A single client can block single sign-on for everyone with 1000
GET requests every 10 minutes. Each request may also trigger a discovery
fetch to the provider.

**Fix:** bind flows to a cookie (see 3.2) and limit per client IP, or use
a signed, encrypted cookie to hold the flow state instead of server memory.

### 3.4 SSO session tokens never expire and survive removal at the provider — Medium

**Status: ✅ Fixed.** SSO sign-ins get the same expiring session token (with the login page's “Remember me”, passed as `/api/oidc/login?remember=`); after it expires the user goes through the provider again. e2e: `oidc.js`, `review.js`.

The callback issues the normal Kontama JWT (`User.createJWT`), which has no
expiry (see 1.1). For SSO accounts the password hash is random and never
changes, so the token stays valid until the account is deactivated in
Kontama. Disabling the user or changing their groups at the provider has
no effect on existing sessions. Provider-side MFA or conditional access
policies are only applied once.

**Fix:** give SSO sessions an expiry (for example the ID token's `exp` or a
fixed 8–24 h), after which the user must go through the provider again.

### 3.5 The long-lived session token travels in the URL — Low

**Status: ✅ Fixed.** The callback sets the session cookie itself and redirects to `/`: no token in the address, the `Location` header or the history. `sso-handoff.ts` is gone.

The callback redirects to `/#sso_token=<JWT>` (`oidc.ts:597`). The fragment
is not sent to servers, and `sso-handoff.ts` removes it from history, but
the full token is still in the `Location` header (visible to reverse
proxies that log responses, browser extensions, and debugging tools).
Because the token never expires (3.4), a leak is permanent.

**Fix:** redirect with a one-time, short-lived code and exchange it over
the socket for the session token.

### 3.6 Spoofable client address in SSO audit entries — Low

**Status: ✅ Fixed.** `requestInfo` (`oidc.ts:471`) uses the same `client-ip.ts` as the sockets (fixed together with 1.3).

`requestInfo` (`oidc.ts:409`) has the same left-most `X-Forwarded-For`
logic as `getClientIP` (see 1.3).

### 3.7 `nbf` is not checked — Low

`verifyIdToken` checks `exp` and `iat` but ignores `nbf`. Providers rarely
set it, but a token marked "not before" a future time would be accepted.

### 3.8 Provider-controlled text goes into logs and the audit log — Low

`error_description` from the callback query string (attacker-controlled,
no authentication needed) is written to the server log and the audit log
(`oidc.ts:610`). It is truncated to 200 characters, but anyone can create
`sso_login_failed` audit entries with arbitrary text, without limit.
Combined with 2.7 this is a way to flood the audit log without an account.

Update: the SSO routes are now limited to 60 requests per minute and client address. A callback with `error=` still writes an audit entry without belonging to a sign-in that Kontama started; check `state` first.

### 3.9 Client secret stored in plain text — Low

`oidcClientSecret` is stored as a plain setting in the SQLite file. Anyone
with a copy of `data/` (backups) gets it. Consider encrypting secrets at
rest with a key outside the database, or at least documenting it.

Update: `docs/technical/security-model.md` now describes what the data folder holds. The secret is still stored in plain text.

### 3.10 SSRF from the settings page — Low (admin only)

`testOidcProvider` fetches `<issuer>/.well-known/openid-configuration` for
any `https://` address (or `http://localhost`) and returns parts of the
error. An admin can use it to probe internal HTTPS services from the
Kontama host. Admins already have much more power, so this is low.

### 3.11 The allowed-domains check also trusts the username claim — Medium (depends on the provider)

**Status: ✅ Fixed.** Only an e-mail address with `email_verified: true` counts. For providers that never send the claim (Entra ID), the new setting *Accept unverified addresses* (`oidcTrustUnverified`, off by default) lets the address, or the username when there is none, count; one marked `email_verified: false` never does.

`domainAllowed` (`oidc.ts:206`) accepts a new account when the domain of the e-mail *or* of the username is
listed. The e-mail is dropped when the provider sends `email_verified: false`, but the username
(`oidc.ts:645`) is not: it may be `preferred_username`, which users can choose themselves at some providers,
or the same unverified e-mail again (`usernameClaim: "email"`, or the fallback to `email`). With such a
provider the list doesn't restrict who gets an account. An `email_verified` that is missing also counts
as verified.

**Fix:** check only the e-mail, and require `email_verified === true`. If the username has to count for
providers without that claim, make it a separate setting that is off by default.
