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

Every release image comes with a CycloneDX SBOM (the list of all packages in it) for each platform. It is attached to the GitHub release as a file (for example `kontama-1.6.0-linux-amd64.cdx.json`) and to the platform's image as a signed attestation. To check and read the attestation, look up the digest of your platform first (`amd64`, `arm64` or `arm`):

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
