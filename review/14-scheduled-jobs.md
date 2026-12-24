# 14 — Scheduled jobs

**Files reviewed:** `backend/jobs.ts` (scheduler, backup / image cleanup / stack update runs,
image pins), `backend/agent-socket-handlers/job-socket-handler.ts`, and the parts of
`backend/stack.ts` (`update`) and `backend/volume-backups.ts` that jobs call.

Done well: job input is strictly validated (kind, HH:MM, weekday, a stack-name regex, a volume
regex, bounds for keep and days). Creating, changing and running jobs is admin-only. Jobs run one
at a time. A stack backup stops the stack and starts it again in a `finally`. The update job
skips Git-linked stacks and reports enforcement blocks separately. The cleanup job honours pins.

---

## 14.1 Backup retention deletes backups made by *other* jobs — Medium (bug)

**Status: ✅ Fixed.** Confirmed in the code. Backups now record the job that made them (`job` in the backup's JSON), and a job's retention counts only its own scheduled backups; backups from before the change (no job recorded) count for every job, as before. The backup overview ranks retention per job too. e2e: `jobs.js` (daily keep 1 and weekly keep 3 on the same volume: the daily job no longer removes the weekly backups).

```ts
const scheduled = (await listBackups(this.server, volume)).filter(item => item.reason === SCHEDULED_REASON);
for (const old of scheduled.slice(row.keep)) {
    await deleteBackup(this.server, volume, old.id);
```

Retention counts **all** backups with reason `scheduled` for the volume, not just this job's. The
classic grandfather-father-son setup breaks:
- job A: daily, keep 7
- job B: weekly, keep 12 (≈ 3 months)

After each daily run, job A keeps the 7 newest scheduled backups and deletes everything older,
**including job B's weekly backups**. The long-term backups never live longer than a week. Job B
in turn deletes job A's backups beyond 12. The same happens when a volume is in two stack jobs,
or in a stack job and a volume job.

**Fix:** store the job ID in the backup JSON (`job: row.id`) and filter retention by it. Backups
from before the change (no job ID) can be treated as belonging to every job (or to none).

## 14.2 Retention rotates out good backups even when new ones are empty or broken — Medium

**Status: ✅ Fixed.** Retention keeps an old backup (over 1 MB) while every kept backup is under 10 % of its size; the run ends as "warning" and names the volumes. Restore test before rotation not added.

Retention is purely by count and runs after *every* successful run. Nothing checks whether the new
backup is plausible. If a volume gets recreated empty (a renamed compose project, `down -v`, a new
volume name after an upgrade), the job keeps making "successful" backups of an empty volume. After
`keep` runs, **every good backup is gone**. The automatic restore test isn't part of the job
either, so a backup that can't be restored also counts toward the limit.

**Fix:** skip the deletion (and mark the run as a warning) when the new backup is much smaller
than the previous one (e.g. < 10 %), or always keep the newest backup above some size. Optionally
run `testRestore` on the new backup before dropping old ones.

## 14.3 Single-volume backup jobs copy volumes of running containers — Medium

`runBackup` stops containers only when the target is a **stack**. A job whose target is a volume
copies it while the app writes. Databases end up inconsistent (see 12.5). Users pick a volume
target when they want to back up only the data volume of a database stack, which is exactly the
case where this matters most.

**Fix:** find the stacks that use the volume (`volume.users[].project`) and stop/start them as for
stack targets. Or offer it as an option and record "taken while running" otherwise.

## 14.4 A job that hangs blocks every other job until restart — Medium (reliability)

The queue runs one job at a time and no job has a time limit. `Terminal.exec` (backup `tar`,
`docker compose stop/pull/up`) and the image checks wait as long as the child process lives. One
backup stuck on a hanging NFS volume, a `docker compose pull` stalled on a registry, or a
`docker stop` that never returns stops all backups, cleanups and updates on that host. Nothing
tells the user: the job shows as "running" and the others stay queued. The queue lives only in
memory, so only a restart clears it, and then the missed runs are skipped (14.6).

**Fix:** give each run a time limit (configurable per kind), kill the process tree when it runs
out, record `failed: timeout`, and move on.

## 14.5 Image cleanup measures age by build date, not by last use — Low/Medium

`runCleanup` removes unused images whose `createdAt` is older than *X days*. `createdAt` is when
the image was **built**, often months before it was pulled. With the default 30 days almost every
unused image qualifies on the first run, including:
- images of stacks that are temporarily `down` (no containers → `users.length === 0`). The next
  deploy has to pull again, and if the tag has moved upstream it comes back as a different version.
- **locally built images** (`build:` in compose, `myapp:latest`) of stopped stacks. These may
  exist in no registry, so they need a rebuild, which may no longer work.

This also inherits 10.2: if `docker inspect` of the containers fails, every image counts as
unused. Docker refuses in-use images, so the run "only" fills with failures.

**Fix:** use the time the image was last used or pulled (Kontama could record that), skip images
referenced by any stack in the stacks folder, and never remove images that have no `RepoDigests`
(locally built) unless asked to.

## 14.6 Missed runs are skipped silently — Low

At start, `start()` moves every `next_run_at` in the past to the next slot, without a log line or
activity entry. If the host reboots, Docker restarts, or Kontama updates itself at the scheduled
minute (nightly 03:00 is a popular time for both backups *and* auto-updaters such as Watchtower),
the run just doesn't happen. A weekly backup then has a two-week gap that only shows if someone
looks at "last run". The file header documents this, but users won't see it.

**Fix:** if a run was missed by less than, say, the job's period, run it at start (or offer that
as an option). At least record a "missed" result so the UI and activity log show it.

