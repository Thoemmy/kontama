# 16 — Image signatures (cosign / Sigstore)

**Files reviewed:** `backend/signatures.ts`, `backend/agent-socket-handlers/signature-socket-handler.ts`,
`frontend/src/components/settings/SignatureRuleDialog.vue` (for the identity example), and
`backend/tool-container.ts`.

Done well: signature checks are off by default. Rule input is validated (pattern charset, PEM
key format, compilable regexes, `https://` issuers). cosign runs in its own container *without*
the Docker socket and verifies against the image **digest** (`repo@sha256:…`), not a tag. An
image that is signed but matches no rule is reported as `signed`, not `verified`. Locally built
images under a rule fail the check (`local`). For keyless rules, a provenance attestation alone
is not mistaken for a signature (`bundleIdentity`, `KEY_SIGNED_MESSAGE`). Changing the rules
invalidates stored verdicts (`sigRulesChangedAt`).

---

## 16.1 The registry password is put on cosign's command line — Medium

```ts
} else if (client.creds) {
    args.push("--registry-username", client.creds.username, "--registry-password", client.creds.password);
}
```

`runCosign()` passes the stored registry login (or the bearer token from `client.bearerToken()`)
as **command-line arguments** to `docker run` / `docker create`. They are then visible:
- in the host's process list (`ps aux` shows the `docker` CLI's arguments) to every local user
  and to monitoring agents that collect command lines,
- in the container's `Config.Cmd` (`docker inspect <id>`, or Kontama's own container views)
  while the cosign container exists. With a custom CA (`runToolContainer` → `docker create`)
  that container is created *before* it runs and removed only afterwards,
- in Docker daemon debug logs and audit tools such as auditd/Falco.

The Trivy path deliberately avoids this (`runTrivyRemote`: "The login goes in by name only (-e
NAME), so it doesn't show in the process list"), so the two tools are inconsistent.

**Fix:** cosign also reads logins from a Docker `config.json` (go-containerregistry's default
keychain). Write a temporary config that holds only this registry's auth, copy it into the
container (the way `runToolContainer` already copies the CA bundle) and point `DOCKER_CONFIG`
at it, instead of using `--registry-*` flags. Prefer the short-lived, pull-scoped bearer token
over the password whenever one is available.

## 16.2 Identity regexes are unanchored, so "contains" is enough — Medium

**Status: ✅ Fixed.** Kontama now anchors the pattern itself: cosign gets `^(?:pattern)$` (`wholeIdentity` in `backend/signatures.ts`), so it has to match the whole certificate identity; a rule that allows anything after a prefix ends in `.*`. A migration adds `.*` to saved patterns that started with `^` and had no end, so they keep meaning “starts with”; patterns without `^` now match exactly (fail closed). The dialog's example and hint say so. e2e: `signatures.js` (`github.com/nginx/` and `^https://github.com/nginx/` no longer accept the nginx workflow; `…/.*` does).

Keyless rules pass `identity` to cosign as `--certificate-identity-regexp`. Go's `MatchString`
is **not anchored**: the certificate identity only has to *contain* a match. The UI example
(`^https://github.com/myorg/`) is anchored at the start, but nothing enforces or checks that.
Rules a user may plausibly type:

| Rule identity | Accepted signer (anyone can get one from Sigstore) |
|---|---|
| `alice@gmail.com` | `malice@gmail.com` (Google issuer). `.` also matches any char |
| `myorg/myrepo` | `https://github.com/attacker/x/.github/workflows/a.yml@refs/heads/myorg/myrepo` |
| `github.com/myorg/` | a branch named `github.com/myorg/…` in any attacker repo |

In each case the attacker gets a valid Sigstore signature that passes the rule, so the image
shows as **verified** and enforcement lets it through. The issuer check doesn't help, because
Google and GitHub Actions are public issuers.

**Fix:** anchor the regex server-side (`^(?:…)$`) or switch to exact matching
(`--certificate-identity`) with an explicit "regex" option. In `validateRule`, warn when the
pattern lacks `^`, or (for GitHub) doesn't start with `^https://github.com/<owner>/`.

