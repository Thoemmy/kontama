# Code review: risks and bugs per stack / feature

Kontama's code is reviewed one area at a time. Each area has its own file
with findings, ranked by severity. An area is ticked once its code has
been read and its findings written down.

Severity:

- **High**: exploitable security issue, data loss, or a bug that breaks a
  main feature.
- **Medium**: security weakness that needs some precondition, or a bug
  that shows up in realistic use.
- **Low**: hardening, edge cases, maintainability.

Last checked against: `0b60c00` (2026-12-28). Most frontend components were only searched for known
risky patterns, not read one by one (see [19](19-frontend.md)).

## Areas

| # | Area | Main files | Findings | Status |
|---|------|------------|----------|--------|
| 1 | Core server, sockets and settings | `kontama-server.ts`, `socket-handler.ts`, `main-socket-handler.ts`, `settings.ts`, `database.ts`, `rate-limiter.ts`, `password-hash.ts`, `util-server.ts`, `env.ts`, `client-ip.ts`, `http-rate-limit.ts`, `security-headers.ts`, `session-cookie.ts`, `sessions.ts` | [01-core-server.md](01-core-server.md) | ✅ Done |
| 2 | Users, roles, permissions and audit log | `users.ts`, `permissions.ts`, `user-socket-handler.ts`, `audit.ts`, `action-reason.ts`, `models/user.ts` | [02-users-permissions-audit.md](02-users-permissions-audit.md) | ✅ Done |
| 3 | Single sign-on (OIDC) | `oidc.ts` | [03-oidc-sso.md](03-oidc-sso.md) | ✅ Done |
| 4 | Multi-host agents | `agent-manager.ts`, `agent-socket-handler.ts`, `agent-proxy-socket-handler.ts`, `manage-agent-socket-handler.ts`, `common/agent-socket.ts`, `agent-links.ts`, `agent-home.ts`, `agent-mode.ts`, `agent-stream.ts`, `agent-update.ts` | [04-agents-multi-host.md](04-agents-multi-host.md) | ✅ Done |
| 5 | Stacks, compose editor and stack files | `stack.ts`, `stack-files.ts`, `docker-socket-handler.ts`, `files-socket-handler.ts`, `compose-hints.ts`, `stack-hardening.ts`, `common/compose-hints.ts`, `common/compose-yaml.ts`, `containers.ts`, `container-socket-handler.ts`, `stack-names.ts`, `common/stack-name.ts` | [05-stacks-editor-files.md](05-stacks-editor-files.md) | ✅ Done |
| 6 | Stack details, resources and logs | `stack-details.ts`, `container-health.ts`, `log.ts` | [06-stack-details-resources.md](06-stack-details-resources.md) | ✅ Done |
| 7 | Terminal and console | `terminal.ts`, `terminal-socket-handler.ts` | [07-terminal-console.md](07-terminal-console.md) | ✅ Done |
| 8 | Git sync | `git-sync.ts`, `git-socket-handler.ts` | [08-git-sync.md](08-git-sync.md) | ✅ Done |
| 9 | App templates | `templates.ts`, `template-socket-handler.ts` | [09-app-templates.md](09-app-templates.md) | ✅ Done |
| 10 | Images and image updates | `images.ts`, `image-updates.ts`, `stack-images.ts`, `update-compare.ts`, `image-socket-handler.ts` | [10-images-updates.md](10-images-updates.md) | ✅ Done |
| 11 | Registries | `registries.ts`, `registry-socket-handler.ts` | [11-registries.md](11-registries.md) | ✅ Done |
| 12 | Volumes, volume files and backups | `volumes.ts`, `volume-files.ts`, `volume-backups.ts`, `backup-transfer.ts`, `backup-overview.ts`, `volume-socket-handler.ts` | [12-volumes-backups.md](12-volumes-backups.md) | ✅ Done |
| 13 | Networks | `networks.ts`, `network-socket-handler.ts` | [13-networks.md](13-networks.md) | ✅ Done |
| 14 | Scheduled jobs | `jobs.ts`, `job-socket-handler.ts` | [14-scheduled-jobs.md](14-scheduled-jobs.md) | ✅ Done |
| 15 | Vulnerability scans, SBOM and threat data | `scans.ts`, `sbom.ts`, `threat-intel.ts`, `tool-container.ts`, `scan-socket-handler.ts` | [15-scans-sbom-threat-intel.md](15-scans-sbom-threat-intel.md) | ✅ Done |
| 16 | Image signatures (cosign) | `signatures.ts`, `signature-socket-handler.ts` | [16-signatures.md](16-signatures.md) | ✅ Done |
| 17 | Enforcement | `enforcement.ts`, `enforcement-socket-handler.ts` | [17-enforcement.md](17-enforcement.md) | ✅ Done |
| 18 | Dashboard, activity and host overview | `dashboard-socket-handler.ts`, `activity.ts`, `host-overview.ts`, `check-version.ts`, `mask.ts` | [18-dashboard-activity.md](18-dashboard-activity.md) | ✅ Done |
| 19 | Frontend (Vue app) | `frontend/src/**` | [19-frontend.md](19-frontend.md) | ✅ Done |
| 20 | Build, Docker image, CI and scripts | `docker/`, `.github/workflows/`, `compose.yaml`, `extra/`, `package.json` | [20-build-docker-ci.md](20-build-docker-ci.md) | ✅ Done |