## 14.7 Failed jobs notify nobody — Low

There is no notification channel at all (no e-mail, webhook, ntfy …). A failing backup job is
visible only on the jobs page and in the activity log. For backups that's the failure mode that
hurts most, because people notice when they need the restore.

**Fix:** add at least a generic webhook for `job_*_failed`/`blocked` (and maybe enforcement
blocks), or show a persistent banner on the dashboard for failed jobs.

## 14.8 The update job reports "updated" for stopped stacks, and never rolls back — Low

- `runUpdate` calls `stack.update(...)`. For a stack that isn't running, `update` only pulls and
  returns early. The job still records `ok: Updated <images>`, although nothing runs the new image.
- After `up -d` nothing checks that the new containers become healthy. An update that breaks the
  app is reported as `ok`. The backup is there, but rolling back means a manual restore and
  pinning the old image.
- The update job finds images via `stackImages()`, so it inherits 10.3 (images set through
  `global.env` / override files are missed or wrong).

**Fix:** report "pulled, not running" for stopped stacks. After an update, wait for health
checks (Kontama already tracks container health) and mark the run as failed, or roll back to the
previous image IDs (`before` is already computed in `update()`).

## 14.9 Jobs run in the server's time zone, which is UTC in the container — Info

Job times are in "server time". The official image doesn't set a time zone, so the server runs
in UTC, and a "02:00" backup runs at 03:00 or 04:00 local time in Europe. Daylight saving changes
the local time twice a year. `TZ` is documented and `list()` gives the Jobs page the server's time zone. A `TZ=` line in the example `compose.yaml` would help.

## 14.10 A stack that doesn't start again after a backup is not reported — Low/Medium (bug)

A stack backup stops the stack and starts it again in a `finally`. The result of that start is ignored
(`jobs.ts:624`: no check of the exit code, and `.catch(() => 0)`). If a container fails to start, the job is
still recorded as successful, and the stack stays down until someone notices. `Stack.update` ignores the
same result when a backup fails (`stack.ts`, in the `catch` around `backupVolume`).

**Fix:** check the exit code, and end the job as failed with "the stack didn't start again".

## 14.11 Backups of a deleted job are never removed — Low

Since 14.1 a job's retention counts only its own backups (`isJobsBackup`, `jobs.ts:47`). When a job is deleted, or deleted and
created again, its old backups belong to no job. No retention touches them any more, and they stay until
someone deletes them by hand.

**Fix:** ask what should happen to the backups when a job is deleted, or list backups without a job separately in the
backup overview.
