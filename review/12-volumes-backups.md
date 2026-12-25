# 12 — Volumes and backups

**Files reviewed:** `backend/volumes.ts`, `backend/volume-files.ts`, `backend/volume-backups.ts`,
`backend/backup-transfer.ts`, `backend/backup-overview.ts`,
`backend/agent-socket-handlers/volume-socket-handler.ts`, and the backup parts of
`backend/stack.ts` (`deployUnattended`, `update`) and `backend/jobs.ts` (`runBackup`).

Done well: volume names and backup IDs are checked with strict regexes. File paths are
normalized and cannot go above the volume. Every file operation runs in a throwaway `busybox`
container with `--network none` that mounts *only* that volume, and paths are passed as `$1`,
never pasted into the script. So a symlink inside a volume (`/v/x -> /etc/shadow`) points into
the helper container, not the host. A restore makes a safety backup first and refuses while a
running container uses the volume. Stack backups (before deploy/update, scheduled per stack)
stop the stack first. Uploaded backups are checked to be a `.tar.gz`, and partial uploads to the
data folder are deleted.

---

## 12.1 An interrupted or slow file upload replaces the file with a truncated copy — High (bug, data loss)

**Status: ✅ Fixed.** The upload route now requires `Content-Length` and passes it to the helper, which compares it with the bytes received and only then moves the file into place; otherwise the part file is removed and the answer is "The upload broke off; nothing was changed". A request that is aborted or fails stops the helper at once (before, it waited for the 60 s timeout). The timeout of an upload starts again whenever bytes arrive, so slow uploads of large files are no longer cut off. Tested in the e2e suite `review`.

`uploadIntoVolume()` streams the HTTP body into the helper's stdin:

```sh
cat > "/v/$1.kontama-upload" || { rm -f "/v/$1.kontama-upload"; exit 1; }
mv "/v/$1.kontama-upload" "/v/$1"
```

`cat` only fails on a write error. When the input simply *ends early*, it exits 0, and the
partial file is moved over the target. Two common cases end the input early:

1. **Slow uploads.** `runInVolume()` kills the `docker run` client after `TIMEOUT` = **60 s**
   (`uploadIntoVolume` passes no `timeoutMs`). The container runs with `-i` (StdinOnce), so when
   the attached client dies, the daemon closes the container's stdin. `cat` sees EOF, exits 0,
   and `mv` runs. Any upload that takes longer than a minute (a 200 MB file on a 20 Mbit/s
   uplink) becomes a truncated file.
2. **Aborted uploads** (tab closed, network drop, the main host relaying to an agent fails).
   `options.input.pipe(child.stdin)`: `Readable.pipe` does not end or destroy the destination
   when the source errors. stdin stays open until the 60 s kill, and then case 1 applies.

With **overwrite** on, the good file is replaced by a truncated one (an SQLite database, a
config file, a media file). Without overwrite, a truncated file appears that looks complete.
The HTTP answer may even be `{ ok: true }` (case 1 ends with exit 0).

**Fix:** pass the expected size (`Content-Length`) as `$2` and check it before the `mv`:
`[ "$(stat -c %s "/v/$1.kontama-upload")" = "$2" ] || { rm -f …; exit 1; }`. Destroy the
child on `req` `error`/`aborted`. Give uploads a much longer timeout (or one that resets while
bytes arrive).

## 12.2 Downloads are cut off after 60 seconds and the connection hangs — Medium (bug)

**Status: ✅ Fixed.** File and folder downloads use an idle timeout (one minute without bytes), the helper stops when the browser goes away, and a download that fails halfway breaks the connection so the browser shows it as failed.

`streamVolumePath()` (file download, or a folder as `.tar.gz`) also uses the default 60 s
timeout. Piping to `res` applies backpressure, so a slow client slows `tar`/`cat` down and large
downloads hit the limit. Then:
- The helper is killed and `check()` throws.
- The headers were already sent, so `fail()` does nothing, and nothing calls `res.end()` or
  `res.destroy()`. The browser keeps waiting with a half-written file. There's no
  `Content-Length`, so it can't tell the download is incomplete. The result is a broken
  `.tar.gz` or a short file.

