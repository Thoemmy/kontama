/**
 * Vulnerability scans of this host's images with Trivy.
 *
 * Trivy runs in its own short-lived container (aquasec/trivy), started with
 * the Docker socket, so it reads the images straight from the local engine:
 * nothing is pulled and no registry login is needed. Its vulnerability
 * database is kept in the volume kontama-trivy-cache. One scan runs at a
 * time; the latest result of each image (by image ID) is stored in the table
 * image_scan, and rows of images that are gone are dropped.
 *
 * Off by default (Settings → Vulnerability scans): the first scan downloads
 * the Trivy image and its database. When on: scans on request, after a stack
 * update, and daily or weekly.
 */
import childProcessAsync from "promisify-child-process";
import { R } from "redbean-node";
import { log } from "./log";
import { Settings } from "./settings";
import { Stack } from "./stack";
import { KontamaServer } from "./kontama-server";
import { cachedStackImages, stackImages } from "./stack-images";
import { ValidationError } from "./util-server";
import { feedStatus, threatInfo, updateThreatData } from "./threat-intel";
import type { FeedStatus, ThreatInfo } from "./threat-intel";
import { normalizeRef, usersByImage } from "./images";
import { dropPackages, parsePackages, storePackages } from "./sbom";
import { extraCaStatus, runToolContainer, trivyDbOptions, validDbRepository, withCertificateHint } from "./tool-container";
import type { ExtraCaStatus } from "./tool-container";

export const DEFAULT_TRIVY_IMAGE = "aquasec/trivy:0.77.0";
export const SCAN_SCHEDULES = [ "off", "daily", "weekly" ] as const;
export type ScanSchedule = typeof SCAN_SCHEDULES[number];
export const SEVERITIES = [ "critical", "high", "medium", "low", "unknown" ] as const;
export type Severity = typeof SEVERITIES[number];

const CACHE_VOLUME = "kontama-trivy-cache";
/** The first scan downloads the database, so allow plenty of time */
const SCAN_TIMEOUT = 20 * 60_000;
const FIRST_SCHEDULE_CHECK = 5 * 60_000;
const SCHEDULE_CHECK = 60 * 60_000;

export interface ScanSettings {
    enabled: boolean;
    /** Scan a stack's images after it was updated */
    afterUpdate: boolean;
    schedule: ScanSchedule;
    /** Trivy image to run */
    image: string;
    /** Where Trivy downloads its vulnerability database, "" for its default */
    dbRepository: string;
    /** The same for its Java database */
    javaDbRepository: string;
    /** Extra CA certificates (NODE_EXTRA_CA_CERTS), also given to Trivy */
    extraCa: ExtraCaStatus;
}

export type ScanCounts = Record<Severity, number>;

export interface ScanSummary {
    /** ISO time */
    scannedAt: string;
    counts: ScanCounts;
    /** Findings with a fixed version */
    fixable: number;
}

export interface Finding {
    /** CVE-… or GHSA-… */
    id: string;
    pkg: string;
    installed: string;
    /** Version with the fix, "" when there is none */
    fixed: string;
    severity: Severity;
    title: string;
    url: string;
    /** Where it was found: the OS packages, or a file of a language package */
    target: string;
    /** CVSS v3 base score, 0 when unknown (scans before this field have none) */
    cvss?: number;
    /** os: a package of the image's OS; lang: a library an app brought (npm, Go, ...). Missing in older scans */
    kind?: "os" | "lang";
    /** Trivy's package type: debian, alpine, npm, gobinary, python-pkg, jar, ... */
    type?: string;
    /** DiffID of the layer that added the package, "" when Trivy doesn't know */
    layer?: string;
}

export interface ImageScan extends ScanSummary {
    imageId: string;
    ref: string;
    trivyVersion: string;
    findings: Finding[];
    /** Packages found; 0 for scans made before packages were listed */
    packages: number;
}

export interface ScanStatus {
    settings: ScanSettings;
    /** Image IDs waiting */
    queued: string[];
    /** Image ID being scanned */
    scanning: string | null;
    /** ISO time of the last scan of all images */
    lastRun: string | null;
    /** Why the last scan of an image failed, by image ID */
    errors: Record<string, string>;
}

