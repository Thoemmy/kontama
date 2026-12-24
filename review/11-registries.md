# 11 — Registries

**Files reviewed:** `backend/registries.ts`, `backend/agent-socket-handlers/registry-socket-handler.ts`,
the registry entries in `backend/permissions.ts` and `backend/audit.ts`, and the callers of
`authorize()` / `registryCredentials()` (`image-updates.ts`, `update-compare.ts`, `signatures.ts`).

Done well: login, logout and test are admin-only. The password goes to `docker login` on stdin
(`--password-stdin`), not on the command line. Server names and usernames are checked with a
strict regex, so no option injection. The audit entry stores only the username. `registryList`
shows no secrets, only usernames and where the config lives.

---

## 11.1 The stored login is sent to whatever token realm the registry names — Medium

```ts
const tokenUrl = new URL(challenge.params.realm);
...
const tokenRes = await fetchFn(tokenUrl, {
    headers: creds ? { Authorization: basicAuth(creds) } : {},
```

`authorize()` sends the stored username and password (Basic auth) to the `realm` from the
registry's `WWW-Authenticate` header, with no checks at all:
- **Scheme:** a `realm="http://…"` sends the password in cleartext, even when the registry
  itself was reached over HTTPS.
- **Host:** the realm can be any host, including internal ones (`http://localhost:…`,
  `http://169.254.169.254/…`). This is blind SSRF with credentials attached.
- **Redirects:** `fetch` follows redirects by default. Whether `Authorization` survives a
  cross-origin redirect depends on the bundled undici version.

Docker Hub (`auth.docker.io`) and GHCR need a realm on another host, so a strict same-host rule
would break them. But nothing justifies plain HTTP or a private IP for a public registry.

Which registry is asked depends on the image references in compose files. Editors and linked Git
repositories control those (see 8.4, 10.5). The login reused is the one for that exact registry
host, so other registries' passwords cannot be stolen this way. The risk is a compromised or
MITM'd registry, or one reached over plain HTTP, harvesting its own password in cleartext or
bouncing it to an internal service.

**Fix:** require `https:` for the realm unless the registry itself is plain HTTP
(`registryBase` → `http://`). Refuse realms on loopback/link-local/private addresses for
public registries. Set `redirect: "manual"` (or `"error"`) on the token request.

## 11.2 Registry passwords sit in `data/docker/config.json` as plain base64 — Medium (design)

In the container, `initDockerConfig()` moves Docker's config into `<data>/docker/config.json`
(folder mode `0700`). `docker login` writes `auths.<host>.auth = base64(user:password)` there.
No credential helper is available in the image, so this is the normal case.

- Anyone who can read the data folder gets every registry password: the host's file system,
  a volume backup of the data volume, a copy of the data folder sent for support, or a Kontama
  stack that mounts it.
- The same folder holds `kontama.db`, which has its own secrets (2.x, 3.9, 4.1, 8.5). The data
  folder as a whole is a high-value target, and the docs should say so.
- `DOCKER_CONFIG` is set for the whole Kontama process. Every `docker compose` run, and
  *every stack's build* (`build:` with `docker compose build`), can therefore use these logins.
  This is intended for pulls. But an editor can write a stack whose build pushes to or reads
  from the private registry with the host's account (part of 5.2).

**Fix:** document it. Suggest scoped, read-only tokens (pull only) instead of account
passwords in the UI. Consider a credential helper such as `pass` or `secretservice` where one
is available.

Update: the data folder's contents are now documented in the security model; the rest is unchanged.

## 11.3 `identitytoken` logins are shown but never used — Low (bug)

`listRegistries()` lists an `auths` entry as logged in when it has `identitytoken` (OAuth/refresh
token logins, for example Azure ACR or `docker login` with some SSO providers).
`registryCredentials()` only reads `auth` or `username`+`password`, so for these entries it
returns `undefined`. The update check, version search, update comparison and signature checks
then access the registry anonymously and report "the registry wants a login". Meanwhile Settings →
Registries shows the registry as logged in, and `registriesNeedingLogin` hides it because a
login exists. The user sees no way to fix it.

**Fix:** either support identity tokens (exchange them at the realm with
`grant_type=refresh_token`) or show such logins as "not usable by Kontama's checks".

## 11.4 The credential helper runs once per image on every check — Low

`checkImage()` calls `registryCredentials(ref.registry)` for **each image**. Each call reads and
parses `config.json` again and, for helper-based logins, starts a `docker-credential-<helper> get`
process. On a host with many images this means dozens of extra processes every check. Some
helpers (desktop keychains, `pass` with a GPG agent) may open a prompt or block until the 60 s
timeout of `run()`.

**Fix:** cache credentials per registry for the duration of one check run (the code already keeps
a `tagLists` map per run, so the same pattern fits).

## 11.5 Several matching `credHelpers` entries: the last one wins — Low

In `registryCredentials()` the loop over `credHelpers` does not `break`, so with keys that
normalize to the same host (`ghcr.io` and `https://ghcr.io`) the last entry wins. In
`listRegistries()` the first wins (`config.credHelpers?.[server] ?? config.credHelpers?.[key]`).
The list and the checks can therefore disagree on which helper/user is used. This is rare and
only happens with hand-edited configs.

**Fix:** pick the same entry in both places, preferably an exact key match first.

## 11.6 Plain-HTTP registries other than localhost don't work — Low (bug)

See 10.7: `registryBase()` uses HTTP only for `localhost`/`127.0.0.1`. `registryTest` for a
LAN registry (`registry.lan:5000`, configured as an insecure registry in the daemon) always
fails with a TLS error. `docker login` (which goes through the daemon config) succeeds, so the
UI shows "login ok" from `docker login` and then "test failed".

## 11.7 Viewers see which registry accounts the host uses — Info

`registryList` is a viewer event and returns each registry's username plus the absolute path of
the Docker config folder. No secrets leak. But usernames of registry accounts (often personal
GitHub accounts for GHCR) and the internal data path are visible to every viewer. Fine for most
setups. Mention it in the role description.
