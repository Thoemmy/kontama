# 5. Stacks, compose editor and stack files

Files reviewed: `backend/stack.ts`, `backend/agent-socket-handlers/docker-socket-handler.ts`,
`backend/stack-files.ts`, `backend/agent-socket-handlers/files-socket-handler.ts`,
`backend/compose-hints.ts`, `common/compose-yaml.ts`, terminal name helpers
in `common/util-common.ts`.

Added in the check of 2026-12-22: `backend/stack-hardening.ts`, `common/compose-hints.ts`.

Added in the check of 2026-12-28: `backend/containers.ts`, `container-socket-handler.ts`,
`backend/stack-names.ts`, `common/stack-name.ts`.

## Summary

Saving a stack validates its name, but almost every other stack action
does not, so names like `..` or `nextcloud/data` reach `path.join` and
`docker compose` — including `deleteStack`, which ends in `rm -rf`. The
Files tab's "leftover" detection reads the compose file differently from
Docker and can offer used data folders for deletion. More generally, the
editor role is equivalent to root on the host, which makes the
editor/admin split weaker than it looks.

## Findings

### 5.1 Stack names are not validated outside `save` — path traversal up to `rm -rf` — High

**Status: ✅ Fixed.** Every stack action now goes through `Stack.getStack`, which accepts only a plain folder name (`^[a-zA-Z0-9_-]+$`; upper case letters since the follow-up fix, new stacks stay lower case) and answers "Stack not found" otherwise; `delete()` also checks that the folder is directly inside the stacks folder before `rm`. Tested in the e2e suite `review` (getStack/deleteStack/startStack with `..`, `../decoy`, `nextcloud/data`, `""`, …).

`Stack.validate()` (`stack.ts:139`) checks `^[a-z0-9_-]+$`, but only
`save()` calls it. `getStack`, `deleteStack`, `startStack`, `stopStack`,
`restartStack`, `updateStack`, `downStack`, `serviceStatusList`,
`startService`, `stopService`, `restartService` all pass the raw string to
`Stack.getStack` → `path.join(server.stacksDir, stackName)`
(`stack.ts:451`). Any existing directory is accepted.

- **Viewer, read:** `getStack("..")` or `getStack("../some/dir")` returns
  that directory's `compose.yaml` and `.env` and starts a
  `docker compose logs -f` there (`docker-socket-handler.ts:127`).
- **Editor, delete outside the stacks folder:** `deleteStack(name)` runs
  `docker compose down --remove-orphans` in the directory and, if that
  exits 0, `fs.rm(this.path, { recursive: true, force: true })`
  (`stack.ts:291`). Docker Compose searches *parent* directories for a
  compose file, and `down` exits 0 even when nothing runs. So:
  - `deleteStack("nextcloud/data")` takes down the `nextcloud` stack and
    deletes its `data` folder;
  - `deleteStack("")` or `"."` resolves to the stacks folder itself; if a
    compose file is found there or above, *every stack folder* is deleted;
  - on a source install (`npm start` in a checkout, which has
    `compose.yaml` at its root), `deleteStack("../<path to kontama>")`
    deletes Kontama's own install including `data/`.

**Fix:** validate the name with the same regex in `Stack.getStack` (and the
constructor), and assert that `path.resolve(dir)` is a direct child of
`stacksDir` before any filesystem or compose call.

### 5.2 The editor role is effectively root on the host — High (design risk)

Editors can deploy any compose file (`deployStack`). Nothing restricts
`privileged: true`, `pid: host`, `network_mode: host`, bind mounts of `/`
or `/var/run/docker.sock`, or `cap_add`. An editor can therefore:

- mount Kontama's `data/` folder and edit `kontama.db` to make themselves
  admin (or read the stored passwords of remote hosts, see 4.1);
- start a container with the host root mounted and own the machine.

`enforcement` only looks at image trust and CVEs, not at these options.
The README presents editor < admin as a permission boundary; in practice
it is not one.

**Fix:** document it clearly, and/or add an optional "safe compose" policy
for editors that rejects privileged options, host namespaces, the Docker
socket and bind mounts outside an allow-list.

Update: `docs/technical/security-model.md` now says that editors have, in practice, the power of the host, and the editor shows compose hints and a security grade for privileged containers, the Docker socket and host namespaces. Nothing blocks them. The role table in `docs/user/users-and-sso.md` still doesn't mention it.

### 5.3 Files tab may offer *used* data folders for deletion — Medium (data loss)