All 20 areas are reviewed.

## Most important findings

Fix these first (details and suggested fixes are in the linked files):

1. ✅ **5.1 Path traversal through stack names, up to `rm -rf`.** Stack names are only validated on
   save. `getStack` (viewers) and `deleteStack`, start/stop and the other actions accept names like
   `..` or `nextcloud/data`, so `deleteStack` can delete folders outside the stacks folder.
   [05](05-stacks-editor-files.md)
2. ✅ **12.1 Interrupted or slow uploads replace files with a truncated copy.** After the 60 s helper
   timeout, or when the browser aborts, `cat` sees EOF and the partial file is moved over the
   original. [12](12-volumes-backups.md)
3. ✅ **8.1 / 17.1 "Sync & deploy" from Git skips enforcement.** Blocked images start without a
   check or a log entry. [08](08-git-sync.md), [17](17-enforcement.md)
4. ✅ **3.1 With OIDC, anyone who can sign in at the provider gets an account.** This includes Google
   and IdPs with self-registration. [03](03-oidc-sso.md)
5. ✅ **1.1 / 19.1 / 19.2 Sessions never end.** JWTs have no expiry, logout has no server handler
   (the socket stays signed in), and the token sits in `localStorage` by default.
   [01](01-core-server.md), [19](19-frontend.md)
6. **5.2 The editor role is effectively root on the host**, and viewers can read secrets (2.3,
   7.1, 12.4). Role descriptions should say so. [05](05-stacks-editor-files.md), [02](02-users-permissions-audit.md)
7. ✅ **16.2 Unanchored signature identity regexes** (`alice@gmail.com` also matches
   `malice@gmail.com`). Still open: **16.1 registry passwords on cosign's command line**. [16](16-signatures.md)
8. ✅ **14.1 Backup retention deletes backups of other jobs**, and **12.3 "remove unused volumes"
   deletes named data volumes of stacks that are down**. [14](14-scheduled-jobs.md), [12](12-volumes-backups.md)
9. ✅ **20.1 / 20.2 Supply chain.** The image is built on Dockge's mutable base image, and the jobs
   that sign releases use actions pinned by tag. [20](20-build-docker-ci.md)
10. ✅ **5.11 A stack with one finished container counts as not running.** Updates are pulled but never
    started, and backups copy the volumes of running containers. [05](05-stacks-editor-files.md)
11. ✅ **12.13 "Remove unused volumes" can delete data of projects outside the stacks folder** while they
    are down. [12](12-volumes-backups.md)
12. **5.16 Stacks with upper case letters in the folder name never count as running.** Same effect as
    5.11: updates are pulled but not started, and backups don't stop the stack. [05](05-stacks-editor-files.md)

A recurring bug pattern is worth one shared fix: "`docker inspect` of all containers fails if one
container disappears in between" (6.1, 10.2, 12, 13.3). Another is "images are read from the
compose file without `global.env`/override files" (5.15 and 13.6 are open; fixed in 5.4, 10.3, 14.8 and 17.3).

## Fix log

