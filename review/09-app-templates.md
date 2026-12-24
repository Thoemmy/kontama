# 9. App templates

Files reviewed: `backend/templates.ts`, `backend/socket-handlers/template-socket-handler.ts`,
`frontend/src/components/templates/TemplateDialog.vue` (build flow).

## Summary

Templates are fetched by the main server from a third-party catalog and
turned into a compose file that the user sees in the editor before
deploying — good. The risks are server-side requests to URLs chosen by the
catalog (triggerable by viewers), a `.env` quoting bug that corrupts
values containing `$`, and the general supply-chain trust in catalogs.

## Findings

### 9.1 Catalog-controlled URLs are fetched by the server and returned (SSRF) — Medium

For Arcane-format catalogs, `compose_url` and `env_url` can be *any*
`http(s)://` URL (`arcaneTemplate`, `templates.ts:453`). `templateDetail`
and `templateBuild` — both **viewer** events — fetch them from the Kontama
server (`cachedText` → `fetchText`) and return the body to the browser
(as the compose file, or as field defaults parsed from the "env" file).
A malicious or compromised catalog can therefore make Kontama read
internal HTTP services that the browser can't reach, e.g. cloud metadata
(`http://169.254.169.254/…`), router admin pages, or other containers on
the Docker network, and show the result to any viewer. Plain text parses
as a YAML scalar, so the "must be valid YAML" check doesn't stop it.

Portainer-format templates are limited to GitHub (`githubRawURL`), which
is good; the Arcane path has no such limit, and `fetch` also follows
redirects.

**Fix:** require `https://`, refuse private/link-local/loopback addresses
(resolve and check the IP), set `redirect: "manual"`, or limit
`compose_url`/`env_url` to the catalog's own host.

### 9.2 `.env` values containing `$` are silently changed — Medium (bug)

**Status: ✅ Fixed.** envLine writes $ as $$ inside double quotes; checked against compose-go v2.18 dotenv: "Pa$$sw\"0\\rd" reads back as Pa$sw"0\rd.

`envLine` (`templates.ts:814`) wraps values with special characters in
*double* quotes and escapes `\` and `"`, but not `$`. Docker Compose
interpolates `$VAR` and `${VAR}` inside double-quoted (and unquoted)
`.env` values. A generated password like `Pa$sw0rd` becomes `Pa` + the
value of `$sw0rd` (usually empty) — the app is deployed with a different
password than the one the user typed, with no warning.

**Fix:** use single quotes (literal in Compose `.env` files) and escape
single quotes, or escape `$` as `$$`.

### 9.3 Third-party catalogs are a supply-chain risk — Medium (design risk)

The default catalog is a community GitHub repository, and container
templates are turned into compose files with whatever they ask for:
`privileged: true`, `network_mode: host`, host bind mounts (any path that
is not a Portainer path is copied as-is, e.g. `/var/run/docker.sock` or
`/`), arbitrary images and commands (`containerCompose`,
`templates.ts:749`). Users see the compose file before deploying, but a
long file with one dangerous line is easy to miss.

**Fix:** highlight risky options in the template dialog (privileged, host
network, Docker socket, host paths outside the stack folder), and/or pin
the default catalog to a reviewed commit instead of `main`.

Update: once a template is opened in the editor, the compose hints flag privileged containers, the Docker socket and host networking. The template dialog itself shows no warning, and the default catalog still follows `main`.

### 9.4 Size limit checked only after the whole body is read — Low

`fetchText` (`templates.ts:265`) checks `content-length` (if present) and
then reads the entire body with `res.text()` before comparing its length.
A server that streams a large chunked response without `content-length`
can make Kontama buffer it all in memory. Read the stream with a running
byte count and abort beyond the limit.

### 9.5 Viewers can force catalog refetches — Low

`templateList` with `fresh = true` is a viewer event and bypasses the
6-hour cache each time (`listTemplates(server, true)`). Concurrent calls
are de-duplicated by `loading`, but a viewer can keep the server
re-downloading a 20 MB catalog in a loop. Limit `fresh` to editors/admins
or rate-limit it.

### 9.6 Templates are addressed by their position in the catalog — Low

`rawTemplate` uses the array index as ID (`templates.ts:595`). If the
catalog is refreshed between opening a template and building it (6 h TTL,
or another user pressing refresh), the same index can be a different
template, and the user gets a compose file for an app they didn't choose.
Use a stable key (name + title, or a hash of the template).

### 9.7 Template logos load from any HTTPS host — Low (privacy)

**Status: ✅ Fixed.** Kept on purpose: the CSP (#68) allows img-src https: so catalog logos keep working; only admins choose the catalogs. Proxying logos can follow if needed.

`summary` accepts any `https://` logo URL from the catalog
(`templates.ts:203`). Each user's browser then requests images from hosts
chosen by the catalog author, revealing users' IP addresses and when they
open the templates page. Consider proxying/caching logos on the server or
limiting them to known hosts.

### 9.8 Two volumes of a template can end up as one — Low (bug)

`containerCompose` (`templates.ts:778`) names a volume after the last part of its container path. A template with
`/app/data` and `/db/data` gets the volume `data` twice, so both paths show the same files.

**Fix:** when a name is already taken, use more of the path or add a number.