/** One CVE across the images of a host, for the Security page */
export interface VulnEntry {
    id: string;
    /** Worst severity it has in any image */
    severity: Severity;
    cvss: number;
    title: string;
    url: string;
    /** Affected packages: name, installed and fixed version */
    packages: { pkg: string; installed: string; fixed: string }[];
    /** Names of the images it is in */
    images: string[];
    /** A running container uses one of them */
    running: boolean;
    /** A fixed version exists for every affected package */
    fixable: boolean;
    kev: boolean;
    kevDue?: string;
    ransomware: boolean;
    epss?: number;
    /** 0..100, see priorityScore */
    score: number;
}

/** One scanned image, for the Security page */
export interface ImageEntry {
    id: string;
    ref: string;
    counts: ScanCounts;
    /** Distinct vulnerabilities */
    total: number;
    kev: number;
    /** Running containers that use it */
    running: number;
    /** Highest priority of its vulnerabilities */
    score: number;
    scannedAt: string;
}

export interface SecurityOverview {
    enabled: boolean;
    imagesScanned: number;
    imagesTotal: number;
    /** Distinct vulnerabilities per severity */
    counts: ScanCounts;
    /** Distinct vulnerabilities in images that running containers use */
    runningTotal: number;
    knownExploited: number;
    likelyExploited: number;
    runningCriticalHigh: number;
    /** On the KEV list and past its due date */
    overdueKev: number;
    /** Highest priority score of all, 0 without findings */
    priority: number;
    vulns: VulnEntry[];
    images: ImageEntry[];
    feeds: FeedStatus;
    /** Newest scan, ISO time */
    lastScan: string | null;
}

/** EPSS probability from which a CVE counts as likely exploited */
export const LIKELY_EPSS = 0.1;
const MAX_VULNS = 5000;

/**
 * Priority of a vulnerability, 0..100: severity (the CVSS score, else the
 * severity), raised when it is known to be exploited (KEV), likely to be
 * (EPSS), and when a running container uses the image
 * @param severity Severity
 * @param cvss CVSS score, 0 when unknown
 * @param threat KEV and EPSS data
 * @param running A running container uses an affected image
 * @returns Score
 */
export function priorityScore(severity: Severity, cvss: number, threat: ThreatInfo | undefined, running: boolean): number {
    const bySeverity: Record<Severity, number> = {
        critical: 90,
        high: 70,
        medium: 45,
        low: 20,
        unknown: 10,
    };
    const base = cvss > 0 ? cvss * 10 : bySeverity[severity];
    const score = 0.55 * base + 25 * (threat?.epss ?? 0) + (threat?.kev ? 30 : 0) + (running ? 10 : 0);
    return Math.min(100, Math.round(score));
}

/**
 * The scan settings of this host
 * @returns Settings, with defaults
 */
export async function scanSettings(): Promise<ScanSettings> {
    const [ enabled, afterUpdate, schedule, image, dbRepository, javaDbRepository ] = await Promise.all([
        Settings.get("vulnScan"),
        Settings.get("vulnScanAfterUpdate"),
        Settings.get("vulnScanSchedule"),
        Settings.get("vulnScanImage"),
        Settings.get("vulnScanDbRepository"),
        Settings.get("vulnScanJavaDbRepository"),
    ]);
    return {
        enabled: enabled === true,
        afterUpdate: afterUpdate !== false,
        schedule: SCAN_SCHEDULES.includes(schedule) ? schedule : "weekly",
        image: typeof image === "string" && validTrivyImage(image) ? image : DEFAULT_TRIVY_IMAGE,
        dbRepository: typeof dbRepository === "string" && validDbRepository(dbRepository) ? dbRepository : "",
        javaDbRepository: typeof javaDbRepository === "string" && validDbRepository(javaDbRepository) ? javaDbRepository : "",
        extraCa: extraCaStatus(),
    };
}

/**
 * Whether a Trivy image reference may be used
 * @param image e.g. aquasec/trivy:0.77.0, ghcr.io/aquasecurity/trivy:latest
 * @returns Whether it looks like an image reference (and not an option)
 */
export function validTrivyImage(image: string): boolean {
    return image.length <= 200 && /^[a-z0-9][a-z0-9._/:@-]*$/.test(image);
}

/**
 * Check and save one scan setting
 * @param key Setting name: enabled, afterUpdate, schedule or image
 * @param value New value
 */
