/**
 * Scheduled jobs of this host: volume backups with retention, cleaning up
 * unused images, and stack updates with a backup first.
 *
 * Each job runs daily or weekly at a time of day, in the server's local
 * time. Jobs run one at a time; a job that is due while another runs waits.
 * A run missed while Kontama was down is not made up: the job waits for its
 * next time. What a run did is kept on the job and in the activity log.
 *
 * Images are pinned by repository (any tag) so the cleanup never removes
 * them. Kontama's own helper images (Trivy, cosign and the backup helper)
 * are always pinned.
 */
import { R } from "redbean-node";
import { log } from "./log";
import { KontamaServer } from "./kontama-server";
import { ValidationError } from "./util-server";
import { recordActivity } from "./activity";
import { Stack } from "./stack";
import { volumesOfStack } from "./volumes";
import { isStackName } from "../common/stack-name";
import { backupVolume, checkVolumeName, deleteBackup, HELPER_IMAGE, listBackups, VolumeBackup } from "./volume-backups";
import { ImageInfo, listImages, normalizeRef, removeImage } from "./images";
import { checkImage, ImageUpdateChecker } from "./image-updates";
import { stackImages } from "./stack-images";
import { scanSettings, VulnScanner } from "./scans";
import { signatureSettings, SignatureChecker } from "./signatures";
import { GitSync } from "./git-sync";
import { getComposeTerminalName } from "../common/util-common";
import { Terminal } from "./terminal";
import { blockedSummary, EnforcementBlocked } from "./enforcement";

export const JOB_KINDS = [ "backup", "image_cleanup", "stack_update" ] as const;
export type JobKind = typeof JOB_KINDS[number];
export const JOB_FREQUENCIES = [ "daily", "weekly" ] as const;
export type JobFrequency = typeof JOB_FREQUENCIES[number];
export type JobResult = "ok" | "warning" | "skipped" | "failed" | "blocked";

/** Reason written into a backup made by a job; retention only counts these */
export const SCHEDULED_REASON = "scheduled";

/**
 * Whether a scheduled backup belongs to a job, for its retention
 * @param backup The backup
 * @param backup.job The job that made it, if recorded
 * @param jobId The job
 * @returns Whether the job made it (or no job is recorded)
 */
export function isJobsBackup(backup: { job?: number }, jobId: number): boolean {
    return backup.job === undefined || backup.job === jobId;
}

const TICK = 30_000;
/** A new backup under this share of an old one looks empty or broken */
const SHRINK_RATIO = 0.1;
/** Old backups smaller than this are too small to judge by size */
const SHRINK_MIN_BYTES = 1024 * 1024;

/**
 * Which old backups the retention may delete. An old backup stays while
 * every backup that is kept is far smaller than it: a volume recreated
 * empty (renamed project, down -v) would otherwise make "successful" empty
 * backups until every good one is gone.
 * @param kept The newest backups, as many as the job keeps
 * @param older The ones beyond that
 * @returns What to delete, and whether any were kept for their size
 */
export function retentionDrops(kept: { sizeBytes: number }[], older: VolumeBackup[]): { drop: VolumeBackup[]; keptForSize: boolean } {
    const biggestKept = Math.max(0, ...kept.map(item => item.sizeBytes));
    const drop: VolumeBackup[] = [];
    let keptForSize = false;
    for (const old of older) {
        if (old.sizeBytes >= SHRINK_MIN_BYTES && biggestKept < old.sizeBytes * SHRINK_RATIO) {
            keptForSize = true;
        } else {
            drop.push(old);
        }
    }
    return { drop,
        keptForSize };
}
const MAX_KEEP = 365;
const MAX_DAYS = 3650;

/** A job as the frontend sees it */
export interface Job {
    id: number;
    kind: JobKind;
    /** backup: stack or volume; stack_update: stack; image_cleanup: "" */
    targetType: "" | "stack" | "volume";
    target: string;
    frequency: JobFrequency;
    /** HH:MM, server time */
    time: string;
    /** weekly: 0 = Sunday … 6 = Saturday */
    weekday: number;
    keep: number;
    olderThanDays: number;
    backup: boolean;
    enabled: boolean;
    nextRunAt: string | null;
    lastRunAt: string | null;
    lastResult: JobResult | null;
    lastSummary: JobSummary | null;
    running: boolean;
}

