/**
 * The backup overview of one host: every volume backup with how long it is
 * kept, the space backups use, and a restore test that unpacks a backup
 * into a throwaway volume and compares what arrived with what the archive
 * lists.
 */
import crypto from "crypto";
import fs from "fs";
import fsAsync from "fs/promises";
import path from "path";
import zlib from "zlib";
import { db } from "./database";
import { KontamaServer } from "./kontama-server";
import { ValidationError } from "./util-server";
import { BackupTest, backupFileFor, checkVolumeName, listBackups, saveBackupInfo, VolumeBackup } from "./volume-backups";
import { runInVolume } from "./volume-files";
import { createVolume, listVolumes, removeVolume, RESTORE_TEST_PREFIX, volumesOfStack } from "./volumes";
import { SCHEDULED_REASON } from "./jobs";
import { log } from "./log";

/** How long a backup is kept */
export type BackupRetention =
    /** Scheduled, and a backup job keeps the newest `keep`; this one is number `rank` */
    { type: "job"; keep: number; rank: number; jobId: number } |
    /** Kept until someone deletes it */
    { type: "manual" };

export interface OverviewBackup extends VolumeBackup {
    retention: BackupRetention;
    /** The volume still exists on this host */
    volumeExists: boolean;
}

export interface BackupOverview {
    backups: OverviewBackup[];
    /** Space all backups use */
    usedBytes: number;
    /** Free and total space of the disk the backups are on; -1 if unknown */
    freeBytes: number;
    totalBytes: number;
    /** Named volumes that have no backup */
    volumesWithoutBackup: string[];
    /** Backup jobs, to show what keeps what */
    jobs: { id: number; targetType: string; target: string; keep: number; enabled: boolean; nextRunAt: string | null }[];
    /** A restore test running now: volume and backup */
    testing: { volume: string; id: string } | null;
}

/** Restore tests may take long for large backups */
const TEST_TIMEOUT = 2 * 3600_000;

/** Exit code of the test script when tar fails */
const EXIT_UNPACK = 7;

/** The restore test running now, one at a time per host */
let testing: { volume: string; id: string } | null = null;

/**
 * Every backup of this host with its retention, and what the backups use
 * @param server Server
 * @returns Overview
 */
export async function backupOverview(server: KontamaServer): Promise<BackupOverview> {
    const [ backups, { volumes }, jobRows ] = await Promise.all([
        listBackups(server),
        listVolumes(server),
        db("scheduled_job").where("kind", "backup").orderBy("id") as Promise<{ id: number; target_type: string; target: string; keep: number; enabled: number | boolean; next_run_at: string | null }[]>,
    ]);

    // The jobs that back up each volume; each keeps its own backups. A backup
    // without a job (from before jobs recorded it) goes with the job that keeps fewest.
    const jobsOf = new Map<string, { keep: number; jobId: number }[]>();
    for (const row of jobRows) {
        const names = row.target_type === "stack" ? (await volumesOfStack(server, row.target)).map(volume => volume.name) : [ row.target ];
        for (const name of names) {
            const jobs = jobsOf.get(name) ?? [];
            jobs.push({ keep: row.keep,
                jobId: row.id });
            jobsOf.set(name, jobs);
        }
    }
    const jobFor = (backup: { volume: string; job?: number }) => {
        const jobs = jobsOf.get(backup.volume) ?? [];
        return backup.job === undefined ? jobs.reduce<{ keep: number; jobId: number } | undefined>((min, j) => !min || j.keep < min.keep ? j : min, undefined) : jobs.find(j => j.jobId === backup.job);
    };

    const existing = new Set(volumes.map(volume => volume.name));
    const rankOf = new Map<string, number>();
    const list: OverviewBackup[] = backups.map(backup => {
        let retention: BackupRetention = { type: "manual" };
        const job = backup.reason === SCHEDULED_REASON ? jobFor(backup) : undefined;
        if (job) {
            // listBackups is newest first; counted per job
            const key = `${backup.volume}\n${job.jobId}`;
            const rank = (rankOf.get(key) ?? 0) + 1;
            rankOf.set(key, rank);
            retention = { type: "job",
                keep: job.keep,
                rank,
                jobId: job.jobId };
        }
        return { ...backup,
            retention,
            volumeExists: existing.has(backup.volume) };
    });

    const backedUp = new Set(backups.map(backup => backup.volume));
    let freeBytes = -1;
    let totalBytes = -1;
    try {
        const root = path.resolve(server.config.dataDir, "backups", "volumes");
        const stats = await fsAsync.statfs(fs.existsSync(root) ? root : server.config.dataDir);
        freeBytes = stats.bavail * stats.bsize;
        totalBytes = stats.blocks * stats.bsize;
    } catch (e) {
        // Unknown on this system
    }

    return {
        backups: list,
        usedBytes: backups.reduce((sum, backup) => sum + backup.sizeBytes, 0),
        freeBytes,
        totalBytes,
        volumesWithoutBackup: volumes.filter(volume => !volume.anonymous && !backedUp.has(volume.name)).map(volume => volume.name),
        jobs: jobRows.map(row => ({ id: row.id,
            targetType: row.target_type,
            target: row.target,
            keep: row.keep,
            enabled: Boolean(row.enabled),
            nextRunAt: row.next_run_at })),
        testing,
    };
}

