<div align="center" width="100%">
    <img src="./frontend/public/icon.svg" width="128" alt="" />
</div>

# Kontama

A self-hosted manager for Docker `compose.yaml` stacks: easy to use, reactive and file based.

Kontama started as a fork of [Dockge](https://github.com/louislam/dockge) by Louis Lam and has grown its own look and features since.

> **Status:** in active development. Stable releases follow [semantic versioning](https://semver.org/) and only change in a breaking way with a new major version; new features come as a beta first. See the [release channels](docs/technical/releases.md#channels) and the [supported versions](SECURITY.md#supported-versions).

## ⭐ Features

**Stacks**
- 🧑‍💼 **Stacks:** create, edit, start, stop, restart, update and delete `compose.yaml` stacks. A dashboard shows every host and stack at a glance, with container health: unhealthy containers, containers that keep restarting and containers close to their memory limit.
- ⌨️ **Editor:** YAML with an inspector beside it, a diff before you save, hints on common compose mistakes (floating `latest` tags, no restart policy, no memory limit, ports open on all addresses, …), and output from deploys in a drawer.
- 📜 **Logs:** filter, choose services and see each in its own colour.
- 📈 **Resources:** uptime and restarts per container. CPU and memory charts for the last hour, 24 hours or 7 days.
- 🔀 **Git sync:** load stacks from a Git repository and see when they drift from it. Auto-deploy new commits if you want.
- 🧩 **App templates:** start a stack from a Portainer or Arcane template catalog.

**Images, storage and networks**
- 🖼️ **Images:** see what each image is used by, its layers and packages, and whether a newer version exists, including newer version tags. Before an update, see what it fixes and how much it downloads. Pin a floating tag like `latest` to its version.
- 🔑 **Registries:** log in to private registries per host.
- 💾 **Volumes:** browse and edit the files in a volume. Back volumes up, restore them, and download or upload backups. A backup overview lists the backups of every host and can test-restore them.
- 🌐 **Networks:** list, create, remove and prune networks.
- ⏰ **Scheduled jobs:** volume backups that keep the last N, cleanup of unused images (with pinned images that always stay), and updates with a backup first.

**Security**
- 🛡️ **Vulnerability scans** with [Trivy](https://trivy.dev), run as a separate container: on demand, after a pull or on a schedule. A security page lists every CVE across hosts, ranked with the CISA KEV list and EPSS scores.
- 📦 **SBOM:** the packages in every image, searchable across hosts, and downloadable as CycloneDX or SPDX.
- ✍️ **Signatures:** check images with [cosign](https://github.com/sigstore/cosign) against your trust rules (keyless or with a public key), including SLSA build provenance.
- 🚦 **Enforcement:** if you want, block a deploy or pull per host when a trust rule fails or an image has critical CVEs that are known to be exploited. An admin can deploy anyway, and it is logged.
- 👥 **Users and roles:** admin, editor and viewer. Single sign-on with OpenID Connect (Entra ID, Keycloak, Authentik, Google, …).
- 📋 **Logs area:** an activity log, an audit log of who did what, and the server log, with filters and CSV export.

**Everywhere**
- 🕷️ **Several hosts:** manage stacks on several Docker hosts from one interface, with a slim agent that dials home from each host or with full Kontama instances.
- ⌘ **Command palette** and a layout made for phones. In English and German.
- 📙 **File based:** your compose files stay on your drive as usual. `docker compose` works on them as before.

## 🔧 How to Install

Requirements: Docker 20+ (or Podman with `podman-docker`) on Linux, amd64 or arm64.

```bash
mkdir -p /opt/stacks /opt/kontama
cd /opt/kontama
curl https://raw.githubusercontent.com/Thoemmy/kontama/master/compose.yaml --output compose.yaml
docker compose up -d
```

Kontama is now running on http://localhost:5001. Stacks live in `/opt/stacks`; to keep them elsewhere, see [Getting started](./docs/user/getting-started.md).

To update: `docker compose pull && docker compose up -d`.

## 📖 Documentation

The [documentation](./docs/README.md) covers everything in detail, with screenshots:

- [Getting started](./docs/user/getting-started.md): install, first sign-in, the layout, existing stacks
- [Stacks](./docs/user/stacks.md), [Git sync](./docs/user/git-sync.md), [App templates](./docs/user/templates.md)
- [Images](./docs/user/images.md), [Storage and networks](./docs/user/storage.md), [Scheduled jobs](./docs/user/jobs.md)
- [Security](./docs/user/security.md): scans, SBOM, signatures, enforcement
- [Hosts](./docs/user/hosts.md): agents and full instances
- [Users and sign-in](./docs/user/users-and-sso.md), [Logs](./docs/user/logs.md)
- [Configuration](./docs/user/configuration.md): environment variables, reverse proxies, HTTPS inspection, network access
- [Updating](./docs/user/updating.md): tags, verifying images, coming from Dockge
- [FAQ](./docs/user/faq.md)

![The overview page](./docs/img/dashboard.png)

## 🗣️ Community and Contribution

- Bug reports and planned work: https://github.com/Thoemmy/kontama/issues
- Questions and feature ideas: https://github.com/Thoemmy/kontama/discussions
- Translations: Kontama is in English and German; for another language, see the [translation guide](./frontend/src/lang/README.md)
- Pull requests: please read the [guide](./CONTRIBUTING.md) first
- Vulnerabilities: report them privately, as the [security policy](./SECURITY.md) describes
- What changed in each release: [changelog](./CHANGELOG.md)

## FAQ

Common questions, such as managing existing stacks or a forgotten password, are answered in the [FAQ](./docs/user/faq.md).

## Credits

Kontama is based on [Dockge](https://github.com/louislam/dockge) by Louis Lam, released under the [MIT License](./LICENSE). It is built on [Compose V2](https://docs.docker.com/compose/migrate/).
