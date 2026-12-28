# 10 — Images and image updates

**Files reviewed:** `backend/images.ts`, `backend/agent-socket-handlers/image-socket-handler.ts`,
`backend/image-updates.ts`, `backend/update-compare.ts`, and the parts of `backend/jobs.ts`
(image pins, cleanup job) and `backend/registries.ts` (`authorize`, `registryBase`) that they use.

Added in the check of 2026-12-28: `backend/stack-images.ts`.

The image code is careful in most places: references are checked against a strict regex before
`docker image rm`, `pullImage` runs the enforcement check after a pull, registry calls have
timeouts, and Trivy gets the registry password through environment variables rather than on the
command line. The findings below are mostly about inconsistent rules between code paths and about
work that viewers can trigger.

---

## 10.1 "Remove all unused images" ignores the image pins — Medium

**Status: ✅ Fixed.** "Remove all unused images" removes the same images as the cleanup job (removableImages: unused and not pinned) one by one instead of docker image prune -a; the dialog lists only those, and pinned images are marked in the list answer.

`pruneImages(all = true)` runs `docker image prune -f -a`. That command knows nothing about
Kontama's pins. The scheduled cleanup job (`jobs.ts → runCleanup`) does honour them, and the file
header says:

> Images are pinned by repository (any tag) so the cleanup never removes them. Kontama's own
> helper images (Trivy, cosign and the backup helper) are always pinned.

**Impact:** an editor who clicks the manual prune also removes:
- the Trivy, cosign and backup-helper images (they only run as short-lived containers, so they
  are "unused" most of the time). The next scan, signature check or backup has to pull them
  again. On an offline or air-gapped host it fails.
- every image the user pinned on purpose, for example the previous version kept for a rollback.

**Fix:** build the manual prune like the job: list the unused images, filter out pinned
repositories, and `docker image rm` the rest. Or at least warn in the UI that pins are ignored.

## 10.2 One container that disappears makes every image look unused — Medium (bug)

**Status: ✅ Fixed.** usersByImage reads what docker inspect printed even when one container is gone; if nothing can be read, the Images page says so and counts no image as unused, and the cleanup job removes nothing.

`usersByImage()` runs `docker ps -a -q`, then `docker inspect <all ids>`. If a container is
removed between those two calls (common while a stack is redeployed, or with `--rm` tool
containers such as Trivy or cosign), `docker inspect` exits non-zero. `childProcessAsync.spawn`
then rejects, and all callers fall back to an empty map:

```ts
usersByImage().catch((e) => { log.warn(...); return new Map(); })   // listImages
usersByImage().catch(() => new Map())                               // imageDetails, scans.ts
```

Same root cause as 6.1 (stack details), and Kontama's own tool containers make the race more
likely.

**Impact:**
- The Images page shows *every* image as unused, so a user may remove images on purpose.
- The cleanup job builds its candidates from `image.users.length === 0`, so it tries to remove
  every old image. `docker image rm` without `-f` refuses images that containers use, so nothing
  breaks. But the run reports many failures and the activity log fills with noise.
- `scans.ts` uses the same map, so the security overview loses its "used by" data.

**Fix:** inspect with `--format` and accept partial output: on a non-zero exit, parse `e.stdout`
(as `localDiffIds` in `update-compare.ts` already does). Or read the containers with
`docker ps -a --format json`, which needs no second call.

## 10.3 Update check ignores `global.env`, override files and include — Medium (bug)

**Status: ✅ Fixed.** `backend/stack-images.ts` reads the images from `docker compose config` with the options of the deploy, for the update check, the update job, scans, signature checks and enforcement. Kontama's own reading (now with YAML anchors) is only used when compose can't read the file.

`stackImages(composeYAML, composeENV)` substitutes variables only from the stack's own `.env`:

```ts
const env = dotenv.parse(composeENV ?? "");
const config = parseYAML(envsubstYAML(composeYAML, env)) ?? {};
```

`docker compose` itself also reads `global.env` (passed by `getComposeOptions`),
`compose.override.yaml` and `include:` files. A stack that writes
`image: ${REGISTRY}/app:${APP_TAG}` with the values in `global.env`, or that sets `image:` in an
override file, gets a wrong or empty image reference. The update check, the "updates" badge and
the update job then check the wrong image or report "not found".

**Fix:** resolve images with `docker compose config --images` (or `config --format json`) with
the same options the deploy uses. That way the update check sees exactly what compose deploys.