interface JobRow {
    id: number;
    kind: JobKind;
    target_type: "" | "stack" | "volume";
    target: string;
    frequency: JobFrequency;
    time: string;
    weekday: number;
    keep: number;
    older_than_days: number;
    backup: number | boolean;
    enabled: number | boolean;
    created_at: string;
    next_run_at: string | null;
    last_run_at: string | null;
    last_result: JobResult | null;
    last_detail: string | null;
}

/**
 * What a run did, for the frontend to put in words: a message key with its
 * values, or the text of an error
 */
export interface JobSummary {
    key?: "backup" | "noVolumes" | "cleanup" | "nothingToRemove" | "updated" | "upToDate" | "gitLinked" | "blocked";
    /** Volumes backed up, images removed */
    n?: number;
    /** Bytes written or freed */
    bytes?: number;
    /** Old backups deleted */
    dropped?: number;
    /** Volumes whose new backups are much smaller than an old one: old ones kept */
    keptOld?: string[];
    /** Images updated */
    images?: string[];
    /** Errors (cleanup), or the error of a failed run */
    text?: string;
}

/** What one run did */
interface RunOutcome {
    result: JobResult;
    /** In English, for the log and the activity log */
    detail: string;
    summary: JobSummary;
}

/**
 * A failed run
 * @param e The error
 * @returns Outcome
 */
function failure(e: unknown): RunOutcome {
    const text = e instanceof Error ? e.message : String(e);
    return { result: "failed",
        detail: text,
        summary: { text } };
}

/**
 * When a job runs next, after a moment
 * @param job frequency, time, weekday
 * @param after From this moment (exclusive)
 * @returns The next run, in local time
 */
export function nextRun(job: { frequency: JobFrequency; time: string; weekday: number }, after: Date): Date {
    const [ hours, minutes ] = job.time.split(":").map(Number);
    const next = new Date(after.getTime());
    next.setSeconds(0, 0);
    next.setHours(hours, minutes);
    if (job.frequency === "weekly") {
        next.setDate(next.getDate() + ((job.weekday - next.getDay() + 7) % 7));
    }
    while (next.getTime() <= after.getTime()) {
        next.setDate(next.getDate() + (job.frequency === "weekly" ? 7 : 1));
        next.setHours(hours, minutes);
    }
    return next;
}

/**
 * Repository of an image reference, in one spelling
 * @param ref e.g. docker.io/library/nginx:1.27 or nginx
 * @returns e.g. nginx
 */
export function repoOf(ref: string): string {
    const name = normalizeRef(ref);
    const colon = name.lastIndexOf(":");
    return colon > name.lastIndexOf("/") ? name.slice(0, colon) : name;
}

/** An image the cleanup never removes */
export interface ImagePin {
    repo: string;
    /** Kontama's own: can't be unpinned */
    core: boolean;
}

/**
 * The pinned images: Kontama's own, then the user's
 * @returns Pins
 */
export async function imagePins(): Promise<ImagePin[]> {
    const [ scans, sigs, rows ] = await Promise.all([
        scanSettings(),
        signatureSettings(),
        R.knex("image_pin").select("repo").orderBy("repo"),
    ]);
    const core = [ ...new Set([ scans.image, sigs.image, HELPER_IMAGE ].map(repoOf)) ];
    const pins: ImagePin[] = core.map(repo => ({ repo,
        core: true }));
    for (const row of rows as { repo: string }[]) {
        if (!core.includes(row.repo)) {
            pins.push({ repo: row.repo,
                core: false });
        }
    }
    return pins;
}

/**
 * Pin or unpin an image's repository
 * @param ref Image reference or repository
 * @param pinned Pin or unpin
 */
export async function setImagePin(ref: unknown, pinned: boolean): Promise<void> {
    if (typeof ref !== "string" || !/^[\w.\-/:@]+$/.test(ref) || ref.startsWith("-") || ref.length > 255) {
        throw new ValidationError("Invalid image reference");
    }
    const repo = repoOf(ref);
    if (pinned) {
        await R.knex("image_pin").insert({ repo,
            created_at: new Date().toISOString() }).onConflict("repo").ignore();
    } else {
        if ((await imagePins()).some(pin => pin.core && pin.repo === repo)) {
            throw new ValidationError("Kontama's own images stay pinned");
        }
        await R.knex("image_pin").where("repo", repo).delete();
    }
}