export async function setScanSetting(key: unknown, value: unknown) {
    const keys: Record<string, [ string, (v: unknown) => boolean ]> = {
        enabled: [ "vulnScan", v => typeof v === "boolean" ],
        afterUpdate: [ "vulnScanAfterUpdate", v => typeof v === "boolean" ],
        schedule: [ "vulnScanSchedule", v => typeof v === "string" && (SCAN_SCHEDULES as readonly string[]).includes(v) ],
        image: [ "vulnScanImage", v => typeof v === "string" && validTrivyImage(v.trim()) ],
        dbRepository: [ "vulnScanDbRepository", v => typeof v === "string" && validDbRepository(normalizeRepoList(v)) ],
        javaDbRepository: [ "vulnScanJavaDbRepository", v => typeof v === "string" && validDbRepository(normalizeRepoList(v)) ],
    };
    if (typeof key !== "string" || !Object.hasOwn(keys, key) || !keys[key][1](value)) {
        throw new ValidationError(key === "image" ? "scanInvalidImage" : key === "dbRepository" || key === "javaDbRepository" ? "scanInvalidDbRepository" : "Invalid setting");
    }
    if (key === "dbRepository" || key === "javaDbRepository") {
        await Settings.set(keys[key][0], normalizeRepoList(value as string), "general");
        return;
    }
    await Settings.set(keys[key][0], typeof value === "string" ? value.trim() : value as boolean, "general");
}

/**
 * A list of repositories as typed: spaces and empty entries dropped
 * @param value e.g. "a/trivy-db:2, b/trivy-db:2"
 * @returns e.g. "a/trivy-db:2,b/trivy-db:2"
 */
function normalizeRepoList(value: string): string {
    return value.split(",").map(item => item.trim()).filter(Boolean).join(",");
}

/**
 * Severity from Trivy's spelling
 * @param value e.g. CRITICAL
 * @returns Severity
 */
function severityOf(value: unknown): Severity {
    const lower = String(value ?? "").toLowerCase();
    return (SEVERITIES as readonly string[]).includes(lower) ? lower as Severity : "unknown";
}

/**
 * The CVSS v3 base score of a Trivy finding: NVD's, else the highest of the others
 * @param cvss Trivy's CVSS object, by source
 * @returns Score 0..10, 0 when none
 */
function cvssOf(cvss: unknown): number {
    if (!cvss || typeof cvss !== "object") {
        return 0;
    }
    const sources = cvss as Record<string, { V3Score?: unknown; V40Score?: unknown }>;
    const score = (item?: { V3Score?: unknown; V40Score?: unknown }) => Number(item?.V3Score ?? item?.V40Score ?? 0) || 0;
    if (score(sources.nvd) > 0) {
        return score(sources.nvd);
    }
    return Math.max(0, ...Object.values(sources).map(score));
}

/**
 * Read Trivy's JSON report
 * @param report JSON from `trivy image --format json`
 * @returns Findings (one per vulnerability and package), counts and Trivy's version
 */
export function parseTrivyReport(report: string): { findings: Finding[]; counts: ScanCounts; fixable: number; version: string } {
    const data = JSON.parse(report);
    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const result of Array.isArray(data?.Results) ? data.Results : []) {
        for (const v of Array.isArray(result?.Vulnerabilities) ? result.Vulnerabilities : []) {
            const finding: Finding = {
                id: String(v.VulnerabilityID ?? ""),
                pkg: String(v.PkgName ?? ""),
                installed: String(v.InstalledVersion ?? ""),
                fixed: String(v.FixedVersion ?? ""),
                severity: severityOf(v.Severity),
                title: String(v.Title ?? "").slice(0, 300),
                url: typeof v.PrimaryURL === "string" && /^https:\/\//.test(v.PrimaryURL) ? v.PrimaryURL : "",
                target: String(result.Target ?? ""),
                cvss: cvssOf(v.CVSS),
                kind: result.Class === "os-pkgs" ? "os" : "lang",
                type: String(result.Type ?? ""),
                layer: typeof v.Layer?.DiffID === "string" && /^sha256:[a-f0-9]+$/i.test(v.Layer.DiffID) ? v.Layer.DiffID : "",
            };
            const key = `${finding.id} ${finding.pkg} ${finding.installed} ${finding.target}`;
            if (!finding.id || seen.has(key)) {
                continue;
            }
            seen.add(key);
            findings.push(finding);
        }
    }
    const order = (s: Severity) => SEVERITIES.indexOf(s);
    findings.sort((a, b) => order(a.severity) - order(b.severity) || a.id.localeCompare(b.id) || a.pkg.localeCompare(b.pkg));
    const counts = Object.fromEntries(SEVERITIES.map(s => [ s, 0 ])) as ScanCounts;
    for (const finding of findings) {
        counts[finding.severity]++;
    }
    return {
        findings,
        counts,
        fixable: findings.filter(f => f.fixed !== "").length,
        version: String(data?.Trivy?.Version ?? ""),
    };
}