The same function also misses YAML merge keys: the `yaml` package doesn't resolve `<<: *anchor` unless `merge: true` is set, while compose does. A service that gets its `image` from an anchor is skipped without a message.

## 10.4 Viewers can make the host send many registry requests — Low/Medium

These handlers are open to **viewers** (`permissions.ts`):
- `findVersionTags`: up to `TAG_PAGES` tag-list pages, then up to `MAX_TAG_LOOKUPS` manifest
  requests per click, with the host's stored registry login.
- `imageList`: also starts a background check of images missing from the report.

No per-user or per-image cooldown exists. A viewer (or a script with a viewer token) can repeat
the call in a loop and use up the host's Docker Hub pull/rate-limit quota (anonymous: 100
manifests / 6 h per IP). Real pulls and updates then fail with `toomanyrequests`, for every user
of the host. It can also get the host's registry account throttled.

**Fix:** cache `findVersionTags` per image ID for some minutes, allow one search per image at a
time, and/or make it an editor action.

## 10.5 Registry `Link` and `realm` URLs are followed to any host — Low

- `remoteTags` follows the `Link: <…>; rel="next"` header with `new URL(next, base)`. An absolute
  URL sends the next request to any host, **with the `Authorization` header still set**. With a
  Basic-auth registry, that header holds the stored username and password.
- `authorize()` fetches the token from the `realm` URL in `WWW-Authenticate` and sends the stored
  login as Basic auth. The realm is not checked: it can be `http://` (cleartext) or an internal
  address (`http://169.254.169.254/…`, `http://localhost:…`).

The registry chooses these URLs, so a trusted registry is fine. But an image from any registry
counts. Any compose file (editor, Git repo, template) can name `evil.example/x`, and the update
check then fetches the URLs that registry returns. That gives a blind SSRF from the Kontama host,
and the realm can be plain HTTP.

**Fix:** keep the `Link` URL on the same origin as `base`, drop `Authorization` when the origin
changes, and require `https:` for the realm unless the registry itself is plain HTTP.

## 10.6 Image details show the image's environment variables to viewers — Low

`imageDetails` returns `env: strings(config.Env)` to everyone with the viewer role. Images built
in-house often bake in `ENV API_KEY=…`, database URLs or tokens. Container and stack env values
get masked elsewhere (`mask.ts`), but these do not.

**Fix:** run the same key-name masking (`mask.ts`) over image `Env` for non-editors.

## 10.7 Only `localhost`/`127.0.0.1` registries are reached over plain HTTP — Low (bug)

`registryBase()` uses `http://` only for `localhost` and `127.0.0.1`. Other plain-HTTP
registries on the LAN (`192.168.1.10:5000`, `registry.lan:5000`, set up in the daemon's
`insecure-registries`) get `https://`. For them, update checks, version-tag search and update
comparison always fail with a TLS error. The UI shows the image as "unknown", not as a
configuration problem.

**Fix:** read the daemon's `insecure-registries` (`docker info --format '{{json .RegistryConfig}}'`)
or add a per-registry "plain HTTP" setting.

## 10.8 Image strings from compose files go to `docker image inspect` without a check — Low

`localDigests(image)` calls `docker image inspect --format … <image>` with the raw string from
the compose file. `removeImage` checks the reference (`/^[\w.\-/:@]+$/` and no leading `-`), but
this path does not. A value starting with `-` is read as a docker CLI flag. Little can be done
with it today (`--format` is already set), but it is the same pattern as 5.5.

**Fix:** reuse the `removeImage` check, or put `--` before the reference.

Update: compose doesn't check these strings either (`image: "--privileged"` passes `docker compose config`), and since 17.3 they also reach `docker pull` in `enforceStack` and `docker image inspect` in `idOfDigest` (`enforcement.ts`). The value is always the last argument, so it can only make the command fail.

## 10.9 Update comparison keeps results per tag only — Low

`update_scan` is keyed only by `ref`. Two local images that point to the same target on
different platforms (for example `linux/amd64` and `linux/arm64` copies on a build host) keep
replacing each other's row (`fresh` checks the platform, finds a mismatch, scans again and
overwrites). Each "compare" click can then start a full remote Trivy scan. The `errors` map in
`update-compare.ts` is also never trimmed, but it only grows by image ID, so this is cosmetic.

**Fix:** key the table by `(ref, platform)`.
