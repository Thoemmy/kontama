# Scheduled jobs

![Scheduled jobs](../img/settings-jobs.png)

Settings → Scheduled jobs runs work on a schedule, daily or weekly at a set time (in the server's time zone). Each host runs its own jobs, one at a time. *Add job* offers three kinds:

| Job | What it does |
|---|---|
| Back up volumes | Backs up one volume, or every volume of a stack. For a stack, the stack is stopped during the backup. *Backups to keep* sets how many scheduled backups stay per volume; older scheduled ones are deleted. Backups made by hand or before an update always stay |
| Clean up unused images | Removes images that no container uses, stopped containers included, and that were created more than a set number of days ago. Pinned images stay |
| Update a stack | Only when one of its images has a new image for its tag: pull, then restart. Can back up the stack's volumes first. Stacks from Git are updated from Git instead |

Each job shows when it last ran and what it did, for example "3 volumes backed up, 1.2 GB, 2 old removed". *Run now* starts a job at once. Deleting a job keeps the backups it made.

If a new backup is much smaller than the older ones, the job keeps the older ones and says so: delete them by hand if the volume really shrank.

When [enforcement](security.md#enforcement) blocks an image, a stack update changes nothing and reports the block.

## Pinned images

The image cleanup never removes pinned images, whatever their tag. Kontama's own tools (Trivy, cosign, busybox) are always pinned. Add a repository, such as `postgres`, to keep all its images.