/**
 * Check a job sent by the frontend
 * @param input The job's fields
 * @returns The row to store
 */
function jobFields(input: unknown): Omit<JobRow, "id" | "created_at" | "next_run_at" | "last_run_at" | "last_result" | "last_detail"> {
    if (typeof input !== "object" || input === null) {
        throw new ValidationError("Invalid job");
    }
    const job = input as Record<string, unknown>;
    if (!(JOB_KINDS as readonly unknown[]).includes(job.kind)) {
        throw new ValidationError("Unknown kind of job");
    }
    const kind = job.kind as JobKind;
    if (!(JOB_FREQUENCIES as readonly unknown[]).includes(job.frequency)) {
        throw new ValidationError("A job runs daily or weekly");
    }
    if (typeof job.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(job.time)) {
        throw new ValidationError("Time must be HH:MM");
    }
    const weekday = Number(job.weekday ?? 0);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
        throw new ValidationError("Invalid weekday");
    }
    let targetType: JobRow["target_type"] = "";
    let target = "";
    if (kind === "backup" || kind === "stack_update") {
        targetType = kind === "stack_update" ? "stack" : job.targetType as JobRow["target_type"];
        if (targetType !== "stack" && targetType !== "volume") {
            throw new ValidationError("A backup is of a stack or a volume");
        }
        if (typeof job.target !== "string" || job.target === "") {
            throw new ValidationError(targetType === "stack" ? "Choose a stack" : "Choose a volume");
        }
        target = job.target;
        if (targetType === "volume") {
            checkVolumeName(target);
        } else if (!isStackName(target)) {
            throw new ValidationError("Invalid stack name");
        }
    }
    const keep = Number(job.keep ?? 7);
    if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) {
        throw new ValidationError(`Keep between 1 and ${MAX_KEEP} backups`);
    }
    const olderThanDays = Number(job.olderThanDays ?? 30);
    if (!Number.isInteger(olderThanDays) || olderThanDays < 0 || olderThanDays > MAX_DAYS) {
        throw new ValidationError(`Days between 0 and ${MAX_DAYS}`);
    }
    return {
        kind,
        target_type: targetType,
        target,
        frequency: job.frequency as JobFrequency,
        time: job.time,
        weekday,
        keep,
        older_than_days: olderThanDays,
        backup: job.backup !== false,
        enabled: job.enabled !== false,
    };
}

/** The scheduler of this host */

/**
 * Images no container uses and whose repository isn't pinned: what both the
 * cleanup job and "Remove all unused images" may remove
 * @returns Images
 */
export async function removableImages(): Promise<ImageInfo[]> {
    const pinned = new Set((await imagePins()).map(pin => pin.repo));
    const { images, usersUnknown } = await listImages();
    if (usersUnknown) {
        throw new ValidationError("Could not read which containers use the images, so nothing was removed");
    }
    return images.filter(image => image.users.length === 0 &&
        !image.tags.some(tag => pinned.has(repoOf(tag))));
}

/**
 * Remove images one by one; one that fails doesn't stop the others
 * @param images Images
 * @returns How many went, the bytes they took, and what failed
 */
export async function removeImages(images: ImageInfo[]): Promise<{ removed: number; bytes: number; failed: string[] }> {
    let removed = 0;
    let bytes = 0;
    const failed: string[] = [];
    for (const image of images) {
        try {
            // An image with several tags goes with its last tag
            for (const ref of image.tags.length > 0 ? image.tags : [ image.id ]) {
                await removeImage(ref);
            }
            removed++;
            bytes += image.sizeBytes;
        } catch (e) {
            failed.push(`${image.tags[0] ?? image.id.slice(7, 19)}: ${e instanceof Error ? e.message : e}`);
        }
    }
    return { removed,
        bytes,
        failed };
}
export class JobScheduler {
    static instance: JobScheduler;
    protected timer?: ReturnType<typeof setInterval>;
    protected queue: number[] = [];
    protected runningId: number | null = null;
    protected working = false;

