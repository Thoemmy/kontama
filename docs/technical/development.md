# Development

How to run Kontama from source, and what a change usually touches. The ground rules for pull requests are in [CONTRIBUTING.md](../../CONTRIBUTING.md), and the rules for coding agents, which are good reading for people too, in [AGENTS.md](../../AGENTS.md).

## Requirements

- Node.js 22.14 or newer, and npm
- Git
- Docker with the compose plugin, to work with real stacks. The UI tests don't need it (see [Testing](testing.md))
- Python 3, for the UI tests' fake `docker`

## Run it

```bash
npm install
npm run dev
```

`npm run dev` starts two processes:

| Process | Port | What it is |
|---|---|---|
| `dev:frontend` | 5000 | Vite's dev server, with hot reload. Open http://localhost:5000 |
| `dev:backend` | 5001 | The server, run by `tsx watch`, which restarts it when a file in `backend/` changes. A debugger can attach to it (`--inspect`) |

The dev server passes `/socket.io` and `/api` on to port 5001, so the browser talks to one origin and the session cookie works as in production. In development the socket's Origin check is off.

The server keeps its database in `./data/` and expects stacks in `/opt/stacks` (`./stacks` on Windows). To use other folders:

```bash
KONTAMA_STACKS_DIR=$HOME/stacks npm run dev
```

The first visit asks for an admin account. To reset a forgotten password: `npm run reset-password`.

The headless agent can be run from source too:

```bash
KONTAMA_CONTROL_URL=http://localhost:5001 KONTAMA_JOIN_TOKEN=kj_… KONTAMA_DATA_DIR=./data-agent npx tsx backend/agent.ts
```

## Checks

| Command | What it does |
|---|---|
| `npm run lint` | ESLint over all `.ts` and `.vue` files. CI fails on errors and warnings |
| `npm run check-ts` | The TypeScript compiler, without output. It covers `backend/` and `common/`, not the frontend |
| `npm run check:rules` | Project rules ESLint can't check (`extra/check-rules.ts`): complete languages, texts that exist, a role for every socket event, migration names, colours from tokens, every UI test suite in a CI group, pinned actions |
| `npm run build:frontend` | Builds the app into `frontend-dist/`. Production serves this folder |
| `npm run test:e2e` | The UI tests (see [Testing](testing.md)) |
| `npm run knip` | Lists unused files, exports and dependencies |

CI runs lint, the type check, the project rules, knip and the frontend build on Ubuntu and Windows, and the UI tests in four groups side by side.

## Code style

- Four spaces, as in `.editorconfig`. ESLint has the rest.
- Functions and methods get a JSDoc comment.
- Names: `camelCase` in TypeScript, `snake_case` in SQL, `kebab-case` in CSS.
- Comments say why, in plain words. A comment that repeats the code isn't needed.
- Values from the browser arrive as `unknown` and are checked where they are used. A `ValidationError` (`backend/util-server.ts`) reaches the user as its message.

## Common changes

### A new socket event

1. Add the handler. If it acts on a host (stacks, images, volumes, …), it goes into an `AgentSocketHandler` in `backend/agent-socket-handlers/`, so other hosts can answer it too. Otherwise it goes into a `SocketHandler` in `backend/socket-handlers/`. Follow the `try` / `checkLogin` / `callbackResult` / `callbackError` shape shown in [Architecture](architecture.md#socket-events).
2. Give the event a role in `backend/permissions.ts`. Without one it needs admin, and the UI tests fail.
3. If it changes something users should be able to trace, record it: stack actions in the activity log (`backend/activity.ts`), changes to Kontama itself in the audit log (`backend/audit.ts`, which also needs a label in `frontend/src/components/logs/AuditLog.vue`).
4. If it is a long task (a deploy, a pull, a scan), add it to `TRACKED` in `frontend/src/tasks.ts`, so the notification centre shows it.
5. Call it from the page with `this.$root.emitAgent(endpoint, "eventName", ...args, callback)`.
6. Cover it in a UI test.

### A database change

Add a new file to `backend/migrations/`, named by date like the others: `YYYY-MM-DD-HHMM-what-it-does.ts`, with an `up` and a `down` function using the knex schema builder. It runs at the next start. A migration that was released is never edited; a later change gets a new file.

### A setting

Settings changed in the interface are stored in the `setting` table through `Settings.get()` and `Settings.setSettings()` (`backend/settings.ts`). Environment variables are only for what must be known before the server starts: port, folders, proxy trust, embedding. They are read with `envSetting("NAME")`, which reads `KONTAMA_NAME`. A new one is listed in the user guide's [Configuration](../user/configuration.md).

### A text in the interface

Every text is a key in `frontend/src/lang/en.json` and `de.json`. Add both in the same change: only complete languages are offered. Use `$t("key")` in templates. A server answer that should be translated returns the key as `msg` with `msgi18n: true`. See the [translation guide](../../frontend/src/lang/README.md).

### A page or component

Pages go into `frontend/src/pages/` with a route in `frontend/src/router.ts`. Use the components in `frontend/src/components/ui/` (`DkButton`, `DkModal`, `DkMenu`, `DkDataTable`, `DkPageHeader`, …) rather than plain Bootstrap. They take care of focus, keyboard use, themes and phones. A page worth jumping to also gets a command in `frontend/src/components/palette/commands.ts`.

Actions a role may not use stay visible but disabled, with the reason as a tooltip: give `DkButton` the role it needs (`needs="editor"` or `needs="admin"`). Destructive actions use `DkDangerDialog`.

### Documentation

A change that users notice also changes the [user guide](../user/). After a change to the interface, the screenshots can be made again with `bash tests/e2e/run.sh docshots` (see [Testing](testing.md#screenshots-for-the-docs)).

## Dependencies

There is one `package.json` for both sides. Packages the server needs at run time are `dependencies`, and the release image installs only those. The frontend's packages are `devDependencies`, because Vite bundles them into `frontend-dist/`. No dependency may need a native build step during install, apart from the prebuilt ones already used (sqlite3, node-pty).
