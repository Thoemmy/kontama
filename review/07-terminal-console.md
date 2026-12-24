# 7. Terminal and console

Files reviewed: `backend/terminal.ts`, `backend/agent-socket-handlers/terminal-socket-handler.ts`,
`backend/utils/limit-queue.ts`, `Stack.joinContainerTerminal` /
`joinCombinedTerminal` in `backend/stack.ts`, the console rule in the role
gate (`backend/kontama-server.ts:335`).

## Summary

Terminals are global objects identified by predictable names. The role
gate protects the host console by name, but the buffers of other
terminals — including interactive container shells — can be read by
anyone who can call `terminalJoin` (viewers). Interactive shells never
close on their own, and "operation already running" errors never reach
the browser.

## Findings

### 7.1 Viewers can read the output of other users' container shells — Medium

`terminalJoin` is a viewer event (`permissions.ts:50`). The handler
(`terminal-socket-handler.ts:119`) returns the buffer of *any* terminal by
name. Interactive container shells are named
`container-exec-<endpoint>-<stack>-<service>-<index>`
(`common/util-common.ts:175`), which is easy to guess from the stack page.
A viewer can poll `terminalJoin` and read the last 100 chunks of an
editor's shell: everything echoed and printed — `env`, `cat .env`,
database shells, tokens pasted into the prompt.

Only the host console (`"console"`) is special-cased to admin in the gate.

**Fix:** for `terminalJoin`, allow viewers only compose/combined
terminals (prefix `compose-` / `combined-`), and require the
`interactiveTerminal` role (editor) for `container-exec-*`. Better: give
each interactive terminal a random ID and keep a per-terminal list of
sockets allowed to read it.

### 7.2 Container shells and the console never close — Medium (resource leak)

`InteractiveTerminal` and `MainTerminal` are created without
`enableKeepAlive` (`stack.ts:639`, `terminal-socket-handler.ts:58`), so the
"close when no clients" timer never runs. `kickDisconnectedClientsInterval`
only removes sockets from the list; the `docker compose exec` process and
its pty stay alive until the shell itself exits.

- Every shell a user opens and leaves by closing the tab stays running
  forever (one pty + one `docker exec` + one shell per stack/service/index).
- The leftover shell, with its history and current user (possibly `root`
  in the container), is silently re-attached for the next editor who opens
  the same service — they continue someone else's session.
- The host console is one shared `bash` for all admins; the next admin
  sees the previous admin's output and inherits their environment and
  working directory.

**Fix:** enable keep-alive (close after N minutes without clients) for
interactive terminals, and start a fresh shell per user session.

### 7.3 "Another operation is already running" never reaches the browser — Medium (bug)

**Status: ✅ Fixed.** `Terminal.exec` rejects with an `Error` (`terminal.ts:249`), and `callbackError` answers every kind of error, so the browser gets the message.

`Terminal.exec` rejects with a *string* (`terminal.ts:249`), not an
`Error`. `callbackError` (`util-server.ts:62`) only answers for `Error`
instances and otherwise just logs "Unknown error". So when a user deploys,
starts or updates a stack while another compose command for the same
stack is running (two users, a Git auto-deploy, a scheduled job), the
callback is never called and the button spins forever.

**Fix:** `reject(new Error("Another operation is already running…"))`, and
make `callbackError` always answer (with a generic message for unknown
error types).

### 7.4 Concurrency guard is per terminal name, not per stack — Low

The "already running" check uses the compose terminal name, which
includes the *socket's* endpoint (`getComposeTerminalName(socket.endpoint,
…)`). Jobs and Git auto-deploys use `""` while users on a main host use
their endpoint, so a scheduled update and a manual deploy of the same
stack can run `docker compose` at the same time, racing on containers
and volumes (for example one doing a backup while the other starts the
stack). Lock per stack name instead.

### 7.5 `terminalResize` logs at info level on every resize — Low

`terminal-socket-handler.ts:170` logs every resize event at `info`. A
browser window being resized produces dozens per second, flooding the
server log buffer (5000 lines) and pushing out useful entries. Use
`debug`, or throttle.

### 7.6 `shell` is any command, and interactive terminals accept any stack name — Low

`interactiveTerminal` accepts any string as `shell` and passes it as the
command of `docker compose exec`. The stack name is validated since 5.1. Editors can run arbitrary commands
in containers by design, but validating `shell` against a small list
(`sh`, `bash`, `ash`, `zsh`) avoids surprises.

### 7.7 Console comment promises "limited commands" — Low (documentation)

`MainTerminal`'s comment says "bash or powershell with limited commands
such as docker, ls, cd, dir", but it is a full root shell in the Kontama
container, which has the Docker socket — root on the host. The README
should say so next to `KONTAMA_ENABLE_CONSOLE`.

Update: `docs/user/configuration.md` and `stacks.md` now say what the console can do. The comment in `terminal.ts` is still wrong.
