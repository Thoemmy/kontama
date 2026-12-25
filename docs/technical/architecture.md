# Architecture

Kontama is one Node.js process that serves a Vue single-page app and talks to it over socket.io. It runs `docker` and `docker compose` on the host it is installed on, and it reaches further hosts through agents or other Kontama instances.

```
 Browser ──HTTP + socket.io──▶ Kontama (main) ──docker CLI──▶ Docker on this host
                                   │
                                   ├──socket.io (it dials in)──▶ headless agent ──▶ Docker on host B
                                   └──socket.io (it dials out)─▶ full instance  ──▶ Docker on host C
```

## Repository layout

| Folder | What is in it |
|---|---|
| `backend/` | The server, in TypeScript, run directly with `tsx` (no build step) |
| `backend/socket-handlers/` | Socket events that only make sense on the host the browser is signed in to: sign-in, users, settings, hosts, templates |
| `backend/agent-socket-handlers/` | Socket events that act on one host: stacks, images, volumes, networks, files, Git, scans, jobs. These are the ones other hosts answer too |
| `backend/routers/main-router.ts` and the `Router` classes in `backup-transfer.ts`, `sbom.ts`, `oidc.ts` | HTTP routes: the app itself, file downloads and uploads, SBOM downloads, single sign-on |
| `backend/migrations/` | Database migrations (knex) |
| `common/` | Code shared by the server and the browser, e.g. the compose hint rules (`compose-hints.ts`), which the editor runs live and the server runs for the hardening grade in the stack list (`backend/stack-hardening.ts`) |
| `frontend/src/` | The Vue 3 app, built with Vite into `frontend-dist/` |
| `docker/Dockerfile` | The `release` image (the app), the `agent` image (headless agent) and `nightly` |
| `extra/` | Scripts: password reset, the container healthcheck, release helpers |
| `tests/e2e/` | The UI tests, with a fake `docker` (see [Testing](testing.md)) |
| `docs/` | This documentation |

## The server

`backend/index.ts` starts a `KontamaServer` (`backend/kontama-server.ts`). The server:

1. creates the data folder and opens the database (`backend/database.ts`), running any new migrations;
2. sets up Express with the security headers, the session cookie route and the other routers, then the static frontend, then a catch-all that returns `index.html` so the Vue router can handle the path;
3. creates the socket.io server, with an Origin check on the handshake;
4. starts the background work: the stack list push every 10 seconds, the stack status watcher (activity log), image update checks, vulnerability scans, signature checks, scheduled jobs, Git fetches, container statistics and the version check (GitHub releases).

Most background work is off by default and switched on per host in the settings.

### Settings and data

| Where | What |
|---|---|
| `data/kontama.db` | SQLite: users, settings, hosts, activity and audit logs, scan results, jobs and more |
| `setting` table | All settings changed in the web interface (`backend/settings.ts`, cached for a minute) |
| `KONTAMA_*` environment variables | Only what must be known before the server starts: port, folders, proxy trust, embedding (`backend/env.ts`) |
| The stacks folder | One folder per stack with its compose file and `.env`. Kontama keeps no copy of them in the database |
| `data/docker/config.json` | Registry logins, in the container (`backend/registries.ts`). Outside a container, or with `DOCKER_CONFIG` set, Docker's usual file is used |

SQLite runs in WAL mode. Every query goes through `db`, the Knex instance that `backend/database.ts` exports; the driver and its settings stay in that file. Migrations are TypeScript files named by date in `backend/migrations/`; knex runs the new ones at every start. A migration has an `up` and a `down` and is never changed once released: a later change gets a new file.

### Stack names and compose projects

A stack's name is its folder name. Compose turns it into a lower case project name, so `Keycloak` runs as project `keycloak`. `backend/stack-names.ts` translates projects back to stack names where Docker's labels are read; `composeProjectName()` in `common/stack-name.ts` goes the other way, for label filters and volume names. Only new stacks have to be lower case (`isNewStackName()`), and a new name can't share a project with an existing folder.

### How Docker is used

Kontama calls the `docker` command-line tool; it doesn't use the Docker API directly. Stacks are run with `docker compose` in their folder, so a stack started from Kontama behaves exactly like one started from a shell.

Some work needs files Kontama can't see when it runs in a container: the files inside a volume, backups, and the tools Trivy and cosign. For these Kontama starts a short-lived helper container (`backend/volume-files.ts`, `backend/volume-backups.ts`, `backend/tool-container.ts`). Paths are passed as arguments, never built into a shell script. Helper containers carry the label `kontama.tool`, so lists of containers can leave them out.

Containers without a stack (`backend/containers.ts`, events `containerList`, `startContainer`, `stopContainer`, `restartContainer`, `removeContainer`, `containerLogs` and `leaveContainerLogs`) are those without the label `com.docker.compose.project`. Every action looks the container up again and refuses one that belongs to a stack, is a helper, or runs Kontama or an agent. Kontama finds its own container by the ID in `/proc/self/mountinfo`, by the host name, or by `KONTAMA_AGENT_CONTAINER`; other agents on the same Docker by their `KONTAMA_CONTROL_URL`. Environment values never leave the server.

