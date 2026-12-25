# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| Latest minor release (for example 1.6.x) | ✅ Security and bug fixes |
| The minor release before it (1.5.x) | ✅ Security fixes, for 30 days after the next minor or major release |
| Older releases | ❌ |
| Betas and `nightly` | ❌ For testing only |

Security fixes come as patch releases. Images of supported versions are also rebuilt when their base image gets a security fix, so pulling the `1`, `1.6` or `latest` tag again gets them. The full policy is in [docs/technical/releases.md](docs/technical/releases.md#support-policy).

## Reporting a vulnerability

Please report it privately on GitHub: [Security → Report a vulnerability](https://github.com/Thoemmy/kontama/security/advisories/new). GitHub notifies the maintainer, and we can discuss and fix it there before anything is public.

Please don't open a public issue, discussion or pull request for a vulnerability, and don't post details anywhere else until a fix is released.

Helpful in a report: the Kontama version, how Kontama is run (instance or agent, behind a proxy or not), the steps to reproduce, and what an attacker can reach with it.

What to expect:

- An answer within a week.
- A fix in a patch release of the supported versions, with a GitHub security advisory that credits you if you like.

## Release images

Every release image is signed with cosign, carries SLSA build provenance and a CycloneDX SBOM, and is scanned with Trivy before it is tagged. How to verify them: [Verify the Kontama image](docs/user/updating.md#verify-the-kontama-image).

## Bug bounty platforms

Kontama has no bug bounty. Reports sent through third-party bug bounty platforms or by email are ignored; please use GitHub's private reporting only.
