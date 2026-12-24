# Security

Kontama can scan images for known vulnerabilities, list their packages, check who signed them and, if you want, block images that fail these checks. Everything here is off until you turn it on, per host.

## Vulnerability scans

![Vulnerability scan settings](../img/settings-scans.png)

Settings → Vulnerability scans. Scans use [Trivy](https://trivy.dev), which runs in its own container (`aquasec/trivy`) and reads the images from the local Docker engine. Nothing is pulled again and no registry login is needed.

- **Vulnerability scans:** turns scanning on. The first scan downloads the Trivy image and its vulnerability database (about 150 MB), kept in the volume `kontama-trivy-cache`.
- **Scan after an update:** scans a stack's images after it was updated.
- **Scan all images:** never, daily or weekly.
- **Trivy image:** another version or a mirror.
- **Vulnerability database** and **Java database:** an OCI repository to download Trivy's databases from, such as a mirror or a proxy cache in your registry. Empty means Trivy's default (`mirror.gcr.io`, then `ghcr.io`).

*Scan* on an image, *Scan all* on the images page or the security page, and the stack list's vulnerability column all use the same results.

## The security page

![The security page](../img/security.png)

*Security* in the sidebar sums up the findings of every host:

- **Priority:** a score per vulnerability and per image from its severity, whether it is known to be exploited (the [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) list, with its due date), how likely it is to be exploited soon ([EPSS](https://www.first.org/epss/)), whether a fix exists and whether a running container uses the image.
- **Fix first:** the vulnerabilities with the highest priority, with the package and the version that fixes them.
- **Images by priority:** which images to update first.
- **Vulnerabilities:** every finding across hosts, to filter, sort and export.
- **Packages:** search all scanned images for a package, for example when a new vulnerability is announced. Add `@version` to narrow it down (`log4j-core@2.14`).

The KEV list and EPSS scores are downloaded from `www.cisa.gov` and `api.first.org`.

## SBOM

A scan also lists an image's packages. On an image's page, *Packages* shows them and *SBOM* downloads a software bill of materials as CycloneDX or SPDX.

## Image signatures

![Image signature settings](../img/settings-signatures.png)

Settings → Image signatures. Kontama asks the registry whether an image is signed with [cosign](https://github.com/sigstore/cosign) (Sigstore). Where a trust rule applies, cosign verifies the signature in its own short-lived container.

- **Check signatures:** off by default. When on, all images are checked once a day.
- **Check after a stack update:** checks a stack's images right after an update.

### Trust rules

Anyone can sign an image, so a signature alone says little. A trust rule says who must have signed which images; for an image, the most specific matching rule applies.

| Field | |
|---|---|
| Images | Registry and repository, `*` matches anything. Docker Hub names can be short (`nginx`, `myorg/*`) |
| Kind | **Keyless:** signed in a CI pipeline with a short-lived certificate, e.g. GitHub Actions. You give the identity and the issuer. **Key:** signed with a cosign key pair. You paste the public key (`cosign.pub`) |
| Identity | Keyless only. A regular expression that must match the whole identity in the certificate, so end it with `.*` to allow anything after it |
| Build provenance | Optional: also check the SLSA build provenance, and who must appear in its certificate |

Keyless rules need access to `tuf-repo-cdn.sigstore.dev` and `rekor.sigstore.dev`.

| Result | Meaning |
|---|---|
| Verified | Signed by the signer the rule names |
| Attested | No signature, but a verified build provenance from the signer the rule names |
| Signed | A signature exists, but no rule says whom to trust |
| Untrusted signature | Signed, but not by the signer the rule names |
| Not signed | No cosign signature. Many images aren't signed; with a rule for the image, this counts as a failure |
| Built locally | Not from a registry, so there is nothing to check |
| Check failed | The check didn't finish; this says nothing about the signature |

[Updating](updating.md#verify-the-kontama-image) has a trust rule for Kontama's own images.

## Enforcement

![Enforcement settings](../img/settings-enforcement.png)

Settings → Enforcement stops containers from starting with images that fail this host's checks. It is off by default.

- **Trust rules:** blocks images a trust rule applies to when their signature doesn't verify. Needs signature checks.
- **Known exploited vulnerabilities:** blocks images with critical vulnerabilities on the KEV list. Needs vulnerability scans.

How it works:

- It applies to deploy, start, restart and update (stack page and stack list), to starting one service, to pulling on the images page, to scheduled stack updates and to Git auto-deploys.
- The images are read from the compose file as `docker compose` reads it, with `global.env`, override files, `include` and YAML anchors. When it can't read the file, nothing starts.
- Images not yet on the host are pulled first, and so are those with a `pull_policy` like `always` or `daily`. Services with `build:` are built first if their image isn't there yet. After the check, Compose neither pulls nor builds. An image that changed in the meantime is checked again.
- Building runs the Dockerfile before its result can be checked; only the finished image is.
- When you start one service, the images of the services it depends on are checked too.
- Images without a scan or signature check are checked then, and the deploy waits for that.
- A pulled or updated image that fails isn't used: its tag goes back to the image it had before.
- When you are blocked, Kontama shows why. An admin can go ahead anyway with a reason; blocks and overrides go to the activity and audit logs.
- Scheduled updates and Git auto-deploys can't ask: they stop and report the block.
