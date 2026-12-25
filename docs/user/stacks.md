# Stacks

A stack is one folder in the stacks folder with a compose file, and optionally an `.env` file and anything else the stack needs. Kontama reads and writes these files; `docker compose` can still be used on them directly.

New stacks get a lower case name. Folders you made yourself may contain upper case letters: `Keycloak` appears under that name, while Docker calls its project `keycloak`. Don't keep two folders that differ only in upper and lower case: for Docker they are the same project.

## The stack list

![The stacks page](../img/stacks.png)

*Stacks* in the sidebar lists the stacks of every host with their status, containers, CPU, memory, Git state, image updates, vulnerabilities and [hardening grade](#hardening-checks).

- The tabs filter by status: running, stopped, not deployed, or needs attention.
- Tick several stacks to start, stop, restart or update them together.
- *Columns* chooses the columns and *Export* saves the list as CSV.
- *New stack*, *From template* and *Git repositories* start new stacks.

| Status | Meaning |
|---|---|
| Running | All containers run |
| Degraded | Some containers run, or one is unhealthy |
| Stopped | Deployed, but no container runs |
| Not deployed | Files exist, but the stack was never started or was set inactive |

### Containers without a stack

Below the stacks, *Containers without a stack* lists the containers of every host that don't belong to a compose project, for example those started with `docker run`. The group is missing when there are none; click its title to fold it. It shows each container's state, image, published ports, CPU and memory.

- Editors can start, stop, restart and remove them. Everyone can read their logs, in the *⋯* menu.
- *Remove container* stops the container first. Its volumes stay, also those without a name; the dialog lists these, so you can find them on the *Volumes* page.
- A container started with `--rm` is removed by Docker as soon as it stops, together with its volumes without a name. *Stop* therefore asks first.
- Kontama's own container and its agents are marked *Kontama* and can't be stopped, restarted or removed here.
- [Enforcement](security.md#enforcement) also checks these containers before they start or restart.

Kontama has no compose file for these containers, so it can't edit, update or create them again. A host with an older Kontama version can't list them; the page then asks you to update it.

## The stack page

![A stack's page](../img/stack.png)

The column on the left lists the stacks; the `«` button folds it away, and Kontama remembers that per browser.

The toolbar has the main actions:

| Action | What it does |
|---|---|
| Edit | Opens the editor |
| Update | Pulls the newest images and recreates the containers that changed. Can back up the stack's volumes first |
| Stop / Start | Stops or starts all containers |
| Restart | Restarts all containers |
| ⋯ | *Stop & set inactive* (`docker compose down`), *Delete* and more |

Removing actions such as *Delete* show what will be lost and, for important things, ask you to type the name. You can add a reason; it goes into the audit log.

When a button is greyed out, hover it to see why: your role, a running task, or the host being offline.

### Tabs

- **Overview:** containers with status, health, restarts, ports, CPU and memory; actions per container. Below, CPU and memory charts for the last hour, 24 hours or 7 days, as a chart or a table.
- **Logs:** the logs of all services in one view, each service in its own colour. Choose services, filter by text, follow new lines, download or clear the view.
- **Storage:** the volumes and folders the stack uses, with backups.
- **Compose:** the compose file as it is on disk.
- **Terminal:** a shell in one of the stack's containers.
- **History:** deploys, updates, restarts and edits of this stack, with who did them.

![The Logs tab](../img/stack-logs.png)

## The editor

![The editor](../img/editor.png)

*Edit* or *New stack* opens the editor:

- **Services** on the left. Click one to edit its image, ports, storage, restart policy, environment, networks and dependencies in the form on the right. The *Stack* part below holds networks, links shown on the stack page and the `.env` file.
- **compose.yaml** in the middle: the YAML itself. The form and the YAML stay in step.
- **Split / YAML only / Form only / Diff** switch the view. *Diff* shows what changes against the file on disk.
- **Hints** below the YAML, in two groups. *Security* holds the [hardening checks](#hardening-checks). *Reliability* points out floating `latest` tags, no restart policy, no healthcheck and no memory limit. Hints never block a deploy; *Hide* hides one for this stack.
- **Save draft** saves the files without deploying, **Save & deploy** saves and runs `docker compose up -d`, **Discard** throws the changes away. The output of a deploy shows in a drawer.

Leaving the editor with unsaved changes asks first. If the files changed on the host while you were editing, for example through a Git sync, Kontama tells you before you overwrite them.

### Hardening checks

Kontama checks each service of a compose file for settings that weaken the isolation between the container and the host. Each finding has a severity, a fix and, where it helps, an example for `compose.yaml`.

| Check | Severity |
|---|---|
| `privileged: true` | Critical |
| Docker socket mounted | Critical; High when mounted read-only (`:ro`) |
| `cap_add` | Critical for `ALL` and `SYS_ADMIN`; High for `NET_ADMIN`, `SYS_PTRACE`, `SYS_MODULE`, `SYS_RAWIO`, `DAC_READ_SEARCH`, `BPF`, `PERFMON`; Low for others |
| `network_mode: host` | High |
| `pid: host` | High |
| `ipc: host` | Medium |
| Runs as root | Medium |
| No `no-new-privileges` in `security_opt` | Low |
| No `read_only: true` | Low |
| Port published on all addresses | Low |

**Root:** when a service sets `user:`, Kontama checks that. Otherwise it reads the user from the image on the host. If the image is not on the host yet, the hint says that the service *may* run as root; it does not count towards the grade until the image is pulled.

**Grade:** each stack gets a grade from its worst finding:

| Grade | When |
|---|---|
| A | No findings, or only low ones |
| B | At least one medium |
| C | One high, or four or more medium |
| D | Two or more high |
| F | At least one critical |

Hidden hints and reliability hints do not count. The grade shows in the hints panel, next to the stack's name on its page, and in the *Hardening* column of the stack list, where you can sort by it to find the weakest stacks first. The host works the grade out from the files on disk, so it changes after a save, not while you edit; the panel in the editor shows the grade of what you are editing.

### Storage picker

*Add storage* in a service offers the existing volumes of the host, a new named volume or a folder on the host.

## Environment files

- **`.env`** of a stack: edited in the editor's *.env* tab. Compose reads it for `${VARIABLES}` in the compose file.
- **Global .env:** Settings → Global .env holds variables for all stacks of a host. It is saved as `global.env` in the stacks folder.

## Console

*Console* in the sidebar opens a shell in the Kontama container on the host. It is off unless `KONTAMA_ENABLE_CONSOLE=true` is set, because anyone with the console can run any Docker command on the host. Only admins can use it.

## Permissions

Viewers can see stacks, logs and history. Editors can also edit, deploy, start, stop, update and delete them, and start, stop, restart and remove containers without a stack. The terminal is for editors and admins. See [Users and sign-in](users-and-sso.md).