Backup downloads (`/api/volume-backups/download`) stream a plain file with `pipeline` and
`Content-Length`, so they are not affected.

**Fix:** no fixed timeout for streams (or an idle timeout). Call `res.destroy()` in the catch
block when headers were sent, so the client sees a failed download.

## 12.3 "Remove unused volumes" deletes named data volumes of stacks that are down — Medium

**Status: ✅ Fixed.** Confirmed in the code. “Remove unused” now only takes anonymous volumes and leftovers of compose projects whose folder is gone from the stacks folder (`prunable` in `backend/volumes.ts`). Named volumes of stacks that are down stay, and the dialog says how many are kept; they can still be removed one by one or by choosing them. e2e: `voldetail.js`.

`removeVolumes(server, "unused")` removes every volume with `status === "unused"`, meaning no
container, running or stopped, mounts it. That includes the **named data volumes of every stack
that is currently `down`** (the containers are gone after `docker compose down`, but the data
volume is meant to survive). It also includes volumes of a stack caught mid-redeploy.

Docker's own `docker volume prune` stopped deleting named volumes by default in Docker 23 for
exactly this reason (it needs `--all` now).

**Fix:** by default limit "unused" to anonymous volumes (`anonymous === true`, the
64-hex-character names) and volumes whose compose project no longer exists in the stacks folder.
Offer named volumes separately with a clear warning. At the very least, show the list (with
project labels) and the backup status before removing.

## 12.4 Viewers see network-share passwords in volume options — Medium

`listVolumes()` returns `options` (the driver options from `docker volume inspect`) for every
volume, and `volumeList`, `volumeDetail` and `stackVolumes` are viewer events. For CIFS/SMB
volumes these options are, for example:

```json
{ "type": "cifs", "device": "//nas/share", "o": "addr=nas,username=backup,password=S3cret,vers=3.0" }
```

So any viewer can read the NAS credentials. The same goes for NFS options with tokens, and for
some third-party volume drivers (S3/rclone keys).

**Fix:** mask the `password=`, `pass=`, `secret`, `key` parts of `o` (or all options) for
non-editors, using `mask.ts`.

## 12.5 Manual and per-volume scheduled backups copy volumes of running containers — Medium

Stack backups stop the stack first. But:
- **"Back up now"** on the volume page (`backupVolume` handler) runs `tar` while containers write
  to the volume.
- **Scheduled jobs whose target is a single volume** (`target_type !== "stack"`) do the same
  (`runBackup` only stops when the target is a stack).

For databases (Postgres/MySQL data folders, SQLite with WAL), this gives an inconsistent copy
that may not start or may be silently corrupt. The restore test (`testRestore`) only compares
file counts and sizes, so it marks such a backup as **ok**, which gives false confidence.

**Fix:** if a running container uses the volume, offer to stop its stack for the backup (as the
stack path does), or at least warn and record "taken while running" on the backup so the
overview can show it.

## 12.6 Overwriting a file by upload makes it owned by root — Low/Medium (bug)

Upload with overwrite: the new content is written to a temporary file (created by root in the
helper container) and `mv`'d over the target. `TAKE_OWNER` only runs for *new* files
(`new = 1`). An overwritten file therefore loses its owner and mode and becomes `root:root 0644`.
Apps running as non-root (most linuxserver.io images with `PUID=1000`, Nextcloud `www-data`,
Postgres `999`) can no longer write it. Uploading a replacement database or config breaks the
app. Note that "Save" in the editor (`cat > file`) keeps the owner, so the two paths behave
differently.