/**
 * Run Trivy for one image in a container
 * @param target Image ID or name, as the local engine knows it
 * @param trivyImage Trivy image to run
 * @returns Trivy's JSON report
 */
async function runTrivy(target: string, trivyImage: string): Promise<string> {
    const res = await runToolContainer([
        "-v", "/var/run/docker.sock:/var/run/docker.sock",
        "-v", `${CACHE_VOLUME}:/root/.cache/`,
        "-e", "TRIVY_NO_PROGRESS=true",
        trivyImage,
        "image", "--quiet", "--format", "json", "--scanners", "vuln", "--list-all-pkgs", "--image-src", "docker",
        ...await trivyDbOptions(),
        target,
    ], {
        encoding: "utf-8",
        maxBuffer: 256 * 1024 * 1024,
        timeout: SCAN_TIMEOUT,
    });
    return res.stdout?.toString() ?? "";
}

/**
 * Run Trivy for an image in a registry, without pulling it into the engine
 * @param ref Image reference, repo:tag
 * @param platform os/arch[/variant] to scan, "" for Trivy's choice
 * @param trivyImage Trivy image to run
 * @param creds Login for the registry, or undefined for anonymous access
 * @param insecure The registry speaks plain HTTP
 * @returns Trivy's JSON report
 */
export async function runTrivyRemote(ref: string, platform: string, trivyImage: string, creds?: { username: string; password: string }, insecure = false): Promise<string> {
    // The login goes in by name only (-e NAME), so it doesn't show in the process list
    const env: NodeJS.ProcessEnv = { ...process.env };
    const login: string[] = [];
    if (creds) {
        env.TRIVY_USERNAME = creds.username;
        env.TRIVY_PASSWORD = creds.password;
        login.push("-e", "TRIVY_USERNAME", "-e", "TRIVY_PASSWORD");
    }
    const res = await runToolContainer([
        "-v", `${CACHE_VOLUME}:/root/.cache/`,
        "-e", "TRIVY_NO_PROGRESS=true",
        ...login,
        trivyImage,
        "image", "--quiet", "--format", "json", "--scanners", "vuln", "--image-src", "remote",
        ...await trivyDbOptions(),
        ...(platform ? [ "--platform", platform ] : []),
        ...(insecure ? [ "--insecure" ] : []),
        ref,
    ], {
        env,
        encoding: "utf-8",
        maxBuffer: 256 * 1024 * 1024,
        timeout: SCAN_TIMEOUT,
    });
    return res.stdout?.toString() ?? "";
}

/**
 * The tagged images of this host
 * @returns Image ID and a name per image, and every repo:tag (normalized) to its ID
 */
export async function localImages(): Promise<{ images: Map<string, string>; byRef: Map<string, string> }> {
    const res = await childProcessAsync.spawn("docker", [ "image", "ls", "--no-trunc", "--format", "json" ], {
        encoding: "utf-8",
        maxBuffer: 32 * 1024 * 1024,
    });
    const images = new Map<string, string>();
    const byRef = new Map<string, string>();
    for (const line of (res.stdout?.toString() ?? "").split("\n")) {
        if (!line.trim()) {
            continue;
        }
        try {
            const obj = JSON.parse(line);
            const id = String(obj.ID ?? "");
            const repo = String(obj.Repository ?? "");
            const tag = String(obj.Tag ?? "");
            if (!id) {
                continue;
            }
            if (repo && repo !== "<none>" && tag && tag !== "<none>") {
                const ref = `${repo}:${tag}`;
                if (!images.has(id)) {
                    images.set(id, ref);
                }
                byRef.set(normalizeRef(ref), id);
            } else if (!images.has(id)) {
                images.set(id, id);
            }
        } catch (e) {
            // Not JSON
        }
    }
    return {
        images,
        byRef,
    };
}