    constructor(protected server: KontamaServer) {
        JobScheduler.instance = this;
    }

    /** Skip runs missed while down, then check every half minute */
    async start() {
        try {
            const now = new Date();
            for (const row of await R.knex("scheduled_job") as JobRow[]) {
                if (!row.next_run_at || Date.parse(row.next_run_at) < now.getTime()) {
                    await R.knex("scheduled_job").where("id", row.id).update({ next_run_at: nextRun(row, now).toISOString() });
                }
            }
        } catch (e) {
            log.warn("jobs", "Could not read the jobs: " + (e instanceof Error ? e.message : e));
        }
        this.timer = setInterval(() => {
            this.tick().catch(e => log.warn("jobs", e instanceof Error ? e.message : String(e)));
        }, TICK);
    }

    /** Queue the jobs that are due */
    protected async tick() {
        const now = new Date();
        const due: JobRow[] = await R.knex("scheduled_job").where("enabled", true).whereNotNull("next_run_at").where("next_run_at", "<=", now.toISOString());
        for (const row of due) {
            await R.knex("scheduled_job").where("id", row.id).update({ next_run_at: nextRun(row, now).toISOString() });
            this.enqueue(row.id);
        }
    }

    /**
     * Run a job after those already waiting
     * @param id Job ID
     */
    protected enqueue(id: number) {
        if (this.runningId !== id && !this.queue.includes(id)) {
            this.queue.push(id);
        }
        this.process();
    }

    /** Work through the queue, one job at a time */
    protected process() {
        if (this.working) {
            return;
        }
        this.working = true;
        (async () => {
            while (this.queue.length > 0) {
                const id = this.queue.shift() as number;
                this.runningId = id;
                try {
                    await this.runJob(id);
                } catch (e) {
                    log.warn("jobs", `Job ${id}: ` + (e instanceof Error ? e.message : e));
                }
                this.runningId = null;
            }
            this.working = false;
        })();
    }

    // ---- For the socket handler

    /**
     * All jobs, with the server's time zone
     * @returns Jobs, newest last
     */
    async list(): Promise<{ jobs: Job[]; timeZone: string; serverTime: string }> {
        const rows: JobRow[] = await R.knex("scheduled_job").orderBy("id");
        return {
            jobs: rows.map(row => this.toJob(row)),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
            serverTime: new Date().toString(),
        };
    }

    /**
     * Add or change a job
     * @param id Job ID, null for a new one
     * @param input The job's fields
     * @returns The job
     */
    async save(id: unknown, input: unknown): Promise<Job> {
        const fields = jobFields(input);
        const next = fields.enabled ? nextRun(fields, new Date()).toISOString() : null;
        if (id === null || id === undefined) {
            const [ newId ] = await R.knex("scheduled_job").insert({
                ...fields,
                created_at: new Date().toISOString(),
                next_run_at: next,
            });
            return this.get(Number(newId));
        }
        const row = await this.row(id);
        await R.knex("scheduled_job").where("id", row.id).update({
            ...fields,
            next_run_at: next,
        });
        return this.get(row.id);
    }

    /**
     * Turn a job on or off
     * @param id Job ID
     * @param enabled On or off
     * @returns The job
     */
    async setEnabled(id: unknown, enabled: unknown): Promise<Job> {
        const row = await this.row(id);
        await R.knex("scheduled_job").where("id", row.id).update({
            enabled: enabled === true,
            next_run_at: enabled === true ? nextRun(row, new Date()).toISOString() : null,
        });
        return this.get(row.id);
    }

    /**
     * Delete a job
     * @param id Job ID
     */
    async remove(id: unknown) {
        const row = await this.row(id);
        this.queue = this.queue.filter(item => item !== row.id);
        await R.knex("scheduled_job").where("id", row.id).delete();
    }

    /**
     * Run a job now, after those already waiting
     * @param id Job ID
     * @returns The job
     */
    async runNow(id: unknown): Promise<Job> {
        const row = await this.row(id);
        this.enqueue(row.id);
        return this.get(row.id);
    }

    protected async row(id: unknown): Promise<JobRow> {
        const row = Number.isInteger(id) ? await R.knex("scheduled_job").where("id", id).first() : undefined;
        if (!row) {
            throw new ValidationError("No such job");
        }
        return row;
    }