**Status: ✅ Fixed.** The Files tab adds Docker Compose's own reading (docker compose config --format json, with the same --env-file options as deploys: global.env, override files, include, extends, ${VAR:?}, $$) to Kontama's; when compose can't read the file, nothing is deletable and the tab says why. include targets and override files count as used.

`composePaths` / `interpolate` (`stack-files.ts:149`, `:189`) decide which
folders the stack uses by parsing the compose file themselves. They differ
from Docker Compose in several ways:

- `global.env` (which Kontama passes with `--env-file ../global.env`) is
  not read — a mount like `${DATA_ROOT}/db:/var/lib/mysql` with
  `DATA_ROOT` in `global.env` is "unknown" and skipped;
- `compose.override.yaml`, `include:` and `extends:` are ignored;
- `${VAR:?error}` and `$$` are not understood.

A folder used only through one of these is marked `leftover` and
`deletable` when no container currently mounts it (e.g. after
`docker compose down`), and `deleteStackPath` will `rm -rf` it.

**Fix:** ask Docker for the effective config
(`docker compose config --format json` with the same `--env-file`
options) instead of re-implementing interpolation; when in doubt, don't
mark a folder deletable.

### 5.4 Single-service actions ignore `global.env` and `.env` options — Medium (bug)

**Status: ✅ Fixed.** `startService` goes through `Stack.up`, and `stopService` and `restartService` use `getComposeOptions()` (`stack.ts:806-835`), so single services get the same `--env-file` options as the whole stack.

`startService`, `stopService` and `restartService` (`stack.ts:733-760`)
run `docker compose up -d <service>` etc. directly instead of using
`getComposeOptions()`. When `global.env` exists, the stack is normally
started with `--env-file ../global.env --env-file ./.env`; starting a
single service *recreates* it without the global variables (Compose warns
"variable is not set, defaulting to a blank string"), so the container
can come up with empty passwords, wrong image tags or wrong paths.

**Fix:** build all three commands with `this.getComposeOptions(...)`.

### 5.5 Service names are passed as positional args without `--` — Low

`serviceName` from the client goes straight into
`docker compose up -d <serviceName>` and `docker compose exec <serviceName>
<shell>`. A value starting with `-` is parsed as an option (e.g.
`--build`, `--force-recreate`, `--privileged` for `exec`). Editors can do
most of this anyway, but add a `--` separator or validate service names
against the compose file.

### 5.6 Terminal names can collide between stacks — Low

Terminal names join parts with `-` (`common/util-common.ts:167-181`), and
stack, service and endpoint names may contain `-`. Stack `a` + service
`b-c` and stack `a-b` + service `c` both give
`container-exec--a-b-c-0`. `joinContainerTerminal` re-uses an existing
terminal by name, so opening a shell for one service can attach you to an
existing shell in a different container. Use a separator that can't occur
in names (e.g. `/` or `\u0000`) or encode the parts.

### 5.7 Viewers can browse any host folder a stack mounts — Low

`listStackFiles` with `root` (`stack-files.ts:462`) allows listing any
host folder that the stack's compose file bind-mounts outside the stack
folder, through a helper container if Kontama can't see it. If a stack
mounts `/` or `/etc`, every viewer can list the host's file system (names,
sizes, dates).

### 5.8 Saves have no conflict detection and are not atomic — Low

`Stack.save()` (`stack.ts:215`) overwrites `compose.yaml` and `.env` with
`writeFileSync`. Two users editing the same stack silently overwrite each
other (the editor notices changes on the host and warns, but the backend saves without checking `filesVersion`), and a crash mid-write leaves a truncated compose file. Write to a
temporary file and rename, and reject a save whose base `filesVersion` is
older than the file on disk.

### 5.9 Hidden compose hints: lost updates — Low

`setHintHidden` (`compose-hints.ts:53`) reads the whole map from one
setting, changes it, and writes it back. Two quick clicks (or two users)
can overwrite each other's change. Minor, but easy to fix with a table
row per stack.

### 5.10 `~` in mount paths is resolved against Kontama's home — Low

`hostPath` (`stack-files.ts:177`) expands `~` with `os.homedir()` of the
Kontama process (`/root` in the container), while Docker Compose expands
it for the user running `docker compose` on the host. Paths shown in the
Files tab can point to the wrong folder.

### 5.11 A stack with one finished container counts as not running — Medium (bug)

