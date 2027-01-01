# Changelog

What changed in each release of Kontama. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [semantic versioning](https://semver.org/).

A pull request that users notice adds a line under *Unreleased*. A release's section becomes the text of its [GitHub release](https://github.com/Thoemmy/kontama/releases); see [Releases](https://github.com/Thoemmy/kontama/blob/master/docs/technical/releases.md#release-notes).

## [Unreleased]

## [2.0.0] - Unreleased

Kontama 2.0 shows and operates containers that don't belong to a stack, grades how well your stacks are hardened, and switches hosts in one place. It runs on Node.js 26 and is built for 64-bit systems only.

### Before you update

1. **Check the architecture of every host**, the main Kontama and each agent, with `docker version --format '{{.Server.Arch}}'`. On `amd64` and `arm64` you can update. On `arm` (32-bit) there is no 2.0 image: keep the tag `1` there, or install a 64-bit system.
2. **Single sign-on with allowed domains:** new accounts now need an e-mail address that the provider marks as verified. Entra ID never does, so turn on *Accept unverified addresses* under Settings → Sign-in & SSO after the update. Existing accounts are not affected.
3. **Change the tag** from `1` to `2` in `compose.yaml` and run `docker compose pull && docker compose up -d`: the main Kontama first, then each agent on its own host. *Update agent* pulls the agent's current tag, so it stays on 1.x while that is `1`. A 1.x agent keeps working with a 2.0 main Kontama in the meantime.
4. **Only if you take over the new example `compose.yaml`:** it sets the project name `kontama`. If your folder has another name, run `docker compose down` with the old file first.

The full steps are in [Updating to 2.0](https://github.com/Thoemmy/kontama/blob/master/docs/user/updating.md#updating-to-20). Kontama 1.x gets security fixes for 30 days after 2.0.0.

### Added

- **Containers without a stack:** a group on the Stacks page lists containers started with `docker run` or by another tool, on every host. Start, stop, restart and remove them, and read their logs. Enforcement checks them too, and Kontama's own container is protected. An agent has to run 2.0 for this. See [Containers without a stack](https://github.com/Thoemmy/kontama/blob/master/docs/user/stacks.md#containers-without-a-stack).
- **Hardening checks:** every stack gets a security grade from A to F for settings that give a container more power than it needs, such as `privileged`, the Docker socket or running as root. The editor lists the findings with an example of how to fix each. See [Hardening checks](https://github.com/Thoemmy/kontama/blob/master/docs/user/stacks.md#hardening-checks).
- **Host switcher** in the top bar, on phones under the header. The choice stays when you change the page.
- **Stack folders with upper case letters**, such as `Keycloak`, work. New stacks still get lower case names.
- **Image tag `X.Y`**, for example `2.0`: gets fixes, but no new features.
- **User guide and technical documentation** in [`docs/`](https://github.com/Thoemmy/kontama/blob/master/docs/README.md).

### Changed

- **Breaking:** no images for 32-bit ARM (`armv7`) any more. Node.js 26 has no official build for it, and Node.js 22 gets no security fixes after April 2027.
- **Breaking:** single sign-on with allowed domains counts only verified e-mail addresses, unless the new setting *Accept unverified addresses* is on. It is off by default.
- *Remove unused* for volumes takes only volumes without a name and leftovers of stacks deleted in Kontama. Volumes of a compose project that is only down are kept.
- **Overview:** CPU and memory count all online hosts, and name the busiest one. Each host shows its own under *Hosts and agents*.
- A stack with a finished one-off container, such as a migration, counts as running. Updates restart it, and backups stop it first.
- No new environment variables. The only new setting is *Accept unverified addresses*.

### Fixed

- Images set through `global.env`, override files, `include` or YAML anchors are found by the update check and by enforcement.
- Stacks whose compose file sets its own `name:` are recognised as running: *Update* and Git auto-deploy restart them, and backups find their volumes and stop them first.
- The container's healthcheck works with `KONTAMA_HOSTNAME`, `0.0.0.0`, `::` and IPv6 addresses, and an error page counts as unhealthy.
- An admin from single sign-on can no longer remove, turn off or demote the last admin with a password. If the identity provider then failed, nobody could sign in as admin.
- Long answers from an agent, up to 16 MB, no longer end its connection.
- Menus in tables and panels are no longer cut off.
- A long stack list no longer makes the whole stack page scroll.
- Hints in input fields are readable in the dark theme.
- Some dialogs showed the name of a text instead of the text: during setup, when renaming a host, and for session errors. Some German dialogs were partly in English.

### Security

- **Enforcement** starts exactly the images it checked: they are pulled and built first, then checked, and nothing is pulled or built after that.
- **Release images** are scanned with Trivy before they are tagged; a critical vulnerability that has a fix stops the release. Each platform comes with a signed CycloneDX SBOM. See [Verify the Kontama image](https://github.com/Thoemmy/kontama/blob/master/docs/user/updating.md#verify-the-kontama-image).
- Vulnerabilities can be reported privately; see the [security policy](https://github.com/Thoemmy/kontama/blob/master/SECURITY.md).

## [1.4.0] - 2026-12-15

Files travel through an agent's connection: backups, volume files and SBOMs. Agents can be updated and given a new key from the main Kontama. [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.4.0)

## [1.3.0] - 2026-12-15

Headless agents: hosts that dial home and need no open port, pages or accounts. Connected hosts, broken since 1.0.0, work again. [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.3.0)

## [1.2.0] - 2026-12-14

A new look with sidebar and top bar, shared tables, a notification centre, history tabs, and stricter sign-in limits. Behind a reverse proxy, set `KONTAMA_TRUST_PROXY`. [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.2.0)

## [1.1.0] - 2026-12-12

The session moved into a cookie that scripts can't read, and a Content-Security-Policy was added. To show Kontama inside a dashboard, set `KONTAMA_FRAME_ANCESTORS`. [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.1.0)

## [1.0.1] - 2026-12-12

Security updates for dependencies and the image. [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.0.1)

## [1.0.0] - 2026-12-11

The first release, based on [Dockge](https://github.com/louislam/dockge). [Release notes](https://github.com/Thoemmy/kontama/releases/tag/v1.0.0)

[Unreleased]: https://github.com/Thoemmy/kontama/compare/v1.4.0...master
[2.0.0]: https://github.com/Thoemmy/kontama/compare/v1.4.0...master
[1.4.0]: https://github.com/Thoemmy/kontama/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Thoemmy/kontama/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Thoemmy/kontama/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Thoemmy/kontama/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/Thoemmy/kontama/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Thoemmy/kontama/releases/tag/v1.0.0
