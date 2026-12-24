# 6. Stack details, resources, container health and server log

Files reviewed: `backend/stack-details.ts`, `backend/container-health.ts`,
`backend/agent-socket-handlers/dashboard-socket-handler.ts`,
`backend/log.ts`, `backend/migrations/2026-12-08-1000-container-stats.ts`,
`frontend/src/components/logs/ServerLog.vue` (rendering).

## Summary

This area is read-only and mostly robust. The bugs are about Docker
commands failing as a whole when one container disappears, history keyed
by container name, the logger's level check, and log forging. The server
log is rendered as text (no `v-html`), so injected text can't become HTML.

## Findings

### 6.1 One vanished container empties the whole health report — Low/Medium (bug)

`container-health.ts:92` runs `docker inspect <name1> <name2> …` for all
running containers. If any one of them is removed between `listContainers`
and `inspect` (normal during a deploy or with short-lived containers),
`docker inspect` exits non-zero, `promisify-child-process` rejects, and
the `catch` returns an empty map. For that check, every container loses
its health state, memory limit and restart count, so "unhealthy" and
"near memory limit" warnings disappear from the dashboard for up to
15 s (the cache time). `inspectProject` in `stack-details.ts:371` has the
same problem for the stack page.

**Fix:** on failure, parse `stdout` anyway (Docker prints the objects it
found), or use `docker inspect` per container with `Promise.allSettled`,
or use container IDs from the same `docker ps` call.

### 6.2 Manual restarts are counted as "keeps restarting" — Low

`diesLastHour` counts every `die` event since the container was created.
`docker compose restart` and the Restart button produce `die` events
without recreating the container, so a user who restarts a service three
times in an hour gets a "keeps restarting" warning. Filter out `die`
events with exit code 0 / followed by a `kill`/`stop` from a user, or
count only `restart` events from the restart policy.

### 6.3 Resource history is keyed by container name — Low

`StatsHistory` (`stack-details.ts:106`) and the `container_stats` table use
the container *name* as key. Names are re-used: removing stack `a` and
creating another stack that happens to produce the same container name
(e.g. `db-1` with `container_name: db`) merges the old history into the
new container's charts for up to 7 days. Store the container ID (or
project + service) alongside the name.

### 6.4 `docker stats` is run by several loops at once — Low (performance)

`docker stats --no-stream` is expensive (it waits for a CPU sample from
every container, ~1–2 s, longer with many containers). It runs every
30 s for the history, plus on every `dockerStats` request (each open
stack page, `kontama-server.ts:829`), and `dockerStats` also triggers a
full `sendStackList()` broadcast. Many open tabs multiply this load on
the Docker daemon. Re-use `StatsHistory`'s latest sample for
`dockerStats` instead of a new `docker stats` run.

### 6.5 Logger: the "skip debug in production" check never matches — Low (bug)

`Logger.log` (`log.ts:224`) compares `level === "DEBUG"` before the level
is upper-cased, but callers pass `"debug"`. The early return never
happens; debug messages are still dropped later, but only after the
`hideLog` lookup and a `dayjs` format for each call. In hot paths
(`settings.get` logs on every call, the agent manager logs every emit)
this is wasted work. Upper-case first.

### 6.6 `KONTAMA_HIDE_LOG` with an unknown level crashes the server at start — Low (bug)

`this.hideLog[values[0]].push(values[1])` (`log.ts:208`) throws a
`TypeError` when the part before `_` is not one of `info|warn|error|debug`
(e.g. a typo like `KONTAMA_HIDE_LOG=inf_monitor`). Because `log` is
created at import time, Kontama doesn't start and the error message
doesn't say why.

### 6.7 Log forging through user-controlled text — Low

Usernames from failed logins, `error_description` from the SSO callback
(see 3.8), stack and service names and Docker output are logged as-is.
They can contain newlines and ANSI escape sequences:

- newlines make fake log lines in `docker logs` and in the CSV export of
  the logs page;
- ANSI escapes are interpreted by the terminal of an admin running
  `docker logs -f` (cursor movement, hiding text, changing the window
  title).

Escape control characters (`\x00-\x1f`, `\x7f`) before logging.

### 6.8 Health check output shown to viewers — Low

`healthOutput` (the last health check's output, `container-health.ts:108`)
is sent to every signed-in user. Health checks that call an API with a
token or print a connection string expose it to viewers. Consider passing
it through `maskSecrets`.