    protected async get(id: number): Promise<Job> {
        return this.toJob(await this.row(id));
    }

    protected toJob(row: JobRow): Job {
        return {
            id: row.id,
            kind: row.kind,
            targetType: row.target_type,
            target: row.target,
            frequency: row.frequency,
            time: row.time,
            weekday: row.weekday,
            keep: row.keep,
            olderThanDays: row.older_than_days,
            backup: Boolean(row.backup),
            enabled: Boolean(row.enabled),
            nextRunAt: row.next_run_at,
            lastRunAt: row.last_run_at,
            lastResult: row.last_result,
            lastSummary: parseSummary(row.last_detail),
            running: this.runningId === row.id || this.queue.includes(row.id),
        };
    }

    // ---- Running

    /**
     * Run one job and keep what it did
     * @param id Job ID
     */
    protected async runJob(id: number) {
        const row: JobRow | undefined = await R.knex("scheduled_job").where("id", id).first();
        if (!row) {
            return;
        }
        const started = new Date().toISOString();
        log.info("jobs", `Running job ${id} (${row.kind} ${row.target})`);
        let outcome: RunOutcome;
        try {
            if (row.kind === "backup") {
                outcome = await this.runBackup(row);
            } else if (row.kind === "image_cleanup") {
                outcome = await this.runCleanup(row);
            } else {
                outcome = await this.runUpdate(row);
            }
        } catch (e) {
            outcome = failure(e);
        }
        await R.knex("scheduled_job").where("id", id).update({
            last_run_at: started,
            last_result: outcome.result,
            last_detail: JSON.stringify({ ...outcome.summary,
                text: outcome.summary.text?.slice(0, 2000) }),
        });
        await recordActivity({
            stack: row.target_type === "stack" ? row.target : "",
            action: `job_${row.kind}_${outcome.result}`,
            detail: [ row.target_type === "volume" ? row.target : "", outcome.detail ].filter(Boolean).join(" · ").slice(0, 500),
        });
        log.info("jobs", `Job ${id}: ${outcome.result} ${outcome.detail}`);
    }

    /**
     * Back up a stack's volumes (stopped meanwhile) or one volume, then drop
     * the oldest scheduled backups beyond the number to keep
     * @param row Job
     * @returns What it did
     */
    protected async runBackup(row: JobRow): Promise<RunOutcome> {
        let volumes: string[];
        let stack: Stack | null = null;
        if (row.target_type === "stack") {
            stack = await Stack.getStack(this.server, row.target);
            volumes = (await volumesOfStack(this.server, row.target)).map(volume => volume.name);
            if (volumes.length === 0) {
                return { result: "skipped",
                    detail: "The stack has no volumes",
                    summary: { key: "noVolumes" } };
            }
        } else {
            volumes = [ row.target ];
        }
        const terminalName = stack ? getComposeTerminalName("", stack.name) : `job-${row.id}`;
        let stopped = false;
        let startAgain: string[] = [];
        if (stack) {
            if (await stack.anyRunning()) {
                startAgain = await stack.startAgainOptions();
                if (await Terminal.exec(this.server, undefined, terminalName, "docker", stack.getComposeOptions("stop"), stack.path) !== 0) {
                    throw new Error("Could not stop the stack for the backup");
                }
                stopped = true;
            }
        }
        let made = 0;
        let bytes = 0;
        let dropped = 0;
        const keptOld: string[] = [];
        try {
            for (const volume of volumes) {
                const backup = await backupVolume(this.server, undefined, terminalName, volume, SCHEDULED_REASON, stack?.name, row.id);
                made++;
                bytes += backup.sizeBytes;
                // Only this job's own backups: a weekly job keeps its backups however
                // often a daily job runs. Older backups without a job count for every job.
                const scheduled = (await listBackups(this.server, volume)).filter(item => item.reason === SCHEDULED_REASON && isJobsBackup(item, row.id));
                const { drop, keptForSize } = retentionDrops(scheduled.slice(0, row.keep), scheduled.slice(row.keep));
                if (keptForSize) {
                    keptOld.push(volume);
                }
                for (const old of drop) {
                    await deleteBackup(this.server, volume, old.id);
                    dropped++;
                }
            }
        } finally {
            if (stack && stopped) {
                await Terminal.exec(this.server, undefined, terminalName, "docker", startAgain, stack.path).catch(() => 0);
            }
        }
        return { result: keptOld.length > 0 ? "warning" : "ok",
            detail: `${made} volume${made === 1 ? "" : "s"}, ${formatBytes(bytes)}` + (dropped > 0 ? `, ${dropped} old removed` : "") +
                (keptOld.length > 0 ? `; much smaller than older backups, so those were kept: ${keptOld.join(", ")}` : ""),
            summary: { key: "backup",
                n: made,
                bytes,
                dropped,
                ...(keptOld.length > 0 ? { keptOld } : {}) } };
    }