**Fix:** before the `mv`, copy owner and mode from the old file
(`chown --reference`/`chmod --reference` aren't in busybox; use `stat -c '%u:%g'` and `%a`), or
write in place with `cat >` after the size check from 12.1.

## 12.7 Saving a file in the editor is not atomic — Low

`writeVolumeFile()` on an existing file runs `cat > "/v/$1"`: the file is truncated first, then
written. If the helper is killed (60 s timeout, daemon restart) or the disk fills up, the file is
left empty or half-written. An app that reads it at that moment also sees a partial file.

**Fix:** write to a temp file in the same folder, check the size, then `mv` (keeping
owner/mode, see 12.6).

## 12.8 UTF-8 text files over ~64 KB may show as "binary" — Low (bug)

`runInVolume()` decodes stdout per chunk (`chunk.toString("utf-8")`). A multi-byte character
split across two pipe chunks turns into two `�`. `readVolumeFile()` treats any `�` as binary, so
larger config files with umlauts, emoji or CJK text randomly can't be edited.

**Fix:** collect `Buffer`s and decode once (or use `StringDecoder`), then detect binary on the
raw bytes (NUL bytes / invalid UTF-8).

## 12.9 Backup and restore of the same volume are not locked against each other — Low

Each path takes its own terminal-name lock: the volume page uses `volume-<endpoint>-<volume>`,
the stack paths use the compose terminal name, and jobs use the compose name or `job-<id>`.
A scheduled backup can therefore run while a manual restore wipes and unpacks the same volume
(and vice versa), and the backup then holds a half-restored state. The "no running container"
check before a restore is also a check-then-act race (a job or a `restart: always` container can
start in between).

**Fix:** keep a per-volume mutex in `volume-backups.ts` used by backup, restore and restore test.

## 12.10 No size limits for uploads; leftovers stay hidden — Low

- `PUT /api/volume-backups/upload` and `/api/volume-files/upload` accept bodies of any size. An
  editor (or a stolen ticket within 5 minutes) can fill the disk of the data folder or the volume.
- If Kontama stops during a restore test, its `kontama-restore-test-*` volume stays.
  `listVolumes()` filters that prefix out, so the volume is invisible in the UI and keeps its disk
  space forever. A failed upload into a volume can likewise leave `*.kontama-upload` files.

**Fix:** enforce a configurable maximum (check `Content-Length` and count bytes). Clean up
leftover restore-test volumes at start.

## 12.11 Download tickets can be used repeatedly and sit in URLs — Low

**Status: ✅ Fixed.** Every download ticket works once (backups and volume files), so a link from history or a proxy log is useless; the routes are rate-limited (#69).

Download tickets (`download`, `fileDownload`) are not used up, and they work for 5 minutes for
anyone who has the URL, without a session. They end up in browser history, reverse-proxy access
logs and, with agents, the main host's logs. The relay routes are also reachable without login
and make the main host fetch from any configured agent (harmless without a valid ticket, but it
is an unauthenticated outbound request).

**Fix:** make download tickets single-use too (or bind them to the socket's user and IP), and
keep them out of access logs (send them in a header or POST body).

## 12.12 Backups are plain archives in the data folder — Info

Volume backups often hold databases and app secrets. They are stored unencrypted under
`data/backups/volumes/` next to `kontama.db`. Downloading them needs the editor role (good). But
the data folder is now the most sensitive folder on the host (see also 11.2), and there is no
size cap or retention for manual / before-update backups, so they quietly fill the disk. Mention
it in the docs and show backup disk usage prominently (the overview already computes
`backupBytes`).

## 12.13 "Remove unused volumes" can delete data of projects outside the stacks folder — Medium (data loss)

**Status: ✅ Fixed.** A named volume counts as a leftover only when its stack was deleted in Kontama after the volume was made, `docker compose ls -a` doesn't know the project, and no compose file in the stacks folder names the project or the volume (read with `docker compose config`). When one can't be read, no named volume is offered. The page sends the names its dialog listed.

Since 12.3, a named volume counts as a leftover when its compose project has no folder of the same name in the stacks folder
(`prunable`, `volumes.ts:223`). That doesn't hold for:

- compose projects that live elsewhere on the host and are not managed by Kontama,
- stacks whose project name differs from the folder (`name:` in the compose file, `COMPOSE_PROJECT_NAME`),
- volumes of a removed project that another stack uses as `external`.

While such a project is down (`docker compose down`), "Remove unused" deletes its data. The dialog lists the volumes
and asks for a word to confirm, but the page then sends only `"unused"` and the server works out the list again
(`volumes.ts:335`), so it can remove volumes that were not shown.

**Fix:** send the names that the dialog showed. Treat volumes as leftovers only when the project is unknown to
`docker compose ls -a` *and* no compose file in the stacks folder names them, and mark volumes of projects that Kontama never
managed as "unknown project" instead of selecting them.
