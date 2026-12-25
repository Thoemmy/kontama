# Updating

## Kontama

```bash
cd /opt/kontama
docker compose pull && docker compose up -d
```

Settings, stacks and backups stay where they are; the database is migrated on start. Kontama shows a notice when a new release is out (Settings → General turns this off, or adds beta releases). The release notes are on [GitHub](https://github.com/Thoemmy/kontama/releases).

## Agents

The hosts list marks agents that are older than the main Kontama. *Update agent* updates one from the main Kontama; see [Hosts](hosts.md#keep-agents-up-to-date). Or, on the agent's host:

```bash
docker compose pull && docker compose up -d
```

*Update agent* pulls the tag that is in the agent's `compose.yaml` again. It updates within that tag (`1` to the newest 1.x), never to a new major version: for that, change the tag on the agent's host first.

## Image tags

The same tags exist for `ghcr.io/thoemmy/kontama` and `ghcr.io/thoemmy/kontama-agent`:

| Tag | |
|---|---|
| `1` | The latest 1.x release (recommended) |
| `1.4` | The latest 1.4.x release: fixes only, no new features |
| `latest` | The latest release |
| `1.4.0` | Exactly this version |
| `beta` | The newest pre-release |
| `nightly` | Built from every change to `master`, for testing (main image only) |

## Updating to 2.0

Kontama 2.0 has no image for 32-bit ARM (`armv7`) any more, for the main Kontama and for agents, because the Node.js version it needs isn't available there. To check a host:

```bash
docker version --format '{{.Server.Arch}}'
```

- `amd64` or `arm64`: change the tag in your `compose.yaml` from `1` to `2` and update as above. Update the main Kontama first, then each agent: on the agent's host, change its image to `ghcr.io/thoemmy/kontama-agent:2` and run `docker compose pull && docker compose up -d`. *Update agent* on the Hosts page doesn't do this, because it pulls the agent's current tag, and `1` stays on 1.x. A 1.x agent keeps working with a 2.0 main Kontama until then.
- `arm`: the host runs a 32-bit system. Pulling 2.0 fails there and the running container stays as it is. Keep the tag `1`, or install a 64-bit system on the host; a Raspberry Pi 3 or newer can run one. Kontama 1.x gets security fixes for 30 days after 2.0 (see the [support policy](../technical/releases.md#support-policy)).

**Single sign-on with allowed domains:** new accounts now need an e-mail address that the provider marks as verified (`email_verified`); the username alone doesn't count any more. Entra ID doesn't send this mark, so turn on *Accept unverified addresses* under Settings → Sign-in & SSO there. Existing accounts are not affected.

**The `compose.yaml` from this repository now sets a project name:** `name: kontama`. If you keep your own file and only change the tag, nothing changes. If you take over the new file and your folder isn't called `kontama`, Compose treats it as another project: the old container keeps running and holds port 5001. Stop it with the old file first, then replace the file and start again:

```bash
docker compose down
# replace compose.yaml, then:
docker compose up -d
```

Settings and stacks stay where they are, because they are in folders on the host.

## Verify the Kontama image

Every release image is signed with cosign (keyless, from GitHub Actions) and carries SLSA build provenance:

```bash
cosign verify ghcr.io/thoemmy/kontama:1 \
  --certificate-identity-regexp '^https://github.com/Thoemmy/kontama/\.github/workflows/docker-release\.yml@refs/tags/v.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

This identity only accepts images signed by the release workflow for a version tag, not by any other workflow or branch. `nightly` images are signed by `.github/workflows/nightly-release.yml@refs/heads/master` instead. The agent image is signed the same way.

In Kontama, a [trust rule](security.md#trust-rules) for `ghcr.io/thoemmy/*` with the same identity and issuer shows it as verified. Kontama's identity patterns must match the whole identity, so keep the `.*` at the end.

### SBOM

Every release image comes with a CycloneDX SBOM (the list of all packages in it) for each platform. It is attached to the GitHub release as a file (for example `kontama-1.6.0-linux-amd64.cdx.json`) and to the platform's image as a signed attestation. To check and read the attestation, look up the digest of your platform first (`amd64` or `arm64`):

```bash
DIGEST=$(docker buildx imagetools inspect ghcr.io/thoemmy/kontama:1 --raw \
  | jq -r '.manifests[] | select(.platform.architecture == "amd64") | .digest')
cosign verify-attestation "ghcr.io/thoemmy/kontama@$DIGEST" --type cyclonedx \
  --certificate-identity-regexp '^https://github.com/Thoemmy/kontama/\.github/workflows/docker-release\.yml@refs/tags/v.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  | jq -r '.payload | @base64d | fromjson | .predicate.components | length'
```

The last line prints the number of packages. Releases from before the SBOM was added have none.

## Coming from Dockge

Kontama started as a fork of Dockge:

1. Stop the old container.
2. In the `data` folder, rename the database `dockge.db` to `kontama.db`, and its `-wal` and `-shm` files if there are any.
3. In your `compose.yaml`, change the image to `ghcr.io/thoemmy/kontama:1` and rename the environment variables from `DOCKGE_*` to `KONTAMA_*`.
4. Start it again. Settings, backups and stacks stay where they are.

Links saved under `x-dockge` in your compose files keep showing.