/**
 * A stored row as a summary
 * @param row Row of image_scan
 * @returns Summary
 */
function summaryOf(row: Record<string, unknown>): ScanSummary {
    return {
        scannedAt: String(row.scanned_at),
        counts: Object.fromEntries(SEVERITIES.map(s => [ s, Number(row[s] ?? 0) ])) as ScanCounts,
        fixable: Number(row.fixable ?? 0),
    };
}

/** The scan queue and schedule of this host */
export class VulnScanner {
    static instance: VulnScanner;

    protected queue: { id: string; ref: string }[] = [];
    protected scanning: string | null = null;
    protected errors = new Map<string, string>();
    protected running: Promise<void> | null = null;
    protected timer: NodeJS.Timeout | null = null;
    /** Trivy runs one at a time: its database in the cache volume is locked while one runs */
    protected trivyLock: Promise<unknown> = Promise.resolve();

    constructor(protected server: KontamaServer) {
        VulnScanner.instance = this;
    }

    /** Check the schedule soon after start, then every hour */
    start() {
        this.timer = setTimeout(() => this.scheduleTick(), FIRST_SCHEDULE_CHECK);
    }

    /** Scan all images when the schedule says it's time */
    protected async scheduleTick() {
        try {
            const settings = await scanSettings();
            if (settings.enabled) {
                // The KEV list and EPSS scores, once a day
                await this.refreshThreats();
            }
            if (settings.enabled && settings.schedule !== "off") {
                const last = Date.parse(String(await Settings.get("vulnScanLastRun") ?? "")) || 0;
                const period = (settings.schedule === "daily" ? 1 : 7) * 24 * 3600_000;
                if (Date.now() - last >= period) {
                    await this.scanAll();
                }
            }
        } catch (e) {
            log.warn("scans", "Scheduled scan: " + (e instanceof Error ? e.message : e));
        }
        await this.dropStaleCompares();
        this.timer = setTimeout(() => this.scheduleTick(), SCHEDULE_CHECK);
    }

    /** Update the KEV and EPSS data for the CVEs of the stored scans */
    async refreshThreats() {
        const rows = await R.knex("image_scan").select("findings");
        const cves = new Set<string>();
        for (const row of rows) {
            try {
                for (const f of JSON.parse(row.findings) as Finding[]) {
                    cves.add(f.id);
                }
            } catch (e) {
                // Broken row
            }
        }
        await updateThreatData([ ...cves ]);
    }

    /** @returns The queue and the settings */
    async status(): Promise<ScanStatus> {
        const lastRun = await Settings.get("vulnScanLastRun");
        return {
            settings: await scanSettings(),
            queued: this.queue.map(item => item.id),
            scanning: this.scanning,
            lastRun: typeof lastRun === "string" ? lastRun : null,
            errors: Object.fromEntries(this.errors),
        };
    }

    /**
     * Whether scans are on, or throw
     * @throws ValidationError when they are off
     */
    protected async requireEnabled() {
        if (!(await scanSettings()).enabled) {
            throw new ValidationError("scansOff");
        }
    }

    /**
     * Queue images to scan
     * @param ids Image IDs; unknown ones are skipped
     * @returns How many were queued
     */
    async scanImages(ids: string[]): Promise<number> {
        await this.requireEnabled();
        const { images } = await localImages();
        let added = 0;
        for (const id of ids) {
            const ref = images.get(id);
            if (ref && !this.queue.some(item => item.id === id) && this.scanning !== id) {
                this.queue.push({
                    id,
                    ref,
                });
                added++;
            }
        }
        this.process();
        return added;
    }

    /**
     * Queue all images, and drop the results of images that are gone
     * @returns How many were queued
     */
    async scanAll(): Promise<number> {
        await this.requireEnabled();
        const { images } = await localImages();
        await this.dropGone(new Set(images.keys()));
        await this.dropStaleCompares();
        await Settings.set("vulnScanLastRun", new Date().toISOString(), "general");
        return this.scanImages([ ...images.keys() ]);
    }