    /**
     * Remove images no container uses, created more than X days ago, that
     * aren't pinned
     * @param row Job
     * @returns What it did
     */
    protected async runCleanup(row: JobRow): Promise<RunOutcome> {
        const cutoff = Date.now() - row.older_than_days * 24 * 3600_000;
        const candidates = (await removableImages()).filter(image => Date.parse(image.createdAt) < cutoff);
        const { removed, bytes, failed } = await removeImages(candidates);
        if (candidates.length === 0) {
            return { result: "skipped",
                detail: "Nothing to remove",
                summary: { key: "nothingToRemove" } };
        }
        const detail = `${removed} image${removed === 1 ? "" : "s"} removed, ${formatBytes(bytes)} freed` + (failed.length > 0 ? `; failed: ${failed.join("; ")}` : "");
        return { result: failed.length > 0 && removed === 0 ? "failed" : "ok",
            detail,
            summary: { key: "cleanup",
                n: removed,
                bytes,
                ...(failed.length > 0 ? { text: failed.join("; ") } : {}) } };
    }

    /**
     * Update a stack when one of its images has a new image for its tag:
     * back up its volumes first (if set), then pull and restart
     * @param row Job
     * @returns What it did
     */
    protected async runUpdate(row: JobRow): Promise<RunOutcome> {
        if (await GitSync.instance?.isLinked(row.target)) {
            return { result: "skipped",
                detail: "Linked to Git: updated from there",
                summary: { key: "gitLinked" } };
        }
        const stack = await Stack.getStack(this.server, row.target);
        const refs = [ ...new Set((await stackImages(stack, false)).map(item => item.image)) ];
        const updates: string[] = [];
        for (const ref of refs) {
            const result = await checkImage(ref);
            if (result.status === "update") {
                updates.push(ref);
            }
        }
        if (updates.length === 0) {
            return { result: "skipped",
                detail: "Up to date",
                summary: { key: "upToDate" } };
        }
        try {
            await stack.update(undefined, Boolean(row.backup), { quiet: true,
                action: "job_update" });
        } catch (e) {
            if (e instanceof EnforcementBlocked) {
                // The new images stay unused; the stack runs on as it was
                const text = blockedSummary(e.blocked);
                return { result: "blocked",
                    detail: "Blocked by enforcement: " + text,
                    summary: { key: "blocked",
                        n: e.blocked.length,
                        text } };
            }
            throw e;
        }
        ImageUpdateChecker.instance?.recheckStack(stack.name).catch(() => {});
        VulnScanner.instance?.afterUpdate(stack.name).catch(e => log.warn("scans", e));
        SignatureChecker.instance?.afterUpdate(stack.name).catch(e => log.warn("signatures", e));
        this.server.sendStackList();
        return { result: "ok",
            detail: `Updated ${updates.join(", ")}` + (row.backup ? ", backup first" : ""),
            summary: { key: "updated",
                images: updates } };
    }
}

/**
 * A stored summary
 * @param text JSON from the table
 * @returns Summary, null when none
 */
function parseSummary(text: string | null): JobSummary | null {
    if (!text) {
        return null;
    }
    try {
        return JSON.parse(text) as JobSummary;
    } catch (e) {
        return { text };
    }
}

/**
 * Bytes for a run's detail line
 * @param bytes Bytes
 * @returns e.g. 12.5 MB
 */
function formatBytes(bytes: number): string {
    const units = [ "B", "KB", "MB", "GB", "TB" ];
    let value = bytes;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit++;
    }
    return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
