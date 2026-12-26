# Security model

Kontama controls Docker, and controlling Docker means controlling the host. Whoever can deploy a stack can mount the host's root folder into a container. So the most important protection is who can sign in and what each role may do. This page describes how Kontama checks that, and what it does to keep sessions, secrets and other hosts safe.

To report a vulnerability, follow [SECURITY.md](../../SECURITY.md).

## What is trusted

| | Trusted with |
|---|---|
| Admins | Everything, including the host's console and all settings |
| Editors | Running any stack, so in practice the host itself. Not Kontama's settings, users, hosts or logs |
| Viewers | Reading what the pages show. No changes, no shells |
| The main Kontama | Everything on every host it manages |
| A headless agent | Its own host. It can't reach other hosts or the main Kontama's data |
| A full instance used as a host | Its own host. It sees the account the main Kontama signs in with |

The Docker socket gives root on the host, so the Kontama container is as powerful as root there.

## Sessions

### Signing in

- Local passwords are hashed with bcrypt.
- Failed sign-ins are limited per address and per account (`backend/rate-limiter.ts`). An address may fail 30 times in 15 minutes. An account waits 30 seconds after its fifth failure in a row, and twice as long after each further one, up to 15 minutes. A successful sign-in resets the account's count. Only failures count, so normal use never locks anyone out.
- With single sign-on (`backend/oidc.ts`), Kontama runs the OpenID Connect authorization code flow with PKCE, a state and a nonce. It checks the ID token itself: signature against the provider's keys, issuer, audience, expiry and nonce. New accounts can be limited to e-mail domains; only an address the provider marks as verified counts, unless a setting accepts addresses the provider says nothing about. Second factors are left to the provider. The last active local admin can't be removed, turned off or demoted (`backend/users.ts`), so a broken provider locks nobody out.

### The session token

A session token is a JWT signed with a secret made at first start and kept in the database (`backend/sessions.ts`). It carries:

- a session id, the same for the whole sign-in, renewals included;
- a short hash of the user's password hash, so changing the password ends the user's other sessions;
- an expiry: 24 hours by default, or 30 days with "Remember me", both set under Sign-in & SSO. An open tab renews the token while it's in use.

Logging out stores the session id in `session_revoked`, so a copied token stops working too.

### The cookie

The token lives only in an HttpOnly cookie (`kontama_session`), out of reach of page scripts (`backend/session-cookie.ts`):

- Socket events can't set cookies. An event that signs in therefore answers with a **ticket** that is valid for one minute and works once. The browser trades it for the cookie at `POST /api/session`.
- The socket.io handshake then carries the cookie, and the `loginByCookie` event signs the socket in with it. Single sign-on sets the cookie directly in its callback.
- The cookie is `SameSite=Strict`, and `Secure` when the browser reached Kontama over HTTPS, directly or through a trusted proxy.

### Origin check

The socket.io handshake and `/api/session` accept browsers only when their `Origin` header names the host they connected to. This keeps other sites' pages from using a signed-in browser. A reverse proxy that rewrites the `Host` header breaks this check; `KONTAMA_WS_ORIGIN_CHECK=bypass` turns it off, and the server logs a warning when it is off.

## Roles

`backend/permissions.ts` lists every socket event with the lowest role that may send it. A middleware in `kontama-server.ts` checks it before any handler runs:

- Before sign-in, only the sign-in events pass.
- An event that isn't listed needs admin, so a new event is never open to more users than intended. The server logs such events when the first browser connects, and the UI tests fail on that log line.
- For `agent(endpoint, event, ...)`, the real event name is checked, also when the event goes on to another host. The check is made here, for the real user.
- The host console needs admin, even to watch it.
- `Stack.up` is the only place that runs `docker compose up` for a stack. With enforcement on it needs the result of the check (`Stack.gate`), checks again what changed since, and adds `--pull never --no-build`.
- Deploying past enforcement (`force: true`) needs admin and a reason, and goes into the audit log.
- A denied event is answered with `permissionDenied` and written to the audit log.

The interface hides or greys out what a role can't do, but that is only for convenience: the server decides.

## Downloads and uploads

Files go over HTTP, not the socket: volume backups, files in volumes, and SBOMs (`backend/backup-transfer.ts`, `backend/sbom.ts`). The browser first asks for a **ticket** over its signed-in socket, so the role check applies. A ticket names one object, lasts 5 minutes and works once, so a link copied from the browser history or a log is useless. The routes are rate limited per address.

Files inside volumes are read and written through a short-lived helper container that mounts only that volume. Paths are passed as arguments and checked so they stay inside the volume.

## Headers

Every response carries (`backend/security-headers.ts`):

- a **Content-Security-Policy** that allows scripts only from Kontama itself, with no inline scripts and no `eval`. Inline styles stay allowed, because the editor, the terminal and the icons add style elements at run time. Images may come from any HTTPS address, for template logos. Violations are reported to `/api/csp-report` and logged once each;
- `frame-ancestors 'none'` and `X-Frame-Options: DENY`, unless `KONTAMA_FRAME_ANCESTORS` names sites that may embed Kontama;
- `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.

## Client addresses

Logs, the audit log and the rate limits need the browser's address. Behind reverse proxies it's in `X-Forwarded-For`, but only the entries added by trusted proxies can be believed. `KONTAMA_TRUST_PROXY` says how many proxies to trust (`backend/client-ip.ts`). The default is none, so a client can't fake its address by sending the header itself.

## Secrets at rest

| Secret | Where it is kept |
|---|---|
| Local passwords | bcrypt hashes in `user` |
| Session signing secret | `setting` table |
| Agent join tokens and agent secrets | SHA-256 hashes on the main Kontama. The agent keeps its secret in `agent-credentials.json` (mode 600) |
| Accounts for full instances | The password in `agent`, because the main Kontama has to sign in with it |
| Registry logins | Docker's own `config.json` or credential helper. Kontama doesn't store them itself |
| Git tokens | `git_repo`. They are never sent to the browser, which only learns whether a repository has one |
| Single sign-on client secret | `setting` table |

The audit and server logs mask anything that looks like a secret: passwords in URLs, bearer tokens, `key=value` pairs with names like password or token, GitHub tokens and JWTs (`backend/mask.ts`).

Anyone who can read the data folder can read these. Back it up and protect it like the host's own secrets.

## Headless agents

- An agent opens no port. It dials out to the main Kontama over WebSocket, so the host needs no inbound access.
- It listens only on `127.0.0.1`, and only for its own bridge, which signs in with a random secret made at every start.
- A join token works once and for 24 hours. After joining, the agent proves itself with an id and a secret. The main Kontama keeps only the secret's hash and compares it in constant time.
- Removing a host ends its connection, and its secret no longer works. A second process with the same key replaces the first, which is told so and stops.
- Each session on an agent runs as the browser's user with that user's role, so the agent checks permissions again.
- Self-update runs only on request from the main Kontama, pulls only the image the agent was started from, and recreates only its own compose service.

See [Agents and hosts](agents.md) for the protocol.

## Supply chain

Release and nightly images are signed with keyless cosign (Sigstore) and carry a build provenance attestation from GitHub Actions. The workflow verifies both before it finishes. The user guide shows how to [verify an image](../user/updating.md#verify-the-kontama-image). Workflow actions are pinned to commit hashes, and the base images in the Dockerfile are pinned to digests.
