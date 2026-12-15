# Testing

Kontama is tested through its web interface. Playwright drives a real browser against a real Kontama server. The server talks to a **fake `docker`** that answers from seed files, so the tests need no Docker daemon and never touch your containers.

The short version of how to run them is in [tests/e2e/README.md](../../tests/e2e/README.md). This page explains how the test environment works and how to write a suite.

## Running

```bash
npx playwright install chromium   # once
npm run build:frontend            # after every frontend change
bash tests/e2e/run.sh             # everything, about 15 minutes
bash tests/e2e/run.sh git images  # only these suites
bash tests/e2e/run.sh --group 2   # one of the four CI groups
```

Stop `npm run dev` first: the tests use port 5001. They also use 5050 (Git server), 5055 and 5056 (registries), 5070 (single sign-on provider) and 8060 (template catalog). Two suites need internet access: `templates` loads the real Portainer catalog, and `arcane` downloads the Arcane registry once into `tests/e2e/.cache/`.

A few checks let the real `docker compose config` read a compose file. That needs the Docker CLI with the compose plugin, but no daemon.

Each suite prints `ok` or `FAIL` per check, and `run.sh` prints one line per suite:

```
✓ networks: 24 passed (18 s)
✗ images: 30 passed, 1 failed (25 s)
    FAIL image removed  -> {"ok":false,"msg":"..."}
    --- last lines of images.log ---
```

Everything a run produced stays in `tests/e2e/.work/` until the next run: each suite's output (`<suite>.log`), the server log (`server.log`), and the screenshots the suites take.

## The test environment

`run.sh` builds a fresh environment for every run:

| Part | Files | What it does |
|---|---|---|
| Work folder | `tests/e2e/.work/` | A copy of `tests/e2e/env/`, with fixture stacks in `dk-stacks/` and the server's data in `dk-data/` |
| Server | `env/seed-start.mts` | Starts Kontama with a new database and fills in a week of made-up CPU and memory history |
| Test admin | `env/setup-admin.js` | Creates `admin` / `Sh0tsPassw0rd!x` |
| Fake `docker` | `env/fakebin/docker` and `env/fake*.py` | Put first on the server's `PATH`. Answers `compose ls`, `ps`, `logs`, `stats`, `inspect`, `image`, `volume`, `network`, `pull`, `run` and so on from the seed files and from what earlier calls changed |
| Seed files | `images.seed`, `volumes.seed`, `networks.seed`, `fakevols.seed/` | Images, volumes, networks and the files inside volumes. Copied to `*.jsonl` and changed by the fake as the tests remove, pull or create things |
| Fake Trivy and cosign | `fakescan.py`, `fakecosign.py` | Run when the server starts a Trivy or cosign container. They return findings, package lists and signatures |
| Fake registry | `env/registry.js` | Tags and manifests for update checks, signatures, a registry that needs a login, and the KEV and EPSS feeds |
| Git server | `env/gitsrv/`, `gitreset.sh` | Test repositories for Git sync, reset before each Git suite |
| Single sign-on | `env/oidc.js` | A small OpenID Connect provider |
| Extra root certificate | made by `run.sh` | For the checks of `NODE_EXTRA_CA_CERTS` and the tool containers |

The fake records some calls in the work folder, for example `docker-calls.log` (compose `up` and `stop`) and `agent-update.log` (an agent's self-update). Suites read these files to check what the server did.

The `agents` suite starts a real headless agent (`backend/agent.ts`) as a second process with its own data folder. It joins the test server with a token from the Install agent dialog.

### After the suites

The run also fails when:

- the server warned about socket events without a role in `backend/permissions.ts`;
- the browser reported something the Content-Security-Policy blocked (`CSP blocked` in `server.log`), apart from the `csp` suite's own self-test.

## Groups and CI

The suites are split into four groups of about the same length at the top of `run.sh`. CI (`.github/workflows/ci.yml`) runs one job per group, side by side, on every pull request and every push to `master`. Each group starts with a fresh server, so a suite must not depend on a suite in another group. When a job fails, its logs and screenshots are attached to the run as `e2e-logs-<group>` for 7 days.

## Writing a suite

A suite is a plain Node script in `tests/e2e/suites/`. Copy one that is close to what you need. Most follow this shape:

```js
// What this suite covers, in one line
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await p.goto("http://localhost:5001/stacks");
  await p.fill("#floatingInput", "admin");
  await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
  await p.click("button[type=submit]");
  await p.waitForSelector(".stacks-table tbody tr");

  // Socket events, sent through the app's own connection
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const agent = (...a) => p.evaluate(([r, a]) => new Promise(res => eval(r).emitAgent(...a, res)), [ root, a ]);

  const res = await agent("", "networkList");
  check("networks listed", res.ok && res.networks.length > 0, res);

  await b.close();
  process.exit(fails ? 1 : 0);
})();
```

- `agent("", event, ...args)` sends a host event to the local host, as a page would. `getSocket().emit(...)` sends the other events.
- Prefer checking what the user sees (text, buttons, dialogs) and use socket events to set things up or to check the server's state.
- Use `process.env.E2E_WORK` for paths in the work folder.
- Clean up what the suite creates when later suites in the same group would notice it, for example users or stacks. A suite that changes the seed files gets fresh copies from `run.sh` (see the `cp ... .seed` lines there).
- Add the suite's name to one of the groups in `run.sh`, and to the table in `tests/e2e/README.md`.

A suite has five minutes before `run.sh` stops it.

## Screenshots for the docs

`tests/e2e/suites/docshots.js` takes the pictures in `docs/img/` from the test data. It isn't in any group, so a normal run leaves the pictures alone. After a change to the interface:

```bash
npm run build:frontend
bash tests/e2e/run.sh docshots
```

Check the new pictures before committing them. Template logos come from the internet, so without access they show a letter instead.