/** What a tar archive holds */
export interface ArchiveStats {
    files: number;
    bytes: number;
    /** Hard links: files in the volume whose bytes the archive doesn't list again */
    links: number;
}

/**
 * A number field of a tar header: octal text, or base-256 for large values
 * @param field Bytes of the field
 * @returns Number
 */
function tarNumber(field: Buffer): number {
    if (field[0] & 0x80) {
        let value = field[0] & 0x7f;
        for (let i = 1; i < field.length; i++) {
            value = value * 256 + field[i];
        }
        return value;
    }
    const text = field.toString("latin1").replace(/[\0 ]+/g, " ").trim();
    return text ? parseInt(text, 8) || 0 : 0;
}

/**
 * Count the files and bytes in a gzipped tar without unpacking it
 * @param file .tar.gz
 * @returns What it holds
 */
export function archiveStats(file: string): Promise<ArchiveStats> {
    return new Promise((resolve, reject) => {
        const stats: ArchiveStats = { files: 0,
            bytes: 0,
            links: 0 };
        let header = Buffer.alloc(0);
        // Data to skip (file contents and padding)
        let skip = 0;
        // A pax header's data, read to find a size it overrides
        let pax: Buffer[] | null = null;
        let paxLeft = 0;
        let paxPadding = 0;
        let paxSize: number | null = null;
        let ended = false;

        const input = fs.createReadStream(file);
        const gunzip = zlib.createGunzip();
        const fail = (e: Error) => {
            input.destroy();
            gunzip.destroy();
            reject(e);
        };

        let headers = 0;
        const onHeader = (block: Buffer) => {
            if (block.every(byte => byte === 0)) {
                // End of archive (two zero blocks); what follows is ignored
                ended = true;
                return;
            }
            // The checksum: all bytes, with its own field counted as spaces
            let sum = 0;
            for (let i = 0; i < 512; i++) {
                sum += i >= 148 && i < 156 ? 32 : block[i];
            }
            if (sum !== tarNumber(block.subarray(148, 156))) {
                throw new ValidationError(headers === 0 ? "The backup is damaged: it is not a tar archive" : "The backup is damaged: a file header is broken");
            }
            headers++;
            const type = String.fromCharCode(block[156]);
            const size = tarNumber(block.subarray(124, 136));
            const padded = Math.ceil(size / 512) * 512;
            if (type === "x") {
                pax = [];
                paxLeft = size;
                paxPadding = padded - size;
                return;
            }
            const realSize = paxSize ?? size;
            paxSize = null;
            if (type === "0" || type === "\0" || type === "7") {
                stats.files++;
                stats.bytes += realSize;
                skip = Math.ceil(realSize / 512) * 512;
            } else if (type === "1") {
                stats.files++;
                stats.links++;
                skip = padded;
            } else {
                // Folders, symbolic links, global pax and GNU long names
                skip = padded;
            }
        };

        gunzip.on("data", (chunk: Buffer) => {
            let pos = 0;
            while (pos < chunk.length && !ended) {
                if (pax) {
                    const take = Math.min(paxLeft, chunk.length - pos);
                    pax.push(chunk.subarray(pos, pos + take));
                    paxLeft -= take;
                    pos += take;
                    if (paxLeft === 0) {
                        const text = Buffer.concat(pax).toString("utf-8");
                        const match = /(?:^|\n)\d+ size=(\d+)\n/.exec(text);
                        paxSize = match ? Number(match[1]) : null;
                        pax = null;
                        skip = paxPadding;
                    }
                    continue;
                }
                if (skip > 0) {
                    const take = Math.min(skip, chunk.length - pos);
                    skip -= take;
                    pos += take;
                    continue;
                }
                const take = Math.min(512 - header.length, chunk.length - pos);
                header = Buffer.concat([ header, chunk.subarray(pos, pos + take) ]);
                pos += take;
                if (header.length === 512) {
                    const block = header;
                    header = Buffer.alloc(0);
                    try {
                        onHeader(block);
                    } catch (e) {
                        fail(e as Error);
                        return;
                    }
                }
            }
        });
        gunzip.on("end", () => {
            if (skip > 0 || pax || header.length > 0 || (headers === 0 && !ended)) {
                reject(new ValidationError("The backup is damaged: it ends early"));
            } else {
                resolve(stats);
            }
        });
        gunzip.on("error", (e) => fail(new ValidationError(`The backup is damaged: ${e.message}`)));
        input.on("error", fail);
        input.pipe(gunzip);
    });
}