    /**
     * After a stack was updated: scan its images, if the settings say so
     * @param name Stack name
     */
    async afterUpdate(name: string) {
        const settings = await scanSettings();
        if (!settings.enabled || !settings.afterUpdate) {
            return;
        }
        const stack = await Stack.getStack(this.server, name);
        const { byRef } = await localImages();
        const ids = (await stackImages(stack))
            .map(item => byRef.get(normalizeRef(item.image)))
            .filter((id): id is string => !!id);
        await this.scanImages([ ...new Set(ids) ]);
    }

    /**
     * Delete stored scans of images that no longer exist
     * @param existing Image IDs of this host
     */
    async dropGone(existing: Set<string>) {
        const rows = await R.knex("image_scan").select("image_id");
        const gone = rows.map((row: { image_id: string }) => row.image_id).filter((id: string) => !existing.has(id));
        if (gone.length > 0) {
            await R.knex("image_scan").whereIn("image_id", gone).delete();
            await dropPackages(gone);
        }
    }

    /** Drop the stored update comparisons no image needs any more */
    async dropStaleCompares() {
        try {
            // Imported here: update-compare imports this module
            const { dropStaleCompares } = await import("./update-compare");
            await dropStaleCompares();
        } catch (e) {
            log.warn("scans", "Dropping stale comparisons: " + (e instanceof Error ? e.message : e));
        }
    }

    /** Work through the queue, one image at a time */
    protected process() {
        if (this.running) {
            return;
        }
        this.running = (async () => {
            for (let item = this.queue.shift(); item; item = this.queue.shift()) {
                this.scanning = item.id;
                try {
                    await this.scanOne(item.id, item.ref);
                    this.errors.delete(item.id);
                } catch (e) {
                    const msg = scanError(e);
                    this.errors.set(item.id, msg);
                    log.warn("scans", `Scan of ${item.ref} failed: ${msg}`);
                }
            }
            this.scanning = null;
            await this.refreshThreats();
        })().finally(() => {
            this.running = null;
        });
    }

    /**
     * Run something that starts Trivy, after any Trivy run before it
     * @param fn What to run
     * @returns Its result
     */
    withTrivy<T>(fn: () => Promise<T>): Promise<T> {
        const run = this.trivyLock.then(fn, fn);
        this.trivyLock = run.catch(() => undefined);
        return run;
    }

    /**
     * Scan one image now, outside the queue, and store the result
     * @param id Image ID
     * @param ref Name to show (repo:tag), or the ID
     */
    async scanNow(id: string, ref: string) {
        await this.requireEnabled();
        await this.scanOne(id, ref);
        this.errors.delete(id);
    }

    /**
     * Scan one image and store the result
     * @param id Image ID
     * @param ref Name to show (repo:tag), or the ID
     */
    protected async scanOne(id: string, ref: string) {
        const { image } = await scanSettings();
        const started = Date.now();
        const raw = await this.withTrivy(() => runTrivy(id, image));
        const report = parseTrivyReport(raw);
        const packages = parsePackages(JSON.parse(raw));
        const row = {
            image_id: id,
            image_ref: ref,
            scanned_at: new Date().toISOString(),
            trivy_version: report.version || image.split(":").pop() || "",
            ...report.counts,
            fixable: report.fixable,
            findings: JSON.stringify(report.findings),
        };
        await R.knex("image_scan").insert(row).onConflict("image_id").merge();
        await storePackages(id, packages);
        log.info("scans", `Scanned ${ref} in ${Math.round((Date.now() - started) / 1000)} s: ${report.findings.length} findings, ${packages.length} packages`);
    }

    /**
     * The stored scan of an image, or a scan made now when there is none
     * (for enforcement, which waits for it)
     * @param id Image ID
     * @param ref Name to show
     * @returns Scan
     */
    async ensureScan(id: string, ref: string): Promise<ImageScan> {
        let scan = await this.imageScan(id);
        if (!scan) {
            await this.scanNow(id, ref);
            scan = await this.imageScan(id);
        }
        if (!scan) {
            throw new Error("no scan result");
        }
        return scan;
    }

    /**
     * Summaries of all stored scans
     * @returns By image ID
     */
    async summaries(): Promise<Map<string, ScanSummary>> {
        const rows = await R.knex("image_scan").select("image_id", "scanned_at", ...SEVERITIES, "fixable");
        return new Map(rows.map((row: Record<string, unknown>) => [ String(row.image_id), summaryOf(row) ]));
    }

