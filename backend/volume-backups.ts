/**
 * Backups of Docker volumes: a gzipped tar of the volume's files in
 * Kontama's data folder (data/backups/volumes/<volume>/), with a small JSON
 * file beside it that says when and why it was made.
 *
 * The tar is made by a short-lived helper container that mounts the
 * volume, and streamed through Kontama's own shell into the file. So it
 * works the same whether Kontama runs on the host or in a container, and
 * needs no host path that Docker and Kontama must agree on.
 */
import { TOOL_LABEL } from "./tool-container";
import fs from "fs";
import fsAsync from "fs/promises";
import path from "path";
import zlib from "zlib";
import { KontamaServer } from "./kontama-server";
import { KontamaSocket, ValidationError } from "./util-server";
import { Terminal } from "./terminal";
import { log } from "./log";

/** Small image with tar and gzip; pulled on first use */
export const HELPER_IMAGE = "busybox:stable";

export interface VolumeBackup {
    /** File name without extension, e.g. 2026-12-05T10-00-00-000Z */
    id: string;
    volume: string;
    /** ISO time */
    createdAt: string;
    sizeBytes: number;
    /** manual, before-update, before-deploy, before-restore, uploaded */
    reason: string;
    /** Stack the backup was made for, if any */
    stack?: string;
    /** Scheduled job that made it; none on backups from before jobs recorded it */
    job?: number;
    /** Uploaded: the file's name on the uploader's computer */
    fileName?: string;
    /** The last restore test (backup-overview.ts) */
    test?: BackupTest;
}

/** A restore test: the backup unpacked into a throwaway volume and compared */
export interface BackupTest {
    /** ISO time */
    at: string;
    ok: boolean;
    /** Files found in the throwaway volume */
    files: number;
    bytes: number;
    /** Files and bytes the archive lists */
    expectedFiles: number;
    expectedBytes: number;
    /** False when the archive has hard links, whose bytes tar doesn't list */
    sizeChecked: boolean;
    /** Why it failed */
    error?: string;
}

const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const BACKUP_ID = /^[0-9TZ-]+$/;

/**
 * Throw unless the name is a valid Docker volume name
 * @param name Volume name
 */
export function checkVolumeName(name : unknown) : asserts name is string {
    if (typeof name !== "string" || !VOLUME_NAME.test(name) || name.length > 255) {
        throw new ValidationError("Invalid volume name");
    }
}

/**
 * A string as one shell word
 * @param text Text
 * @returns Quoted text
 */
