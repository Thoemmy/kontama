# Releases

Kontama is released as two container images on GitHub's registry:

| Image | Dockerfile stage | What it is |
|---|---|---|
| `ghcr.io/thoemmy/kontama` | `release` | The app |
| `ghcr.io/thoemmy/kontama-agent` | `agent` | The headless agent: the server without the frontend, no open port, no healthcheck |

Both are built for `linux/amd64`, `linux/arm64` and `linux/arm/v7`.

## Versions and tags

Versions follow [semantic versioning](https://semver.org/): `1.4.0`, and `1.5.0-beta.1` for a pre-release. The version in `package.json` is not changed by hand. The release workflow sets it from the tag before it builds, and the app shows that version and compares it with GitHub's releases.

| Image tag | Points to |
|---|---|
| `1.4.0` | That release |
| `1.4` | The latest release of minor version 1.4, so fixes come in but no new features |
| `1` | The latest release of major version 1 |
| `latest` | The latest release |
| `beta` | The newest pre-release |
| `nightly` | The last build from `master` (app only, amd64 and arm64) |

GitHub's own release list decides which tags move. So building an older release again, or publishing a fix for an older major version, never moves `latest` back.

## Making a release

1. Make sure `master` is green: CI and the UI tests.
2. Write the release notes (format below).
3. On GitHub, draft a new release with a new tag `vX.Y.Z` on `master`, paste the notes, and choose whether it is a pre-release.
4. Publish it. That starts **Docker Image - Release** (`.github/workflows/docker-release.yml`).
5. Wait for the workflow to finish. Its last step verifies the published images.

To build an existing release again, for example after a base image fix, run the same workflow by hand with the tag as input.

## What the release workflow does

1. Checks out the tag and checks that it looks like a version.
2. Sets the version in `package.json` and builds the frontend.
3. Asks GitHub whether the release is a pre-release and which release is the latest, and works out the image tags from that.
4. Builds both images and pushes them by digest only, without a tag. The build cache is reused, except for the base stage: it runs `apt-get upgrade`, so every release gets current Debian packages.
5. Scans every platform of both images with Trivy (`.github/scripts/trivy-gate.sh`). A critical vulnerability that has a fixed version stops the release here: the job fails and no tag moves. Everything else is listed in the job summary. Findings without a fix, mostly Debian packages, don't stop it.
6. Signs both images with keyless cosign. The certificate names the workflow and the tag, so users can check that GitHub Actions built the image from this repository.
7. Adds a build provenance attestation for both images (`actions/attest`), stored with GitHub and next to the image in the registry.
8. Creates a CycloneDX SBOM for each platform of both images with Trivy, attaches it to the platform's digest as a signed cosign attestation, and uploads the files to the GitHub release.
9. Verifies the signature, the provenance and the SBOM attestations of what it just pushed, as a user would.
10. Points the tags at the checked digests (`docker buildx imagetools create`) and checks that each tag carries the signed digest.

### When the scan stops a release

The pushed digest stays in the registry without a tag; nobody pulls it by accident. Then:

- Fixable in Kontama (an npm package): update it, merge, and publish a new patch release.
- Fixable in the base image: run the workflow again by hand with the same tag. The base stage is never taken from the cache, so the rebuild gets the fixed packages.
- Only in an exceptional case, when the finding doesn't affect Kontama and the release can't wait: run the workflow by hand with **allow-critical** ticked. The findings are then listed as warnings. Say why in the release notes.

The identity to verify against is

```
^https://github.com/Thoemmy/kontama/\.github/workflows/docker-release\.yml@refs/tags/v.*
```

The user guide shows the commands: [Verify the Kontama image](../user/updating.md#verify-the-kontama-image).

## Nightly builds

**Docker Image - Nightly** (`.github/workflows/nightly-release.yml`) runs on every push to `master` that changes more than documentation (Markdown files and `docs/`) and GitHub templates, and can be started by hand. It pushes `kontama:nightly` for amd64 and arm64, signed and attested like a release, with a nightly mark in the version.

## Release check

The release workflows only run after a merge or a release, so a broken one would only show then. **Release check** (`.github/workflows/release-check.yml`) runs on pull requests that change the release workflows, the Dockerfile, `package.json` or `package-lock.json`. It builds the release images without pushing them, for all three platforms, scans the amd64 images with the same Trivy gate as the release, and verifies the published image with the cosign it installs. Signing itself can't be tried in a pull request.

## Release notes

The notes tell users what changed for them, in plain words, grouped by topic:

```markdown
## <Main topic>

What users can do now, and where to find it.

## Fixes

- What was wrong, and what happens now.

## Settings

New environment variables or settings, if any.

## What's Changed
* <Pull request title> by @<author> in <pull request link>

**Full Changelog**: https://github.com/Thoemmy/kontama/compare/vX.Y.(Z-1)...vX.Y.Z
```

Mention anything users must do when they update: a new variable, a changed default, a step for the agents. Agents can be updated from the Hosts page after the main Kontama has been updated (see [Updating](../user/updating.md)).