    /**
     * The stored scan of one image, with its findings
     * @param id Image ID
     * @returns Scan, or null when it wasn't scanned
     */
    async imageScan(id: string): Promise<ImageScan | null> {
        const row = await R.knex("image_scan").where("image_id", id).first();
        if (!row) {
            return null;
        }
        let findings: Finding[] = [];
        try {
            findings = JSON.parse(row.findings);
        } catch (e) {
            // Broken row: shown without findings
        }
        return {
            ...summaryOf(row),
            imageId: id,
            ref: String(row.image_ref),
            trivyVersion: String(row.trivy_version ?? ""),
            findings,
            packages: Number((await R.knex("image_package").where("image_id", id).count({ n: "*" }).first())?.n ?? 0),
        };
    }

    /**
     * All vulnerabilities of this host's scanned images, ranked, with figures
     * for the Security page
     * @returns Overview
     */
    async securityOverview(): Promise<SecurityOverview> {
        const [ settings, { images }, users, rows, feeds ] = await Promise.all([
            scanSettings(),
            localImages(),
            usersByImage().catch(() => new Map()),
            R.knex("image_scan").select("image_id", "image_ref", "scanned_at", "findings"),
            feedStatus(),
        ]);
        const scans = rows.filter((row: { image_id: string }) => images.has(row.image_id));
        const parsed: { id: string; ref: string; scannedAt: string; findings: Finding[]; running: number }[] = scans.map((row: Record<string, string>) => {
            let findings: Finding[] = [];
            try {
                findings = JSON.parse(row.findings);
            } catch (e) {
                // Broken row
            }
            const running = ((users.get(row.image_id) ?? []) as { running: boolean }[]).filter(u => u.running).length;
            return {
                id: row.image_id,
                ref: images.get(row.image_id) ?? row.image_ref,
                scannedAt: row.scanned_at,
                findings,
                running,
            };
        });
        const threats = await threatInfo(parsed.flatMap(image => image.findings.map(f => f.id)));
        const order = (s: Severity) => SEVERITIES.indexOf(s);

        // One entry per CVE
        const byId = new Map<string, VulnEntry & { pkgKeys: Set<string>; imageSet: Set<string> }>();
        for (const image of parsed) {
            for (const f of image.findings) {
                let entry = byId.get(f.id);
                if (!entry) {
                    const threat = threats.get(f.id);
                    entry = {
                        id: f.id,
                        severity: f.severity,
                        cvss: f.cvss ?? 0,
                        title: f.title,
                        url: f.url,
                        packages: [],
                        images: [],
                        running: false,
                        fixable: true,
                        kev: threat?.kev ?? false,
                        kevDue: threat?.kevDue,
                        ransomware: threat?.ransomware ?? false,
                        epss: threat?.epss,
                        score: 0,
                        pkgKeys: new Set(),
                        imageSet: new Set(),
                    };
                    byId.set(f.id, entry);
                }
                if (order(f.severity) < order(entry.severity)) {
                    entry.severity = f.severity;
                }
                entry.cvss = Math.max(entry.cvss, f.cvss ?? 0);
                entry.title ||= f.title;
                entry.url ||= f.url;
                const pkgKey = `${f.pkg} ${f.installed} ${f.fixed}`;
                if (!entry.pkgKeys.has(pkgKey)) {
                    entry.pkgKeys.add(pkgKey);
                    entry.packages.push({
                        pkg: f.pkg,
                        installed: f.installed,
                        fixed: f.fixed,
                    });
                }
                if (!f.fixed) {
                    entry.fixable = false;
                }
                entry.imageSet.add(image.ref);
                entry.running ||= image.running > 0;
            }
        }
        const vulns: VulnEntry[] = [ ...byId.values() ].map(({ pkgKeys, imageSet, ...entry }) => ({
            ...entry,
            images: [ ...imageSet ].sort(),
            score: priorityScore(entry.severity, entry.cvss, threats.get(entry.id), entry.running),
        }));
        vulns.sort((a, b) => b.score - a.score || order(a.severity) - order(b.severity) || b.images.length - a.images.length || a.id.localeCompare(b.id));
        const scoreOf = new Map(vulns.map(v => [ v.id, v ]));

        const imageEntries: ImageEntry[] = parsed.map((image) => {
            const ids = new Set(image.findings.map(f => f.id));
            const counts = Object.fromEntries(SEVERITIES.map(s => [ s, 0 ])) as ScanCounts;
            let kev = 0;
            let score = 0;
            for (const id of ids) {
                const v = scoreOf.get(id)!;
                counts[v.severity]++;
                kev += v.kev ? 1 : 0;
                score = Math.max(score, v.score);
            }
            return {
                id: image.id,
                ref: image.ref,
                counts,
                total: ids.size,
                kev,
                running: image.running,
                score,
                scannedAt: image.scannedAt,
            };
        }).sort((a, b) => b.score - a.score || b.total - a.total || a.ref.localeCompare(b.ref));

        const counts = Object.fromEntries(SEVERITIES.map(s => [ s, 0 ])) as ScanCounts;
        for (const v of vulns) {
            counts[v.severity]++;
        }
        const today = new Date().toISOString().slice(0, 10);
        return {
            enabled: settings.enabled,
            imagesScanned: parsed.length,
            imagesTotal: images.size,
            counts,
            runningTotal: vulns.filter(v => v.running).length,
            knownExploited: vulns.filter(v => v.kev).length,
            likelyExploited: vulns.filter(v => (v.epss ?? 0) >= LIKELY_EPSS).length,
            runningCriticalHigh: vulns.filter(v => v.running && (v.severity === "critical" || v.severity === "high")).length,
            overdueKev: vulns.filter(v => v.kev && v.kevDue && v.kevDue < today).length,
            priority: vulns[0]?.score ?? 0,
            vulns: vulns.slice(0, MAX_VULNS),
            images: imageEntries,
            feeds,
            lastScan: parsed.map(image => image.scannedAt).sort().pop() ?? null,
        };
    }