function shellQuote(text : string) : string {
    return "'" + text.replace(/'/g, "'\\''") + "'";
}

/**
 * Folder of all backups
 * @param server Server
 * @returns Absolute path
 */
function backupRoot(server : KontamaServer) : string {
    return path.resolve(server.config.dataDir, "backups", "volumes");
}

/**
 * Folder of one volume's backups
 * @param server Server
 * @param volume Volume name
 * @returns Absolute path
 */
function volumeDir(server : KontamaServer, volume : string) : string {
    checkVolumeName(volume);
    return path.join(backupRoot(server), volume);
}

/**
 * Back up one volume. Output (and errors) go to the terminal, so a
 * stack's Update shows them in its deploy output.
 * @param server Server
 * @param socket Socket whose terminal shows the output, if any
 * @param terminalName Terminal to run in
 * @param volume Volume name
 * @param reason Why
 * @param stack Stack it is made for
 * @param job Scheduled job that made it (its retention counts only its own backups)
 * @returns The backup
 */
export async function backupVolume(server : KontamaServer, socket : KontamaSocket | undefined, terminalName : string, volume : string, reason : string, stack? : string, job? : number) : Promise<VolumeBackup> {
    const dir = volumeDir(server, volume);
    await fsAsync.mkdir(dir, { recursive: true });
    const createdAt = new Date().toISOString();
    const id = createdAt.replace(/[:.]/g, "-");
    const file = path.join(dir, `${id}.tar.gz`);
    const partial = file + ".part";

    const script = [
        `echo ${shellQuote(`Backing up volume ${volume}…`)}`,
        `docker run --rm --label ${TOOL_LABEL} -v ${shellQuote(volume + ":/source:ro")} ${HELPER_IMAGE} tar -czf - -C /source . > ${shellQuote(partial)}`,
    ].join(" && ");
    const exitCode = await Terminal.exec(server, socket, terminalName, "sh", [ "-c", script ], dir);
    if (exitCode !== 0) {
        await fsAsync.rm(partial, { force: true });
        throw new ValidationError(`Backup of volume ${volume} failed, see the output for details`);
    }
    await fsAsync.rename(partial, file);
    const sizeBytes = (await fsAsync.stat(file)).size;
    const backup : VolumeBackup = {
        id,
        volume,
        createdAt,
        sizeBytes,
        reason,
        ...(stack ? { stack } : {}),
        ...(job !== undefined ? { job } : {}),
    };
    await fsAsync.writeFile(path.join(dir, `${id}.json`), JSON.stringify(backup, null, 2));
    log.info("volumeBackup", `Backed up volume ${volume} (${sizeBytes} bytes, ${reason})`);
    return backup;
}

/**
 * Put a backup's files back into its volume, replacing what is there
 * @param server Server
 * @param socket Socket whose terminal shows the output, if any
 * @param terminalName Terminal to run in
 * @param volume Volume name
 * @param id Backup
 */
export async function restoreVolume(server : KontamaServer, socket : KontamaSocket | undefined, terminalName : string, volume : string, id : string) : Promise<void> {
    const file = backupFile(server, volume, id);
    if (!fs.existsSync(file)) {
        throw new ValidationError("Backup not found");
    }
    const script = [
        `echo ${shellQuote(`Restoring volume ${volume}…`)}`,
        `docker run --rm --label ${TOOL_LABEL} -i -v ${shellQuote(volume + ":/target")} ${HELPER_IMAGE} sh -c 'find /target -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf - -C /target' < ${shellQuote(file)}`,
    ].join(" && ");
    const exitCode = await Terminal.exec(server, socket, terminalName, "sh", [ "-c", script ], path.dirname(file));
    if (exitCode !== 0) {
        throw new ValidationError(`Restore of volume ${volume} failed, see the output for details`);
    }
    log.info("volumeBackup", `Restored volume ${volume} from ${id}`);
}

/**
 * Path of a backup's tar file
 * @param server Server
 * @param volume Volume name
 * @param id Backup
 * @returns Absolute path
 */
function backupFile(server : KontamaServer, volume : string, id : string) : string {
    if (typeof id !== "string" || !BACKUP_ID.test(id)) {
        throw new ValidationError("Invalid backup");
    }
    return path.join(volumeDir(server, volume), `${id}.tar.gz`);
}

/**
 * Backups of one volume, or of all
 * @param server Server
 * @param volume Volume name; all volumes without
 * @returns Backups, newest first
 */
export async function listBackups(server : KontamaServer, volume? : string) : Promise<VolumeBackup[]> {
    const root = backupRoot(server);
    let volumes : string[];
    if (volume) {
        checkVolumeName(volume);
        volumes = [ volume ];
    } else {
        volumes = fs.existsSync(root) ? (await fsAsync.readdir(root)).filter(name => VOLUME_NAME.test(name)) : [];
    }
    const backups : VolumeBackup[] = [];
    for (const name of volumes) {
        const dir = path.join(root, name);
        if (!fs.existsSync(dir)) {
            continue;
        }
        for (const entry of await fsAsync.readdir(dir)) {
            if (!entry.endsWith(".json")) {
                continue;
            }
            try {
                const backup = JSON.parse(await fsAsync.readFile(path.join(dir, entry), "utf-8")) as VolumeBackup;
                if (fs.existsSync(path.join(dir, `${backup.id}.tar.gz`))) {
                    backups.push({
                        ...backup,
                        volume: name,
                    });
                }
            } catch (e) {
                // Not ours
            }
        }
    }
    return backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * A backup's tar file, for a download
 * @param server Server
 * @param volume Volume name
 * @param id Backup
 * @returns Absolute path
 */
export function backupFileFor(server : KontamaServer, volume : string, id : string) : string {
    const file = backupFile(server, volume, id);
    if (!fs.existsSync(file)) {
        throw new ValidationError("Backup not found");
    }
    return file;
}

/**
 * Where an upload is written while it arrives
 * @param server Server
 * @param volume Volume name
 * @returns Absolute path of a new partial file, in the volume's backup folder
 */
export async function uploadTarget(server : KontamaServer, volume : string) : Promise<string> {
    const dir = volumeDir(server, volume);
    await fsAsync.mkdir(dir, { recursive: true });
    return path.join(dir, `upload-${process.pid}-${Date.now()}.part`);
}

/**
 * Whether a file is a gzipped tar: its first block unpacks to a tar header
 * @param file File
 * @returns True for a .tar.gz
 */
function isTarGz(file : string) : Promise<boolean> {
    return new Promise((resolve) => {
        const chunks : Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = (ok : boolean) => {
            if (!done) {
                done = true;
                input.destroy();
                gunzip.destroy();
                resolve(ok);
            }
        };
        const input = fs.createReadStream(file);
        const gunzip = zlib.createGunzip();
        gunzip.on("data", (chunk : Buffer) => {
            chunks.push(chunk);
            size += chunk.length;
            if (size >= 512) {
                // "ustar" at offset 257 of the first header
                finish(Buffer.concat(chunks).subarray(257, 262).toString("latin1") === "ustar");
            }
        });
        gunzip.on("error", () => finish(false));
        gunzip.on("end", () => finish(false));
        input.on("error", () => finish(false));
        input.pipe(gunzip);
    });
}

/**
 * Keep an uploaded file as a backup of a volume, after checking it is a .tar.gz
 * @param server Server
 * @param volume Volume name
 * @param partial The uploaded file (from uploadTarget); moved or deleted
 * @param fileName Its name on the uploader's computer
 * @returns The backup
 */
export async function keepUploadedBackup(server : KontamaServer, volume : string, partial : string, fileName : string) : Promise<VolumeBackup> {
    if (!await isTarGz(partial)) {
        await fsAsync.rm(partial, { force: true });
        throw new ValidationError("This is not a volume backup (a .tar.gz file)");
    }
    const dir = volumeDir(server, volume);
    const createdAt = new Date().toISOString();
    const id = createdAt.replace(/[:.]/g, "-");
    const file = path.join(dir, `${id}.tar.gz`);
    await fsAsync.rename(partial, file);
    const backup : VolumeBackup = {
        id,
        volume,
        createdAt,
        sizeBytes: (await fsAsync.stat(file)).size,
        reason: "uploaded",
        fileName: fileName.slice(0, 255),
    };
    await fsAsync.writeFile(path.join(dir, `${id}.json`), JSON.stringify(backup, null, 2));
    log.info("volumeBackup", `Uploaded a backup of volume ${volume} (${backup.sizeBytes} bytes)`);
    return backup;
}

/**
 * Write a backup's JSON file again, e.g. with a new test result
 * @param server Server
 * @param backup Backup
 */
export async function saveBackupInfo(server : KontamaServer, backup : VolumeBackup) : Promise<void> {
    const file = backupFile(server, backup.volume, backup.id);
    await fsAsync.writeFile(file.replace(/\.tar\.gz$/, ".json"), JSON.stringify(backup, null, 2));
}

/**
 * Delete a backup
 * @param server Server
 * @param volume Volume name
 * @param id Backup
 */
export async function deleteBackup(server : KontamaServer, volume : string, id : string) : Promise<void> {
    const file = backupFile(server, volume, id);
    await fsAsync.rm(file, { force: true });
    await fsAsync.rm(file.replace(/\.tar\.gz$/, ".json"), { force: true });
    log.info("volumeBackup", `Deleted backup ${id} of volume ${volume}`);
}
