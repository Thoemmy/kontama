# Releases

Kontama is released as two container images on GitHub's registry:

| Image | Dockerfile stage | What it is |
|---|---|---|
| `ghcr.io/thoemmy/kontama` | `release` | The app |
| `ghcr.io/thoemmy/kontama-agent` | `agent` | The headless agent: the server without the frontend, no open port, no healthcheck |

Both are built for `linux/amd64` and `linux/arm64`.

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

## Channels

| Channel | Image tag | Who it is for |
|---|---|---|
| Nightly | `nightly` | Testing what was merged today. Can break. |
| Beta | `beta`, `X.Y.0-beta.N` | Trying the next minor release. Feature complete, may still have bugs. |
| Stable | `latest`, `X`, `X.Y`, `X.Y.Z` | Everyone else. |

Every minor release starts as a beta: `1.6.0-beta.1`, then `-beta.2` for fixes. When a beta has run for about a week without new problems, the same commit (or the last fix) is released as `1.6.0`. Patch releases (`1.6.1`) fix bugs and security problems only and skip the beta when the fix is small.

## What counts as breaking

A change is breaking when an update from the previous release needs the user to do something, or stops something that worked:

- An environment variable, setting or default that is removed or renamed, or a default that changes behaviour.
- A database or data folder change that can't be undone by going back to the previous version.
- A stack, compose file or backup that worked and no longer does.
- An agent that must be updated in the same step as the main Kontama.
- A permission that a role loses.

Breaking changes wait for the next major version, or come with a migration that does the step for the user. Until then the old way keeps working, with a deprecation note in the release notes and in the app. A new feature, a new setting with a safe default, or a stricter check that can be turned off is not breaking.

## Support policy

| Version | Security fixes | Bug fixes |
|---|---|---|
| Latest minor release (for example 1.6.x) | Yes | Yes |
| The minor release before it (1.5.x) | Yes, for 30 days after the next minor or major release | No |
| Older releases, betas and nightly | No | No |

A fix comes as a patch release of the supported minor versions, and the images of supported versions are rebuilt when the base image gets a security fix. `SECURITY.md` says the same for reporters.

## Making a release

Each major and minor release gets a **Release** issue (the issue form of the same name), which holds the checklist and collects what must be done before the stable release. In short:

1. Make sure `master` is green: CI, the UI tests and the release check. No open critical or high Dependabot or code scanning alert.
2. Finish the version's section in `CHANGELOG.md` (see [Release notes](#release-notes)) and merge it.
3. On GitHub, draft a new release with the tag `vX.Y.0-beta.1` on `master`, leave the text empty, and tick **Set as a pre-release**. Publish it. That starts **Docker Image - Release** (`.github/workflows/docker-release.yml`).
4. Wait for the workflow to finish. If the scan stops it, see below. Its last steps verify the images and then move the tags.
5. Run the beta for about a week, on a test host updated from the last stable release.
6. Set the release date in the changelog heading, merge it, and publish `vX.Y.0` on `master` as a normal release, marked as the latest release. Agents can then be updated from the Hosts page.

A patch release is steps 1 to 4 with a normal release and the tag `vX.Y.Z`. It gets no Release issue: the pull requests and the release notes are enough. To build an existing release again, for example after a base image fix, run the same workflow by hand with the tag as input.

## What the release workflow does

1. Checks out the tag and checks that it looks like a version.
2. Writes the text of the GitHub release from `CHANGELOG.md` (`.github/scripts/release-notes.sh`), and stops when the version has no section there. A manual run skips this.
3. Sets the version in `package.json` and builds the frontend.
4. Asks GitHub whether the release is a pre-release and which release is the latest, and works out the image tags from that.
5. Builds both images and pushes them by digest only, without a tag. The build cache is reused, except for the base stage: it runs `apt-get upgrade`, so every release gets current Debian packages.
6. Scans every platform of both images with Trivy (`.github/scripts/trivy-gate.sh`). A critical vulnerability that has a fixed version stops the release here: the job fails and no tag moves. Everything else is listed in the job summary. Findings without a fix, mostly Debian packages, don't stop it.
7. Signs both images with keyless cosign. The certificate names the workflow and the tag, so users can check that GitHub Actions built the image from this repository.
8. Adds a build provenance attestation for both images (`actions/attest`), stored with GitHub and next to the image in the registry.
9. Creates a CycloneDX SBOM for each platform of both images with Trivy, attaches it to the platform's digest as a signed cosign attestation, and uploads the files to the GitHub release.
10. Verifies the signature, the provenance and the SBOM attestations of what it just pushed, as a user would.
11. Points the tags at the checked digests (`docker buildx imagetools create`) and checks that each tag carries the signed digest.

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

