# Kontama documentation

Kontama manages Docker `compose.yaml` stacks on one or more hosts from a web interface. Your compose files stay ordinary files in a folder, and `docker compose` keeps working on them.

![The overview page](img/dashboard.png)

## User guide

For people who run Kontama and work with it day to day.

| Page | What it covers |
|---|---|
| [Getting started](user/getting-started.md) | Install, first sign-in, the layout, existing stacks |
| [Stacks](user/stacks.md) | Create, edit, deploy and update stacks; logs, resources, terminal |
| [Git sync](user/git-sync.md) | Load stacks from a Git repository, drift, auto-deploy |
| [App templates](user/templates.md) | Start a stack from a template catalog |
| [Images](user/images.md) | Images, updates, comparing before an update, pins, registries |
| [Storage and networks](user/storage.md) | Volumes and their files, backups, the backup overview, networks |
| [Scheduled jobs](user/jobs.md) | Backups, image cleanup and updates on a schedule |
| [Security](user/security.md) | Vulnerability scans, SBOM, signatures, enforcement |
| [Hosts](user/hosts.md) | Agents and full instances as further hosts |
| [Users and sign-in](user/users-and-sso.md) | Roles, single sign-on, sessions |
| [Logs](user/logs.md) | Activity log, audit log, server log |
| [Configuration](user/configuration.md) | Environment variables, proxies, network access, embedding |
| [Updating](user/updating.md) | Updating Kontama and its agents, image tags, verifying images |
| [FAQ](user/faq.md) | Common questions and problems |

## Technical documentation

For people who work on Kontama's code, or want to know how it works inside.

| Page | What it covers |
|---|---|
| [Architecture](technical/architecture.md) | The server, socket events, roles, data, logs and the frontend |
| [Agents and hosts](technical/agents.md) | How headless agents and full instances are connected; the link protocol |
| [Security model](technical/security-model.md) | Sessions, roles, downloads, headers, secrets, agents, signed images |
| [Development](technical/development.md) | Running from source, checks, and what common changes touch |
| [Testing](technical/testing.md) | The UI tests, the fake Docker, writing a suite |
| [Releases](technical/releases.md) | Image tags, the release and nightly workflows, release notes |

## Screenshots

The pictures in `img/` are made from the test data, so they show made-up stacks and images. To make them again after a change to the interface:

```bash
npm run build:frontend
bash tests/e2e/run.sh docshots
```