## 16.3 The rule is picked from the image's first tag, not from the stack's reference — Low/Medium

`inspectImages()` derives `name` from the RepoDigest that matches the *first* entry of
`RepoTags`, or else from any digest. `trustVerdict(id)`, which enforcement uses, selects the rule
for that name. One image ID can carry several names, for example when the same image was pulled
both as `nginx:1.27` and as `ghcr.io/myorg/nginx:1.27` (a mirror), or was re-tagged locally.
Then:
- if the first tag is the name *without* a rule, the image passes as "no rule applies", even
  for a stack that uses `ghcr.io/myorg/nginx:1.27`, which the rule `ghcr.io/myorg/*` should cover,
- the verdict for that image ID is cached and reused for every stack that uses it under any name.

**Fix:** evaluate the rule for the reference the stack actually uses (enforcement knows it) and
pick the RepoDigest for that repository. If none exists for that repository, treat it as
"not from this registry" (fail for rule-covered names).

## 16.4 Stored "verified" verdicts never expire — Low

`trustVerdict()` reuses a stored `verified` result as long as the rule pattern is the same and the
rules haven't changed. It doesn't matter how old the result is. A signing key that gets
revoked or rotated, or a project that changes its workflow identity, has no effect until the next check. While signature checks are on, `scheduleTick` checks all images once a day, so a verdict is normally at most a day old. If that check keeps failing or the host was off, `trustVerdict` still accepts the old result without an age limit.

**Fix:** treat verdicts older than N days (e.g. the scan schedule) as stale in `trustVerdict`.

## 16.5 Keyless checks depend on Sigstore being reachable, and errors are classified by message text — Low

- Keyless verification needs the Sigstore TUF root and the Rekor log. When those (or the
  registry) are unreachable, the check ends as `error`, and enforcement treats that as "not
  passed". All deploys of rule-covered images then fail until Sigstore is back. That is the safe
  default, but the UI should say *why* (outage vs. bad signature), and admins of offline
  installs should know before they enable rules.
- Whether a failure is `invalid` or `error` is decided by regex on cosign's stderr. A wording
  change in a new cosign release turns every real "invalid signature" into a generic "error",
  which looks like an outage rather than an attack.

**Fix:** document the online dependency (and the cached TUF root in `kontama-cosign-cache`).
Prefer cosign's exit codes or JSON output where possible, and add a test that runs against the
pinned cosign version.

## 16.6 cosign runs as root and, for local registries, on the host network — Low

`runCosign()` uses `--user 0:0` and, for plain-HTTP registries (`localhost`), `--network host`.
The cosign image (`ghcr.io/sigstore/cosign/cosign:v3.0.4`) is pinned by tag, not digest, and the
admin can choose any image. A tampered cosign image doesn't get the Docker socket (unlike Trivy,
15.1), but with host networking it reaches every service bound to the host's `localhost`
(databases, the Docker API if exposed over TCP, Kontama itself), and it can simply report
"verified" for everything.

**Fix:** pin the default image by digest, and use `--add-host`/a user-defined network to reach
local registries instead of the full host network.

## 16.7 Images that match no rule are allowed — Info

By design, `trustVerdict()` returns `ok: true` when no rule matches. Enabling signature checks
therefore protects only the repositories that have a rule. Everything else (Docker Hub library
images, third-party images) deploys unchecked, even if unsigned. That is reasonable, but the
settings page should make it explicit and maybe offer a catch-all rule (`*`) with "require any
valid signature from these issuers".

## 16.8 An unreadable signature bundle still counts as verified — Low/Medium

For keyless rules, cosign 3 also accepts a provenance attestation as a signature. `checkOne` therefore reads the bundle again and,
according to its comment, only a signature bundle with a certificate counts (`signatures.ts:1125-1133`). But when the bundle can't be read, or has
neither a certificate nor a key, the code only logs a warning and the image stays `verified`. An
image that has just an attestation can then pass "require signature" if the registry doesn't deliver
the bundle. cosign has still checked the identity, so this isn't a way around the rule for just anyone.

**Fix:** set the status to `error` in both cases, which enforcement treats as not verified.
