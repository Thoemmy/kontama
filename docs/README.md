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

## Screenshots

The pictures in `img/` are made from the test data, so they show made-up stacks and images. To make them again after a change to the interface:

```bash
npm run build:frontend
bash tests/e2e/run.sh docshots
```
