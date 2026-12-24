# 17 — Enforcement (blocking images that fail checks)

**Files reviewed:** `backend/enforcement.ts`, `backend/agent-socket-handlers/enforcement-socket-handler.ts`,
and every caller of `enforceStack` / `enforcePulled` (`docker-socket-handler.ts`,
`image-socket-handler.ts`, `stack.ts`, `jobs.ts`, `git-socket-handler.ts`).

Done well: enforcement is off by default and settings are admin-only. A check that can't be made
(scan failed, registry/cosign error, image missing) **blocks** rather than allows. After a pull,
a blocked image is not left behind: its tag goes back to the previous image. Every block and
every "deploy anyway" is written to the activity log. Unattended paths (jobs, Git auto-deploy)
can't override.

Enforcement can only be as good as its inputs, so several findings point back to other areas:
10.3 (image list), 15.x (scan freshness and integrity) and 16.x (signature rules).

---

## 17.1 "Sync & deploy" from Git skips enforcement entirely — High

**Status: ✅ Fixed.** Same fix as [8.1](08-git-sync.md): `gitSyncStack` with deploy now calls `enforceStack(…, "git_deploy", { socket, force })` before `deploy()`, like every other deploy path, and takes the same `{ force }` option. A blocked image is logged as `enforce_blocked` and nothing starts; the stack page shows the enforcement dialog for "Sync & deploy" as for a deploy. Tested in the e2e suite `review` (Git stack with an image on the KEV list: blocked, logged, override logged, sync without deploy unchanged).

(Same issue as 8.1, repeated here because it defeats this feature.)
`gitSyncStack` with `deploy === true` calls `s.deploy(socket)` directly. `deploy()` runs
`docker compose up -d` with no `enforceStack` call. Only `deployUnattended()` (auto-deploy)
checks. Any editor clicking "Sync & deploy", or a script calling the event, starts blocked images
with no block, no "deploy anyway" prompt and no `enforce_override` entry in the activity log.

**Fix:** call `enforceStack(server, s, "git_deploy", { socket, force })` before `s.deploy()`,
and pass the "deploy anyway" flag through as the other handlers do. Better still, move the check
*into* `Stack.deploy/start/update` so no caller can forget it.

## 17.2 Every editor can "deploy anyway" — Medium (design)

**Status: ✅ Fixed.** Admins only, as the README says. The permission check on the main host (before any handler, so also for remote hosts) treats every action sent with `{ force: true }` as the admin-only "deployAnyway": an editor gets "permission denied", logged in the audit log. Editors still see the enforcement dialog with the reasons, without the "… anyway" button and with the note "Only an admin can go ahead anyway." Tested in the e2e suite `review`.

`decide()` lets any request that comes with a socket and `force: true` through
(`actor.force && actor.socket`). The handlers take `force` straight from the client options, so
every **editor** can override every block, including "unchecked" ones (the check couldn't run)
and trust-rule failures. The override is logged, but nothing stops it. As built, enforcement
guards against mistakes and against supply-chain changes during unattended updates. It is not a
policy that editors must follow, and the settings page should say so.

**Fix:** add a setting "only admins can deploy anyway" (or "nobody"). For signature failures in
particular, the override should be admin-only.

## 17.3 The images checked are not always the images compose starts — Medium

**Status: ✅ Fixed.** The images come from `docker compose config` (10.3), and a file compose can't read blocks. Missing images and those with a pulling `pull_policy` are pulled, `build:` services are built, then everything is checked, digests by the image they name. All starts go through `Stack.up`, which checks again what changed since and runs `up --pull never --no-build`. A tag that moves in the moment between that last check and compose reading it can still slip through. Starting one service now also checks the services it depends on (second part of 17.4); `restart` (first part) is still open. *Update* checks the images it changed, not ones that were already on the host.

`enforceStack()` builds its list with `stackImages(composeYAML, composeENV)` and checks those
references *before* compose runs. Several gaps follow:

- **Wrong or missing references** (10.3): services from `compose.override.yaml` or `include:`,
  and image names built from `global.env` variables, are not checked or resolve to a different
  name. A missing variable turns `${IMG}` into an empty string, and that service is silently
  skipped.
- **Pulls during `up`:** a service with `pull_policy: always` (or `daily`/`weekly`) makes
  `docker compose up` pull again *after* the check, so the image that runs was never checked.
- **Built images:** services with `build:` are checked only if an image of that name already
  exists. On a first deploy, or with `build:` and no `image:` at all, the built image is never
  scanned. `build: { dockerfile_inline: "FROM anything" }` therefore skips both the KEV and the
  trust check.
- **Race:** between the check and `up`, the image a tag points to can change (a scheduled update
  job, another user pulling, an auto-deploy).

**Fix:** resolve the images with `docker compose config --format json` and the same options as the
deploy. Run `up` with `--pull never` after enforcement has pulled what's missing (or reject
`pull_policy: always` while enforcement is on). For built services, build first, then scan the
built image before `up --no-build`.

Images that come from a YAML merge key (`<<: *anchor`) are skipped as well (10.3): `docker compose config` resolves them, `stackImages` doesn't, so such a service starts unchecked.

## 17.4 `restart` and service actions check different containers than they start — Low/Medium

- `restartStack` / `restartService` run `docker compose restart`, which restarts the
  **existing containers with the image they were created from**. `enforceStack` checks the image
  the *tag* points to now. A container created from a now-blocked image passes if the tag has
  moved on, and a good container is blocked if the tag has moved to a bad image.
- `startService` checks only the named service (`services = [ serviceName ]`), but
  `docker compose up -d <service>` also starts its `depends_on` services, whose images are not
  checked.

**Fix:** for `restart`, check the image IDs of the containers (`docker compose ps -q` + inspect).
For single-service starts, include the `depends_on` closure, or run with `--no-deps`.

## 17.5 Only *critical* CVEs on the KEV list block — Low/Medium (design)

```ts
const critical = [ ...new Set(scan.findings.filter(f => f.severity === CRITICAL).map(f => f.id)) ];
```

A large share of the KEV catalogue is rated **High**, not Critical (for example many browser,
library and appliance CVEs in the 7.x–8.x CVSS range that are being exploited). These never
block. Since the point of KEV is "known to be exploited", filtering again by severity removes
much of its value.

**Fix:** block every finding on the KEV list (or make the minimum severity a setting, default
"any").

## 17.6 Without the KEV list, the KEV check passes silently — Low

By design, "a missing KEV list (never downloaded, e.g. without internet) doesn't block". Combined
with 15.4 (one failed KEV download also stops EPSS), a host that can't reach `cisa.gov` runs with
the KEV part of enforcement silently off. `enforcementStatus()` returns `kevUpdated`, but the
deploy path doesn't warn.

**Fix:** when the KEV list is missing or older than a few days, show it on the enforcement
settings and as a warning in the deploy output.

## 17.7 What enforcement doesn't cover — Info

Worth documenting so users don't over-trust it:
- containers already running when enforcement is switched on (checked only at their next start),
- `restart: always/unless-stopped` containers that Docker restarts by itself (host reboot, daemon
  restart, crash loop),
- anything started outside Kontama's buttons: the host console (`mainTerminal`), container shells,
  `docker` on the host, other tools, and stacks that mount the Docker socket,
- stale data: scans and signature verdicts are reused (15.6, 16.4).