Findings fixed after the review, one commit each. The finding itself is marked **Status: ✅ Fixed** in its file.

| Finding | Fix |
|---|---|
| [5.1](05-stacks-editor-files.md) Stack names are not validated outside `save` | Every stack action now goes through `Stack.getStack`, which accepts only a plain folder name (`^[a-zA-Z0-9_-]+$`) and answers "Stack not found" otherwise; `delete()` also checks that the folder is directly inside the stacks folder before `rm`. Tested in the e2e suite `review` (getStack/deleteStack/startStack with `..`, `../decoy`, `nextcloud/data`, `""`, …). |
| [12.1](12-volumes-backups.md) An interrupted or slow file upload replaces the file with a truncated copy | The upload route now requires `Content-Length` and passes it to the helper, which compares it with the bytes received and only then moves the file into place; otherwise the part file is removed and the answer is "The upload broke off; nothing was changed". A request that is aborted or fails stops the helper at once (before, it waited for the 60 s timeout). The timeout of an upload starts again whenever bytes arrive, so slow uploads of large files are no longer cut off. Tested in the e2e suite `review`. |
| [8.1](08-git-sync.md) "Sync and deploy" bypasses enforcement | `gitSyncStack` with deploy now calls `enforceStack(…, "git_deploy", { socket, force })` before `deploy()`, like every other deploy path, and takes the same `{ force }` option. A blocked image is logged as `enforce_blocked` and nothing starts; the stack page shows the enforcement dialog for "Sync & deploy" as for a deploy. Tested in the e2e suite `review` (Git stack with an image on the KEV list: blocked, logged, override logged, sync without deploy unchanged). |
| [17.1](17-enforcement.md) "Sync & deploy" from Git skips enforcement entirely | Same fix as [8.1](08-git-sync.md): `gitSyncStack` with deploy now calls `enforceStack(…, "git_deploy", { socket, force })` before `deploy()`, like every other deploy path, and takes the same `{ force }` option. A blocked image is logged as `enforce_blocked` and nothing starts; the stack page shows the enforcement dialog for "Sync & deploy" as for a deploy. Tested in the e2e suite `review` (Git stack with an image on the KEV list: blocked, logged, override logged, sync without deploy unchanged). |
| [17.2](17-enforcement.md) Every editor can "deploy anyway" | Admins only, as the README says. The permission check on the main host (before any handler, so also for remote hosts) treats every action sent with `{ force: true }` as the admin-only "deployAnyway": an editor gets "permission denied", logged in the audit log. Editors still see the enforcement dialog with the reasons, without the "… anyway" button and with the note "Only an admin can go ahead anyway." Tested in the e2e suite `review`. |
| [1.1](01-core-server.md) Session tokens (JWT) never expire | Tokens carry an expiry and a session id (`backend/sessions.ts`). 24 h without “Remember me”, 30 days with it, both set under Settings → Security → Sessions; an open tab renews its token (`renewToken`). Old tokens without expiry are refused (everyone signs in once after the update). Logging out revokes the session id (`session_revoked` table). e2e: `review.js`. |
| [3.4](03-oidc-sso.md) SSO session tokens never expire and survive removal at the provider | SSO sign-ins get the same expiring session token (with the login page's “Remember me”, passed as `/api/oidc/login?remember=`); after it expires the user goes through the provider again. e2e: `oidc.js`, `review.js`. |
| [19.1](19-frontend.md) "Log out" doesn't end the session, and non-admins get a "permission denied" | New public `logout` handler: revokes the session, disconnects the socket and every other tab using the same session (`sessionEnded`), and writes a `logout` audit entry instead of `permission_denied`. The UI reloads to the sign-in page. e2e: `review.js`. |
| [19.2](19-frontend.md) The never-expiring token is kept in `localStorage` by default | Partly: the token in `localStorage` now expires (30 days by default, adjustable down to 7) and is revoked on logout. An HttpOnly cookie was not done. |
| [1.14](01-core-server.md) `changePassword` leaves the current browser with a dead token | `changePassword` returns a fresh token for the same session. It also failed outright before (`user.resetPassword is not a function`: `doubleCheckPassword` returns a plain bean); it now uses `User.resetPassword`. e2e: `review.js`. |
| [3.1](03-oidc-sso.md) Anyone who can sign in at the provider gets an account | New setting “Allowed domains” in the single sign-on card (`oidcAllowedDomains`). With a list, an account is only made when the domain of the e-mail (not if the provider marks it `email_verified: false`) or of the username claim is listed; otherwise the sign-in is refused (“Your account's domain isn't allowed here”) and logged as `sso_login_failed`. An empty list means everyone, and the card then warns that anyone who can sign in at the provider gets an account with the default role. Existing accounts are not affected. e2e: `oidc.js`. |
| [2.2](02-users-permissions-audit.md) `reset-password` resets the first row, not an admin | `npm run reset-password` now asks for the username (it lists the local admins and offers the first one as default), or takes `--username <name>`. It refuses accounts from single sign-on, turns a turned-off account on again, and refuses passwords that are too weak, as the settings page does. Checked by hand against a copy of the test database (default admin, weak password refused, unknown name refused). |
| [16.2](16-signatures.md) Identity regexes are unanchored, so "contains" is enough | Kontama now anchors the pattern itself: cosign gets `^(?:pattern)$` (`wholeIdentity` in `backend/signatures.ts`), so it has to match the whole certificate identity; a rule that allows anything after a prefix ends in `.*`. A migration adds `.*` to saved patterns that started with `^` and had no end, so they keep meaning “starts with”; patterns without `^` now match exactly (fail closed). The dialog's example and hint say so. e2e: `signatures.js` (`github.com/nginx/` and `^https://github.com/nginx/` no longer accept the nginx workflow; `…/.*` does). |
| [14.1](14-scheduled-jobs.md) Backup retention deletes backups made by *other* jobs | Confirmed in the code. Backups now record the job that made them (`job` in the backup's JSON), and a job's retention counts only its own scheduled backups; backups from before the change (no job recorded) count for every job, as before. The backup overview ranks retention per job too. e2e: `jobs.js` (daily keep 1 and weekly keep 3 on the same volume: the daily job no longer removes the weekly backups). |
| [12.3](12-volumes-backups.md) "Remove unused volumes" deletes named data volumes of stacks that are down | Confirmed in the code. “Remove unused” now only takes anonymous volumes and leftovers of compose projects whose folder is gone from the stacks folder (`prunable` in `backend/volumes.ts`). Named volumes of stacks that are down stay, and the dialog says how many are kept; they can still be removed one by one or by choosing them. e2e: `voldetail.js`. |
| [20.2](20-build-docker-ci.md) GitHub Actions are pinned by tag, while the release job can sign images | All actions are pinned to a commit SHA with the version as a comment (same major versions; `setup-node` and the issue workflow's `checkout` moved from v3 to v4). Dependabot proposes new SHAs weekly (`.github/dependabot.yml`). The issue workflow's token is limited to `contents: read` and `issues: write`. README and workflow comments now recommend the identity `^https://github.com/Thoemmy/kontama/\.github/workflows/docker-release\.yml@refs/tags/v.*`, checked against the v1.0.0 certificate. The rule example in the UI still uses the owner (`^https://github.com/<owner>/.*`), because it is meant for any image of that owner. |
| [20.3](20-build-docker-ci.md) CI runs no tests, and installs differently from the release | CI installs with `npm ci` and a new job "UI tests" runs all e2e suites on every pull request and push to `master` (logs and screenshots attached on failure). `run.sh` also fails when the server warns about socket events missing from `permissions.ts`. Not done: separate unit tests; the e2e suites cover the listed functions through the UI and socket calls. |
| [20.1](20-build-docker-ci.md) The runtime image is built on someone else's mutable image | The base stage is built in this repository from `node:22-bookworm-slim` and `golang:1.27-bookworm`, both pinned by digest. It runs `apt-get upgrade`, installs Docker CLI and Compose from Docker's Debian repository, and updates the bundled npm to 11. Builds never take the base stage from the cache, Dependabot proposes new digests weekly, and the release check scans the built image with Trivy. |
| [19.4](19-frontend.md) No Content-Security-Policy as a safety net | The server sends a Content-Security-Policy with every response: scripts only from Kontama itself (no inline scripts, no eval), inline styles allowed (CodeMirror, xterm.js and Font Awesome add them at run time), images from Kontama, `data:` and `https:` (template logos), the socket only to the same origin, `object-src 'none'`, `base-uri`/`form-action 'self'`. Framing is forbidden (`frame-ancestors 'none'` and `X-Frame-Options: DENY`); `KONTAMA_FRAME_ANCESTORS` allows dashboards. Also `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. Browsers report blocks to `/api/csp-report`, logged once each; the UI test run fails on any. The logo in the sidebar and setup page was an `<object>` and is an `<img>` now. |
| [19.2](19-frontend.md) The never-expiring token is kept in `localStorage` by default | The session token is in an `HttpOnly; SameSite=Strict` cookie now; sign-ins hand out a one-time ticket that `POST /api/session` trades for it, the socket signs in with the handshake's cookie. Stored tokens of older versions move into the cookie once. |
| [1.12](01-core-server.md) Origin check bypass via legacy env variable | `UPTIME_KUMA_WS_ORIGIN_CHECK` is no longer read; if set, the server warns that it is ignored. The bypass is `KONTAMA_WS_ORIGIN_CHECK=bypass` now (documented, warned about at start-up), and the same Origin check guards `/api/session`, which sets the session cookie. |
| [3.5](03-oidc-sso.md) The long-lived session token travels in the URL | The callback sets the session cookie itself and redirects to `/`: no token in the address, the `Location` header or the history. `sso-handoff.ts` is gone. |
| [19.5](19-frontend.md) A localStorage flag redirects the socket (and the token) to port 5001 | The socket always connects to the page's own origin; `localStorage.dev` is gone. In development Vite passes `/socket.io` and `/api` on to port 5001, so the session cookie works as in production. |
| [12.11](12-volumes-backups.md) Download tickets can be used repeatedly and sit in URLs | Every download ticket works once (backups and volume files), so a link from history or a proxy log is useless; the routes are rate-limited (#69). |
| [15.8](15-scans-sbom-threat-intel.md) SBOM download links work for anyone for 5 minutes | The SBOM ticket is deleted on its first use; the route is rate-limited (#69). |
| [1.9](01-core-server.md) No HTTP security headers | Content-Security-Policy with frame-ancestors 'none' (or KONTAMA_FRAME_ANCESTORS), X-Frame-Options DENY, nosniff and Referrer-Policy same-origin on every response (#68). |
| [9.7](09-app-templates.md) Template logos load from any HTTPS host | Kept on purpose: the CSP (#68) allows img-src https: so catalog logos keep working; only admins choose the catalogs. Proxying logos can follow if needed. |
| [9.2](09-app-templates.md) `.env` values containing `$` are silently changed | envLine writes $ as $$ inside double quotes; checked against compose-go v2.18 dotenv: "Pa$$sw\"0\\rd" reads back as Pa$sw"0\rd. |
| [12.2](12-volumes-backups.md) Downloads are cut off after 60 seconds and the connection hangs | File and folder downloads use an idle timeout (one minute without bytes), the helper stops when the browser goes away, and a download that fails halfway breaks the connection so the browser shows it as failed. |
| [10.2](10-images-updates.md) One container that disappears makes every image look unused | usersByImage reads what docker inspect printed even when one container is gone; if nothing can be read, the Images page says so and counts no image as unused, and the cleanup job removes nothing. |
| [10.1](10-images-updates.md) "Remove all unused images" ignores the image pins | "Remove all unused images" removes the same images as the cleanup job (removableImages: unused and not pinned) one by one instead of docker image prune -a; the dialog lists only those, and pinned images are marked in the list answer. |
| [13.1](13-networks.md) "Prune networks" removes shared `external` networks while their stacks are down | "Remove unused networks" only removes networks compose made for a stack (project label) with nothing attached that no stack in the stacks folder declares as external; hand-made networks and other tools' networks stay and can be removed one by one. No more docker network prune. |
| [14.2](14-scheduled-jobs.md) Retention rotates out good backups even when new ones are empty or broken | Retention keeps an old backup (over 1 MB) while every kept backup is under 10 % of its size; the run ends as "warning" and names the volumes. Restore test before rotation not added. |
| [5.3](05-stacks-editor-files.md) Files tab may offer *used* data folders for deletion | The Files tab adds Docker Compose's own reading (docker compose config --format json, with the same --env-file options as deploys: global.env, override files, include, extends, ${VAR:?}, $$) to Kontama's; when compose can't read the file, nothing is deletable and the tab says why. include targets and override files count as used. |
| [1.3](01-core-server.md) `X-Forwarded-For` taken from the left | One function (client-ip.ts) for sockets and HTTP: with KONTAMA_TRUST_PROXY=n the address is the entry n places from the right of X-Forwarded-For; 0 (default) uses the TCP peer. The old trustProxy setting counts as one hop. |
| [1.2](01-core-server.md) Login rate limiter is global, not per client | Failed sign-ins are limited per client address (30 per 15 min) and per account (growing wait after 5). Successes don't count; the global limiter and its package are gone. |
| [1.4](01-core-server.md) Socket gate lets every event through before sign-in | The socket gate drops every event outside PUBLIC_EVENTS before sign-in and answers "You are not logged in."; handlers keep checkLogin. |
| [2.1](02-users-permissions-audit.md) The `role` column defaults to `admin` | A new migration changes the column default to viewer (existing rows unchanged; checked on a copy of the test database: rows, unique indexes kept, insert without role gets viewer). Every insert path names its role. |
| [3.3](03-oidc-sso.md) Unauthenticated SSO denial of service through the flow limit | Open sign-ins are limited to 10 per client address (FLOWS_MAX 10000 in all), checked before the discovery fetch; the HTTP rate limits (SSO, transfer, session) count per client address through trusted proxies, IPv6 per /56. e2e: oidc.js. |
| [3.2](03-oidc-sso.md) `state` is not bound to the browser (login CSRF) | /api/oidc/login sets kontama_sso (random, HttpOnly, SameSite=Lax, Path=/api/oidc, 10 min; reused for further tabs) and stores it in the flow; the callback refuses a missing or different value (constant-time compare) and records it in the audit log. e2e: oidc.js. |
| [2.6](02-users-permissions-audit.md) Audit log stores spoofable client addresses | `recordAudit` takes the address from `client-ip.ts`, which reads `X-Forwarded-For` from the right and only as far as `KONTAMA_TRUST_PROXY` allows (fixed together with 1.3). |
| [3.6](03-oidc-sso.md) Spoofable client address in SSO audit entries | `requestInfo` (`oidc.ts:471`) uses the same `client-ip.ts` as the sockets (fixed together with 1.3). |
| [7.3](07-terminal-console.md) "Another operation is already running" never reaches the browser | `Terminal.exec` rejects with an `Error` (`terminal.ts:249`), and `callbackError` answers every kind of error, so the browser gets the message. |
| [20.5](20-build-docker-ci.md) The "close incorrect issue" workflow can't work, and uses default permissions | The workflow and its script are deleted; blank issues are off in the issue settings. |
| [20.7](20-build-docker-ci.md) Legacy release scripts contradict the release workflow | The scripts are removed from `package.json`, along with `release-nightly` and the helpers in `extra/`. Images are only pushed by the GitHub workflows. |
| [12.13](12-volumes-backups.md) "Remove unused volumes" can delete data of projects outside the stacks folder | Only volumes of stacks deleted in Kontama after the volume was made count as leftovers, and only when no project or compose file names them. |
| [3.11](03-oidc-sso.md) The allowed-domains check also trusts the username claim | Only addresses the provider marks as verified count; a setting, off by default, accepts those of providers that never say so (Entra ID). |
| [5.11](05-stacks-editor-files.md) A stack with one finished container counts as not running | Updates, backups and auto-deploys ask whether any container runs, and start only the services that ran. |
| [10.3](10-images-updates.md) Update check ignores `global.env`, override files and include | Images come from `docker compose config` with the options of the deploy (`backend/stack-images.ts`). |
| [17.3](17-enforcement.md) The images checked are not always the images compose starts | Pull and build first, check, then `up --pull never --no-build` through one function, `Stack.up`, which checks again what changed. |
| [5.4](05-stacks-editor-files.md) Single-service actions ignore `global.env` and `.env` options | Starting, stopping and restarting one service uses the same options as the whole stack (`Stack.up`, `getComposeOptions()`). |
