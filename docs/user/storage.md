# Storage and networks

## Volumes

![The volumes page](../img/volumes.png)

*Volumes* lists the volumes of every host with size, the stacks and containers that use them, mountpoint, creation date and backups. Sizes are measured every minute.

- *Create volume* makes a named volume; pick it later in the editor's storage settings.
- Tick volumes to remove them, or use *Remove unused*. *Remove unused* takes anonymous volumes and the volumes left from stacks you deleted in Kontama. Other named volumes are kept, because their stack or compose project may only be down; remove them one by one if you no longer need their data.
- Removing a volume deletes all its data and can't be undone; Kontama says how much will be lost and asks you to type the name. Its backups stay and can be restored into a new volume of the same name.
- *Host folders* lists the folders of the host that containers mount (bind mounts).

### A volume's page

![A volume's page](../img/volume.png)

- **Overview:** details, labels and the containers it is mounted in.
- **Files:** browse the files in the volume, open and edit text files up to 1 MB, upload files and download files or whole folders. If running containers use the volume, changes take effect right away; editing a file an app has open can break it.
- **Backups:** the backups of this volume, see below.
- **History:** backups, restores and changes to its files, with who did them.

Kontama reads and writes volume files through a short-lived helper container (`busybox`).

## Backups

*Back up now* on a volume's page saves its files as a `.tar.gz` in Kontama's data folder, under `data/backups/volumes/`. Each host keeps its own backups.

- **Restore** replaces the volume's files with a backup. Stop the containers that use the volume first. Kontama backs up the current files before it restores, so a restore can be undone.
- **Download** saves a backup to your computer; **Upload** adds a backup from a file, for example to move a volume to another host.
- **Delete** removes a backup file for good.

Backups are also made by [scheduled jobs](jobs.md), before a stack [update](images.md#back-up-before-an-update) if you ask for it, and before a Git auto-deploy if that is turned on.

### Backup overview

![The backup overview](../img/backups.png)

*Backups* in the sidebar lists every volume backup on every host: its age, size, how long a job keeps it, and whether it was tested.

- The tabs show backups that were never tested, whose test failed, whose volume is gone, and volumes without any backup.
- A bar per host shows the space backups use and the free space left.
- **Test restore** unpacks a backup into a throwaway volume and compares the files with the backup. It needs as much free space as the volume.

## Networks

![The networks page](../img/networks.png)

*Networks* lists the Docker networks of every host with their driver, subnet and the containers and stacks that use them.

- **Create network** makes a bridge network, optionally with a subnet and gateway, and optionally *internal*: containers in it can reach each other but not the internet. To use it in a stack, add it under `networks` with `external: true`.
- **Remove** works for networks no container uses.
- **Remove unused** removes all networks no container uses. A stack's own network is created again the next time the stack starts. Networks made by hand or by other tools, and networks a stack uses as `external`, stay; remove those one by one.

In the editor, the *Networks* part of a stack and of each service adds existing networks or new ones.