**Status: ✅ Fixed.** Updates, backups (before an update and scheduled) and Git auto-deploys ask whether any container of the stack runs (`Stack.anyRunning`). After a backup, only the services that ran are started again, so a finished one-off container doesn't run twice. The displayed status is unchanged; a "partly running" one is a possible follow-up.

`statusConvert` (`stack.ts:445`) returns `EXITED` as soon as any container of the stack has exited. Stacks with a
one-off container (a migration, an init job) are always in that state: `docker compose ls` says
`exited(1), running(2)`. Two things follow:

- **Updates don't arrive.** `update()` (`stack.ts:557`) pulls the new images, sees that the stack is "not running" and
  returns without `docker compose up`. The user reads "Updated" while the old containers keep running.
  Scheduled updates behave the same way.
- **Backups are taken from running containers.** The backup before an update and the backup jobs (`jobs.ts:594`) stop
  the stack only when its status is `RUNNING`. Here they copy the volumes, databases included, while
  the containers write to them. The result may not restore cleanly, and nothing says so.

**Fix:** for these decisions, ask whether *any* container of the stack runs, not for the display status.
Consider a separate "partly running" status, and count containers that exited with code 0 as finished.

### 5.12 The Files tab doesn't see folders of services in inactive profiles — Low/Medium

Since 5.3, the Files tab adds the output of `docker compose config` to Kontama's own reading. Compose leaves out services
whose profile isn't active (checked with Compose 5.8). Kontama's own reading covers those in `compose.yaml`, but not
those in included or override files, or those whose path comes from `global.env`. A data folder used only by
such a service can still be offered for deletion.

**Fix:** `effectiveCompose` can read all profiles since 10.3 was fixed; pass `true` where `composePaths` calls it (`stack-files.ts:328`).

### 5.13 The stack list reads and parses every compose file every 10 seconds — Low (performance)

`stacksSecurity` (`stack-hardening.ts`) runs with each stack list. `stackConfig` reads `compose.yaml` and `.env` with
`readFileSync` and parses them for every stack; only the grade is cached, not the parsing. With many stacks
or a slow (network) disk this blocks the event loop again and again.

**Fix:** use `filesVersion` as the key before reading, and read asynchronously.

### 5.14 One bad image reference hides the image user of all stacks — Low (bug)

`imageUsers` (`stack-hardening.ts:60`) passes image references from compose files to `docker image inspect`
without a check, like 10.8. A reference that starts with `-` is read as an option, and the whole command
fails. The user of every image in that call is then unknown for five minutes, so the "runs as root" hint and
the grade are wrong for other stacks too. `userCache` is also never trimmed.

**Fix:** check references with the pattern the image code already has, put `--` before them, and drop expired entries.

### 5.15 The security grade misses several risky options — Low/Medium

The grade and the hints (`common/compose-hints.ts`) suggest that a stack without findings is reasonably safe. They
don't look at:

- bind mounts of `/`, `/etc`, `/var/run` or other host folders that give control of the host,
- `devices`, `userns_mode: host`, and `security_opt` with `seccomp:unconfined` or `apparmor:unconfined`,
- anything outside `compose.yaml` and `.env`: `stackConfig` ignores `global.env`, override files, `include` and
  `extends`, and doesn't resolve YAML merge keys (`<<`). `privileged: true` in an override file or behind an
  anchor leaves the grade unchanged.

**Fix:** add rules for these options, and grade the output of `docker compose config` for saved stacks.

### 5.16 Stacks with upper case letters in the folder name never count as running — Medium (bug)

`anyRunning` (`stack.ts:355`) looks for the stack's name in `docker compose ls`. That list has the compose *project*, which
is lower case: the folder `Keycloak` runs as `keycloak`. The other places translate it with `stackNamer`, this one compares
`item.Name === this.name`, so the answer for such a stack is always "no". It is the same for a stack whose compose
file sets another `name:`. The consequences are those of 5.11:

- *Update* and the update job pull the new images and report success, but don't run `docker compose up`,
- the backup before an update and the scheduled backup copy the volumes without stopping the containers,
- a Git auto-deploy syncs the files but doesn't deploy them.

Stacks with upper case letters are supported since the change after 5.1, so this affects them from the start.

**Fix:** compare `stackNamer()(item.Name)` with `this.name`, as `getStatusList` does, and take the project name from
`docker compose config` for stacks with their own `name:`. Add a stack with an upper case folder to the
update and backup tests.