## Socket events

Almost everything the app does goes over socket.io. An event has a name, some arguments, and usually a callback that receives `{ ok, msg, ... }`. Messages that should be translated carry `msgi18n: true` and an i18n key as `msg`.

There are two kinds of handlers:

- **Main socket handlers** (`SocketHandler`, in `backend/socket-handlers/`) are registered straight on the browser's socket. They are for things that belong to the host the browser is signed in to.
- **Agent socket handlers** (`AgentSocketHandler`, in `backend/agent-socket-handlers/`) are registered on an `AgentSocket` (`common/agent-socket.ts`). The browser sends them wrapped in one event:

  ```
  socket.emit("agent", endpoint, eventName, ...args)
  ```

  `endpoint` names the host. The agent proxy (`backend/socket-handlers/agent-proxy-socket-handler.ts`) runs the handler here when the endpoint is empty or this host's own, or passes the event on to the right host. Answers and pushed events come back as `socket.on("agent", eventName, data)` with `data.endpoint` set, so a page can tell which host they are from.

A handler follows the same shape everywhere:

```ts
agentSocket.on("removeNetwork", async (name : unknown, callback) => {
    try {
        checkLogin(socket);
        await removeNetwork(name);
        callbackResult({ ok: true, msg: "networkRemoved", msgi18n: true }, callback);
    } catch (e) {
        callbackError(e, callback);
    }
});
```

Arguments arrive as `unknown` and are checked by the code that uses them.

### Roles and the permission gate

Before any handler runs, a socket middleware in `kontama-server.ts` checks the event against `backend/permissions.ts`. Every event is listed there with the lowest role that may send it (viewer, editor or admin). An event that isn't listed needs admin, and the server logs a warning about it when the first browser connects; the UI tests fail on that warning. A new event therefore needs an entry in `permissions.ts`.

The same middleware also:

- lets only the sign-in events through before sign-in;
- asks for admin when an action is forced past enforcement (`{ force: true }`), requires a reason for it, and writes it to the audit log;
- takes the optional reason of a destructive action out of the arguments and keeps it for the activity and audit logs (`backend/action-reason.ts`).

See [Security model](security-model.md) for the rest of the checks.

## Logs

| Log | File | What it holds |
|---|---|---|
| Activity log | `backend/activity.ts` | What happened to stacks on this host: deploys, restarts, stacks that stopped, Git syncs, jobs, enforcement. Each host keeps its own |
| Audit log | `backend/audit.ts` | Who changed Kontama itself, from which address: sign-ins, settings, users, hosts, shells, downloads. Kept on the host the user signed in to, also for what they do on other hosts |
| Server log | `backend/log.ts` | The process output, with the last lines kept in memory for the Logs page. Secrets are masked (`backend/mask.ts`) |

## The frontend

The app is Vue 3 with TypeScript, built by Vite. Bootstrap 5 provides the grid and base styles; the components in `frontend/src/components/ui/` (`DkButton`, `DkModal`, `DkMenu`, `DkDataTable` and so on) are Kontama's own and are what pages use.

| Path | What it does |
|---|---|
| `frontend/src/main.ts`, `App.vue` | Start-up and the root component, which holds the socket state |
| `frontend/src/mixins/socket.ts` | The socket connection, sign-in, the stack and host lists, `emitAgent()` |
| `frontend/src/router.ts`, `pages/` | One page per route |
| `frontend/src/layouts/Layout.vue` | Sidebar, top bar, banners |
| `frontend/src/components/palette/commands.ts` | The command palette's commands |
| `frontend/src/hosts.ts`, `components/HostSwitcher.vue` | Which pages belong to a host, and the switcher in the top bar. The address (`?host=`) decides; link to pages with `hostLink()` so the chosen host stays. A new page that shows one host goes into `hosts.ts` |
| `frontend/src/tasks.ts` | The notification centre: long tasks started from this browser |
| `frontend/src/lang/` | `en.json` and `de.json`. Every text in the interface is a key here |

Pages call `this.$root.emitAgent(endpoint, event, ...args, callback)` for host actions and `this.$root.getSocket().emit(...)` for the rest. `emitAgent()` also hands long-running events to the notification centre, which shows their progress and result.

The browser never stores the session token: it lives in an HttpOnly cookie (see [Security model](security-model.md#sessions)).

## Further hosts

Kontama can manage stacks on other hosts in two ways: through a **headless agent** that dials home to the main Kontama, or through another **full Kontama instance** that the main one connects to with a stored account. Both are reached through the same agent proxy, so pages don't care which kind a host is. [Agents and hosts](agents.md) describes how this works.