/**
 * Unpack a backup into a new, empty volume, count what arrived, compare it
 * with what the archive lists, and remove the volume again. The result is
 * kept with the backup.
 * @param server Server
 * @param volume Volume the backup belongs to
 * @param id Backup
 * @returns Result
 */
export async function testRestore(server: KontamaServer, volume: unknown, id: unknown): Promise<BackupTest> {
    checkVolumeName(volume);
    if (typeof id !== "string") {
        throw new ValidationError("Invalid backup");
    }
    const file = backupFileFor(server, volume, id);
    const backup = (await listBackups(server, volume)).find(item => item.id === id);
    if (!backup) {
        throw new ValidationError("Backup not found");
    }
    if (testing) {
        throw new ValidationError("Another restore test is running, try again when it is done");
    }
    testing = { volume,
        id };
    const target = RESTORE_TEST_PREFIX + crypto.randomBytes(4).toString("hex");
    const at = new Date().toISOString();
    let result: BackupTest;
    let created = false;
    try {
        const expected = await archiveStats(file);
        await createVolume(target);
        created = true;
        // Count regular files and their bytes once everything is unpacked
        const script = `tar -xzf - -C "/v" || exit ${EXIT_UNPACK}; find "/v" -type f -exec stat -c %s {} + | awk '{ n++; s += $1 } END { print n + 0, s + 0 }'`;
        const res = await runInVolume(target, script, [], {
            input: fs.createReadStream(file),
            timeoutMs: TEST_TIMEOUT,
        });
        const [ files, bytes ] = res.stdout.trim().split(/\s+/).map(Number);
        const sizeChecked = expected.links === 0;
        result = {
            at,
            ok: false,
            files: Number.isFinite(files) ? files : 0,
            bytes: Number.isFinite(bytes) ? bytes : 0,
            expectedFiles: expected.files,
            expectedBytes: expected.bytes,
            sizeChecked,
        };
        if (res.code !== 0) {
            const detail = res.stderr.trim().split("\n").pop() ?? "";
            result.error = (res.code === EXIT_UNPACK ? "Could not unpack the backup" : "The test failed") + (detail ? `: ${detail}` : "");
        } else if (result.files !== expected.files) {
            result.error = `${result.files} files arrived, the backup lists ${expected.files}`;
        } else if (sizeChecked && result.bytes !== expected.bytes) {
            result.error = `${result.bytes} bytes arrived, the backup lists ${expected.bytes}`;
        } else {
            result.ok = true;
        }
    } catch (e) {
        result = {
            at,
            ok: false,
            files: 0,
            bytes: 0,
            expectedFiles: 0,
            expectedBytes: 0,
            sizeChecked: false,
            error: e instanceof Error ? e.message : String(e),
        };
    } finally {
        if (created) {
            await removeVolume(target).catch((e) => log.warn("backupTest", `Could not remove the test volume ${target}: ${e instanceof Error ? e.message : e}`));
        }
        testing = null;
    }
    await saveBackupInfo(server, { ...backup,
        test: result });
    log.info("backupTest", `Restore test of ${volume} ${id}: ${result.ok ? "ok" : "failed"} (${result.files} files, ${result.bytes} bytes)${result.error ? " " + result.error : ""}`);
    return result;
}