    /**
     * Findings per managed stack, from the stored scans of its images
     * @returns By stack name: counts summed over its images, and how many of them are scanned
     */
    async stackReport(): Promise<Record<string, { counts: ScanCounts; images: number; scanned: number }>> {
        const [ stackList, { byRef }, summaries ] = await Promise.all([
            Stack.getStackList(this.server, true),
            localImages(),
            this.summaries(),
        ]);
        const images = new Map(await Promise.all([ ...stackList ].filter(([ , stack ]) => stack.isManagedByKontama)
            .map(async ([ name, stack ]) => [ name, await cachedStackImages(stack) ] as const)));
        const report: Record<string, { counts: ScanCounts; images: number; scanned: number }> = {};
        for (const [ name, stack ] of stackList) {
            if (!stack.isManagedByKontama) {
                continue;
            }
            const ids = new Set((images.get(name) ?? [])
                .map(item => byRef.get(normalizeRef(item.image)))
                .filter((id): id is string => !!id));
            const counts = Object.fromEntries(SEVERITIES.map(s => [ s, 0 ])) as ScanCounts;
            let scanned = 0;
            for (const id of ids) {
                const summary = summaries.get(id);
                if (summary) {
                    scanned++;
                    for (const s of SEVERITIES) {
                        counts[s] += summary.counts[s];
                    }
                }
            }
            report[name] = {
                counts,
                images: ids.size,
                scanned,
            };
        }
        return report;
    }
}

/**
 * The useful line of a failed scan
 * @param e Error from running the container
 * @returns Message
 */
export function scanError(e: unknown): string {
    const err = e as { stderr?: unknown; killed?: boolean; signal?: string | null; message?: string };
    if (err?.killed || err?.signal) {
        return "the scan took too long";
    }
    const stderr = String(err?.stderr ?? "").trim();
    const lines = stderr.split("\n").map(line => line.trim()).filter(Boolean);
    const at = lines.findIndex(item => /FATAL|ERROR|Error/.test(item));
    let line = at >= 0 ? lines[at] : lines[lines.length - 1] ?? err?.message ?? String(e);
    line = line.replace(/^.*?(FATAL|ERROR)\s*/, "").replace(/^Fatal error\s*/i, "").replace(/^run error:\s*/i, "").trim();
    // "… 1 error occurred:" with the causes on the next lines, as "* GET …: x509: …"
    if (at >= 0 && /errors? occurred:$/.test(line)) {
        const causes = lines.slice(at + 1).filter(item => item.startsWith("*")).map(item => item.replace(/^\*\s*/, ""));
        if (causes.length > 0) {
            line = `${line} ${causes.join("; ")}`;
        }
    }
    return withCertificateHint(line.slice(0, 600));
}
