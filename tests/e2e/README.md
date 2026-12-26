# UI tests

Browser tests for the web interface, written with Playwright. They run against a real Kontama server, with a **fake `docker`**, so no Docker is needed and nothing on your machine is touched.

## Run them

```bash
npm ci
npx playwright install chromium   # once
npm run test:e2e                  # all suites, about 15 minutes
npm run test:e2e -- settings git  # only these
npm run test:e2e -- --group 2     # one of four groups of about the same length
```

Stop the dev server first: the tests use port 5001. They also use 5050 (Git server), 5055 and 5056 (registries), 5070 (single sign-on provider) and 8060 (Arcane catalog).

You also need `python3` and `git`. A few checks let the real `docker compose config` read a compose file: that needs the Docker CLI with the compose plugin, but no daemon. No suite needs internet access, only `docshots` does.

The frontend is built only when `frontend-dist` is missing. After you change the frontend, run `npm run build:frontend` first.

## What a run does

`run.sh` makes a fresh work folder, `tests/e2e/.work`, and then starts:

- the server, with a new database and the test admin (`admin` / `Sh0tsPassw0rd!x`) and a week of made-up CPU and memory history (`seed-start.mts`);
- a fake `docker` (`env/fakebin/docker` plus the `fake*.py` scripts) that answers from seed files: `images.seed`, `volumes.seed`, `networks.seed` and the volume contents in `fakevols.seed`;
- a fake registry for image update checks (`registry.js`), which also serves a small template catalog (`catalog.js`) in place of the one on GitHub (the `arcane` suite serves its own, `arcane.js`);
- a local Git server with test repositories (`gitsrv/server.js` and `gitreset.sh`).

The fixture stacks are copied from `env/stacks`. The suites in `suites/` then run one after another. Each prints `ok` or `FAIL` per check.

The output of each suite (`<suite>.log`), the screenshots and the server log (`server.log`) stay in `.work` until the next run.

After the suites, the run also fails if the server warned about socket events without a role in `backend/permissions.ts` (such events are admin only until they are listed). It also fails if the browser reported anything the Content-Security-Policy blocked (`CSP blocked` in `server.log`), apart from the `csp` suite's own self-test.

## In CI

The `UI tests` jobs in `.github/workflows/ci.yml` run on every pull request and every push to `master`: one job per group (`run.sh --group 1` to `4`), side by side, about 5 minutes each. A new suite goes into one of the groups at the top of `run.sh`; each group starts with a fresh server, so a suite must not rely on a suite of another group. When a job fails, its suite logs, the server log and the screenshots are attached to the run as `e2e-logs-<group>` for 7 days.

## Suites

| Suite | What it covers |
|---|---|
| `dash`, `health` | Home dashboard, container health |
| `stack`, `details`, `editor`, `logs8`, `update`, `history`, `hints`, `hardening` | Stack page: services, details and charts, editor, logs, update, metric history, compose hints, hardening checks and grades |
| `area`, `mobile5`, `interact`, `palette`, `theme`, `table`, `notify`, `reasons`, `governance` | Layout, phone layout, menus and dialogs, command palette, themes, data tables, notification centre, disabled actions, destructive actions |
| `containers` | Containers without a stack: list, actions, logs, roles, enforcement |
| `images`, `imagedetail`, `updates` | Images, the image page, image updates |
| `volumes`, `voldetail`, `files`, `transfer`, `picker`, `backups`, `networks` | Volumes and their files, backups, downloads and uploads, the storage picker, the backup overview, networks |
| `git`, `gitint`, `auto` | Git sync, its interval, auto-deploy |
| `templates`, `arcane` | App templates and catalogs |
| `settings`, `registries`, `jobs` | Settings pages, registry logins, scheduled jobs |
| `scans`, `security`, `sbom`, `signatures`, `enforcement` | Vulnerability scans, the Security page, package lists and SBOMs, image signatures, enforcement |
| `activity`, `logs`, `meta`, `objhistory` | Activity log, audit and server logs, who changed what on stack, image and volume pages |
| `users`, `oidc`, `session`, `csp`, `tlsca` | Users and roles, single sign-on, the session cookie, security headers, extra root certificates |
| `agents` | Headless agents: install, join, stacks through the link, files, update, new key, removal; the host switcher |
| `bugs`, `fixes16`, `review`, `rowactions` | Regressions, code review fixes, stack row actions |
| `docshots` | Not in a full run: the screenshots in `docs/img` |

## Adding a suite

Copy one that is close, put it in `suites/`, and add its name to one of the groups at the top of `run.sh` and to the table above. Use `process.env.E2E_WORK` for paths in the work folder, and log in with the test admin.

More on the test environment and writing suites: [Testing](../../docs/technical/testing.md).