The release workflows only run after a merge or a release, so a broken one would only show then. **Release check** (`.github/workflows/release-check.yml`) runs on pull requests that change the release workflows, the Dockerfile, `package.json` or `package-lock.json`. It builds the release images without pushing them, for both platforms, scans the amd64 images with the same Trivy gate as the release, and verifies the published image with the cosign it installs. Signing itself can't be tried in a pull request.

## Dependency updates and scans

- **Dependabot** (`.github/dependabot.yml`) proposes updates once a week for the GitHub Actions, the base images and the npm packages. Only versions that are a week old are proposed. Minor and patch versions come grouped in one pull request per ecosystem; major versions come one by one.
- **Dependency scan** (a job in `.github/workflows/ci.yml`) checks `package-lock.json` with Trivy on every pull request. For now it only warns: findings are in the job summary and show as warnings on the pull request.
- **Release check** and the release itself scan the images and fail on a critical vulnerability that has a fix (see above).
- **CodeQL** (GitHub's default setup) scans the code on pull requests and on `master`.

## Repository settings

These settings are made on GitHub by a repository admin and are not stored in the repository. They are the part of the release process that the workflows can't do themselves.

### Protect master

**Settings → Rules → Rulesets → Default Branch Rules** (the ruleset that already blocks deletion and force pushes), then under **Branch rules**:

1. Tick **Require a pull request before merging**. Required approvals can stay at 0 while there is one maintainer; tick **Dismiss stale pull request approvals when new commits are pushed** if you set it higher later.
2. Tick **Require status checks to pass**, tick **Require branches to be up to date before merging**, and add these checks: `ubuntu-latest`, `windows-latest`, `UI tests 1/4`, `UI tests 2/4`, `UI tests 3/4`, `UI tests 4/4`. Only checks that have run in the last week can be picked; open a pull request first if one is missing. Don't add `Build the release image (no push)`: it only runs when the release files change, and a required check that never runs blocks the merge.
3. Tick **Require code scanning results** with the tool **CodeQL**, so a pull request with a new high or critical alert can't be merged.
4. Leave **Bypass list** empty, or add only yourself as **Repository admin** for emergencies.
5. **Save changes**.

### Protect release tags

**Settings → Rules → Rulesets → New ruleset → New tag ruleset**:

1. Name: `Release tags`, **Enforcement status**: Active.
2. **Target tags → Add target → Include by pattern**: `v*`.
3. Tick **Restrict updates**, **Restrict deletions** and **Block force pushes**. Leave **Restrict creations** off: publishing a release creates the tag.
4. **Bypass list**: add **Repository admin**, so a broken tag can still be fixed by hand.
5. **Create**.

A published version tag can then not be moved to another commit, so `v1.6.0` always means the same code as the signed image.

### Security features

**Settings → Advanced Security** (on older pages: **Code security and analysis**):

1. **Private vulnerability reporting**: **Enable**. Reporters then use **Security → Report a vulnerability**, and GitHub notifies the maintainers.
2. **Dependabot alerts**: on. **Dependabot security updates**: **Enable**, so a fix for an alert comes as a pull request right away, outside the weekly schedule.
3. **Grouped security updates**: on.
4. **Code scanning → CodeQL analysis**: keep the default setup.
5. **Secret Protection** and **Push protection**: keep them on.

### Alert notifications

To get a mail for every new Dependabot alert: on your profile, **Settings → Notifications → Dependabot alerts**, choose **Email**.

## Release notes

The notes are written in [`CHANGELOG.md`](../../CHANGELOG.md), in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. The release workflow copies the version's section to the GitHub release and adds the list of pull requests. It replaces whatever text the release had.

- A pull request that users notice adds a line under `## [Unreleased]`, in the group **Added**, **Changed**, **Fixed** or **Security**.
- For a release, move these lines to a section `## [X.Y.Z] - Unreleased`, start it with a few lines on the main topics, and add its link at the end of the file.
- A beta uses the section of the version it leads to, or its own (`## [X.Y.Z-beta.1]`) if there is one.
- A stable release needs its date in the heading: `## [X.Y.Z] - 2026-12-25`. The workflow stops if it still says *Unreleased*. Change the links at the end of the file from `master` to the tag as well.

Write what changed for users, in plain words. Under *Before you update*, list anything they must do: a new variable, a changed default, a step for the agents. To see the text before a release:

```bash
.github/scripts/release-notes.sh 2.0.0-beta.1
```

If the workflow stops because of the changelog, no image was built. Fix the changelog on `master`, delete the release and its tag on GitHub, and publish it again. Don't start the workflow by hand instead: that skips the check, and the release keeps its old text.
