/**
 * What an update of an image brings: the vulnerabilities it fixes and adds,
 * and how much there is to download.
 *
 * On request, the newer image (the newer version tag, else the new image of
 * the same tag) is scanned with Trivy straight from the registry, without
 * pulling it, and its findings are compared by CVE with the latest scan of
 * the local image, which is scanned again first when that scan is old, so
 * both come from about the same Trivy database. The download size comes from
 * the registry's manifest for this host's platform: the compressed layers
 * whose content (diff ID, from the image config) no local image has yet.
 * Only when vulnerability scans are on. The latest scan per image reference
 * is kept in the table update_scan.
 */
import childProcessAsync from "promisify-child-process";
import { db } from "./database";
import { log } from "./log";
import { ValidationError } from "./util-server";
import { imageDetails, listImages } from "./images";
import { MANIFEST_TYPES, parseImageRef } from "./image-updates";
import type { ImageRef } from "./image-updates";
import { authorize, registryBase, registryCredentials, RegistryCredentials, RegistryLoginError } from "./registries";
import { parseTrivyReport, runTrivyRemote, scanError, scanSettings, SEVERITIES, VulnScanner } from "./scans";
import type { Finding, ScanCounts, Severity } from "./scans";

const TIMEOUT = 15_000;
/** A scan of the local image older than this is made again before comparing */
const CURRENT_SCAN_MAX_AGE = 12 * 3600_000;
/** A scan of the same remote digest younger than this is used again */
const REMOTE_SCAN_MAX_AGE = 12 * 3600_000;
/** Comparisons older than this are dropped */
const COMPARE_MAX_AGE = 30 * 24 * 3600_000;

/** One vulnerability of the comparison, by CVE */
export interface CompareFinding {
    id: string;
    severity: Severity;
    /** Affected packages, comma separated */
    pkg: string;
    title: string;
    url: string;
    cvss: number;
}

export interface UpdateCompare {
    /** The newer image, repo:tag */
    target: string;
    /** Its digest in the registry when it was scanned */
    digest: string;
    /** ISO time of its scan */
    comparedAt: string;
    /** In the local image, not in the newer one */
    fixed: CompareFinding[];
    /** In the newer image, not in the local one */
    added: CompareFinding[];
    fixedCounts: ScanCounts;
    addedCounts: ScanCounts;
    /** Distinct CVEs in the local image and in the newer one */
    currentTotal: number;
    nextTotal: number;
    /** Compressed bytes still to download; null when unknown */
    downloadBytes: number | null;
    /** Compressed size of the newer image; null when unknown */
    totalBytes: number | null;
}

export interface CompareState {
    running: boolean;
    /** Why the last comparison failed */
    error: string;
    /** The newer image a comparison is for, null when there is none */
    target: string | null;
    result: UpdateCompare | null;
}

interface RemoteImage {
    digest: string;
    layers: { digest: string; size: number }[];
    /** Uncompressed layer digests from the image config, same order as layers; empty when unknown */
    diffIds: string[];
}

const running = new Map<string, Promise<void>>();
const errors = new Map<string, string>();

/**
 * GET from a registry's API, with a token where the registry wants one
 * @param ref Image reference (registry and repository)
 * @param path After /v2/<repository>/, e.g. manifests/1.6.0
 * @param accept Accept header
 * @param creds Login, or undefined for anonymous access
 * @param fetchFn fetch, replaceable in tests
 * @returns Response, ok
 */
async function registryGet(ref: ImageRef, path: string, accept: string, creds: RegistryCredentials | undefined, fetchFn: typeof fetch): Promise<Response> {
    const url = `${registryBase(ref.registry)}/v2/${ref.repository}/${path}`;
    const headers: Record<string, string> = {
        Accept: accept,
    };
    let res = await fetchFn(url, {
        headers,
        signal: AbortSignal.timeout(TIMEOUT),
    });
    if (res.status === 401) {
        headers.Authorization = await authorize(res.headers.get("www-authenticate"), `repository:${ref.repository}:pull`, creds, fetchFn);
        res = await fetchFn(url, {
            headers,
            signal: AbortSignal.timeout(TIMEOUT),
        });
        if (res.status === 401 || res.status === 403) {
            throw new RegistryLoginError(creds ? "the registry refused the login" : "the registry wants a login");
        }
    }
    if (!res.ok) {
        throw new Error(res.status === 404 ? "not found in the registry" : `the registry answered ${res.status}`);
    }
    return res;
}

/**
 * Pick the manifest of a platform from an image index
 * @param manifests The index's manifests
 * @param platform os/arch[/variant]
 * @returns Digest, or undefined when the platform isn't there
 */
export function pickPlatform(manifests: { digest?: unknown; platform?: { os?: unknown; architecture?: unknown; variant?: unknown } }[], platform: string): string | undefined {
    const [ os, arch, variant ] = platform.split("/");
    const candidates = manifests.filter(m => m.platform?.os === os && m.platform?.architecture === arch && typeof m.digest === "string");
    const exact = candidates.find(m => (m.platform?.variant ?? "") === (variant ?? ""));
    return (exact ?? candidates[0])?.digest as string | undefined;
}

/**
 * The layers of an image in a registry, for one platform
 * @param ref Image reference
 * @param platform os/arch[/variant]
 * @param creds Login, or undefined for anonymous access
 * @param fetchFn fetch, replaceable in tests
 * @returns Digest of what the tag points to, layers and their diff IDs
 */
export async function remoteImage(ref: ImageRef, platform: string, creds?: RegistryCredentials, fetchFn: typeof fetch = fetch): Promise<RemoteImage> {
    let res = await registryGet(ref, `manifests/${encodeURIComponent(ref.tag)}`, MANIFEST_TYPES, creds, fetchFn);
    const digest = res.headers.get("docker-content-digest") ?? "";
    let manifest = await res.json() as { manifests?: unknown; layers?: unknown; config?: { digest?: unknown } };
    if (Array.isArray(manifest.manifests)) {
        const child = pickPlatform(manifest.manifests, platform);
        if (!child) {
            throw new Error(`the registry has no image for ${platform}`);
        }
        res = await registryGet(ref, `manifests/${child}`, MANIFEST_TYPES, creds, fetchFn);
        manifest = await res.json();
    }
    const layers = (Array.isArray(manifest.layers) ? manifest.layers : [])
        .map((layer: { digest?: unknown; size?: unknown }) => ({
            digest: String(layer.digest ?? ""),
            size: Number(layer.size) || 0,
        }));
    let diffIds: string[] = [];
    if (typeof manifest.config?.digest === "string" && /^sha256:[a-f0-9]+$/.test(manifest.config.digest)) {
        try {
            const config = await (await registryGet(ref, `blobs/${manifest.config.digest}`, "application/json, */*", creds, fetchFn)).json() as { rootfs?: { diff_ids?: unknown } };
            const ids = config.rootfs?.diff_ids;
            diffIds = Array.isArray(ids) && ids.length === layers.length ? ids.map(String) : [];
        } catch (e) {
            log.debug("update-compare", `Config of ${ref.repository}:${ref.tag}: ${e instanceof Error ? e.message : e}`);
        }
    }
    return {
        digest,
        layers,
        diffIds,
    };
}

/**
 * The layer contents (diff IDs) all images of this host already have
 * @returns Set of sha256:…
 */
async function localDiffIds(): Promise<Set<string>> {
    const ls = await childProcessAsync.spawn("docker", [ "image", "ls", "-q", "--no-trunc" ], {
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
    });
    const ids = [ ...new Set((ls.stdout?.toString() ?? "").split("\n").map(line => line.trim()).filter(Boolean)) ];
    const have = new Set<string>();
    if (ids.length === 0) {
        return have;
    }
    const res = await childProcessAsync.spawn("docker", [ "image", "inspect", ...ids ], {
        encoding: "utf-8",
        maxBuffer: 256 * 1024 * 1024,
    }).catch((e: { stdout?: unknown }) => e);
    try {
        for (const image of JSON.parse(String(res.stdout ?? "[]")) as { RootFS?: { Layers?: unknown } }[]) {
            const layers = image.RootFS?.Layers;
            for (const layer of Array.isArray(layers) ? layers : []) {
                have.add(String(layer));
            }
        }
    } catch (e) {
        // Unreadable: nothing counts as present
    }
    return have;
}

/**
 * Compressed bytes to download for an image, given the layers already here
 * @param image Layers and diff IDs of the image
 * @param have Diff IDs of this host's images
 * @returns Bytes to download (null without diff IDs) and the whole size
 */
export function downloadSize(image: RemoteImage, have: Set<string>): { downloadBytes: number | null; totalBytes: number } {
    const totalBytes = image.layers.reduce((sum, layer) => sum + layer.size, 0);
    if (image.diffIds.length === 0) {
        return {
            downloadBytes: null,
            totalBytes,
        };
    }
    return {
        downloadBytes: image.layers.reduce((sum, layer, i) => sum + (have.has(image.diffIds[i]) ? 0 : layer.size), 0),
        totalBytes,
    };
}

/**
 * One entry per CVE, with its worst severity and all affected packages
 * @param findings Findings of a scan
 * @returns By CVE
 */
function byCve(findings: Finding[]): Map<string, CompareFinding> {
    const order = (s: Severity) => SEVERITIES.indexOf(s);
    const out = new Map<string, CompareFinding>();
    for (const f of findings) {
        const entry = out.get(f.id);
        if (!entry) {
            out.set(f.id, {
                id: f.id,
                severity: f.severity,
                pkg: f.pkg,
                title: f.title,
                url: f.url,
                cvss: f.cvss ?? 0,
            });
            continue;
        }
        if (order(f.severity) < order(entry.severity)) {
            entry.severity = f.severity;
        }
        if (f.pkg && !entry.pkg.split(", ").includes(f.pkg)) {
            entry.pkg += ", " + f.pkg;
        }
        entry.cvss = Math.max(entry.cvss, f.cvss ?? 0);
        entry.title ||= f.title;
        entry.url ||= f.url;
    }
    return out;
}

/**
 * Compare the findings of the local image with those of the newer one
 * @param current Findings of the local image
 * @param next Findings of the newer image
 * @returns Fixed and added CVEs, worst first, with counts per severity
 */
export function compareFindings(current: Finding[], next: Finding[]): Pick<UpdateCompare, "fixed" | "added" | "fixedCounts" | "addedCounts" | "currentTotal" | "nextTotal"> {
    const a = byCve(current);
    const b = byCve(next);
    const order = (s: Severity) => SEVERITIES.indexOf(s);
    const sort = (list: CompareFinding[]) => list.sort((x, y) => order(x.severity) - order(y.severity) || y.cvss - x.cvss || x.id.localeCompare(y.id));
    const counts = (list: CompareFinding[]) => {
        const c = Object.fromEntries(SEVERITIES.map(s => [ s, 0 ])) as ScanCounts;
        for (const f of list) {
            c[f.severity]++;
        }
        return c;
    };
    const fixed = sort([ ...a.values() ].filter(f => !b.has(f.id)));
    const added = sort([ ...b.values() ].filter(f => !a.has(f.id)));
    return {
        fixed,
        added,
        fixedCounts: counts(fixed),
        addedCounts: counts(added),
        currentTotal: a.size,
        nextTotal: b.size,
    };
}

/**
 * The newer image to compare with: the newer version tag in the same major
 * version, else the new image of the same tag
 * @param info Update state of the image
 * @returns repo:tag, or null when there is nothing newer
 */
export function compareTarget(info: { ref: string; status?: string; newerTag?: string } | null | undefined): string | null {
    if (!info?.ref) {
        return null;
    }
    const name = info.ref.split("@")[0];
    const colon = name.lastIndexOf(":");
    const repo = colon > name.lastIndexOf("/") ? name.slice(0, colon) : name;
    if (info.newerTag) {
        return `${repo}:${info.newerTag}`;
    }
    return info.status === "update" ? name : null;
}

/**
 * The platform of a local image, as Trivy and image indexes spell it
 * @param image os, architecture, variant
 * @returns e.g. linux/arm64/v8, "" when unknown
 */
function platformOf(image: { os: string; architecture: string; variant: string }): string {
    if (!image.os || !image.architecture) {
        return "";
    }
    return [ image.os, image.architecture, image.variant ].filter(Boolean).join("/");
}

/**
 * The comparison of an image with its newer version, as far as it is known
 * @param id Image ID
 * @returns Whether one runs, its last error, and the stored result
 */
export async function compareState(id: string): Promise<CompareState> {
    const image = await imageDetails(id);
    const target = compareTarget(image.updateInfo);
    const state: CompareState = {
        running: running.has(image.id),
        error: errors.get(image.id) ?? "",
        target,
        result: null,
    };
    if (!target) {
        return state;
    }
    const [ row, scan ] = await Promise.all([
        db("update_scan").where("ref", target).first(),
        VulnScanner.instance?.imageScan(image.id),
    ]);
    if (!row || !scan) {
        return state;
    }
    let next: Finding[] = [];
    try {
        next = JSON.parse(row.findings);
    } catch (e) {
        // Broken row
    }
    state.result = {
        target,
        digest: String(row.digest),
        comparedAt: String(row.scanned_at),
        ...compareFindings(scan.findings, next),
        downloadBytes: row.download_bytes === null || row.download_bytes === undefined ? null : Number(row.download_bytes),
        totalBytes: row.total_bytes === null || row.total_bytes === undefined ? null : Number(row.total_bytes),
    };
    return state;
}

/**
 * Start comparing an image with its newer version; answers at once
 * @param id Image ID
 * @param fetchFn fetch, replaceable in tests
 * @returns The state, with running set
 */
export async function startCompare(id: string, fetchFn: typeof fetch = fetch): Promise<CompareState> {
    const settings = await scanSettings();
    if (!settings.enabled) {
        throw new ValidationError("scansOff");
    }
    const image = await imageDetails(id);
    const target = compareTarget(image.updateInfo);
    if (!target) {
        throw new ValidationError("updCompareNothing");
    }
    if (!running.has(image.id)) {
        errors.delete(image.id);
        const job = runCompare(image.id, image.updateInfo?.ref ?? image.tags[0] ?? image.id, target, platformOf(image), settings.image, fetchFn)
            .catch((e) => {
                const msg = e instanceof RegistryLoginError ? e.message : scanError(e);
                errors.set(image.id, msg);
                log.warn("update-compare", `Comparing ${target}: ${msg}`);
            })
            .finally(() => running.delete(image.id));
        running.set(image.id, job);
    }
    return compareState(image.id);
}

/**
 * Scan the newer image (and the local one when its scan is old) and store it
 * @param id Image ID
 * @param ref Name of the local image
 * @param target The newer image, repo:tag
 * @param platform os/arch[/variant]
 * @param trivyImage Trivy image to run
 * @param fetchFn fetch
 */
async function runCompare(id: string, ref: string, target: string, platform: string, trivyImage: string, fetchFn: typeof fetch) {
    const scanner = VulnScanner.instance;
    const imageRef = parseImageRef(target);
    const creds = await registryCredentials(imageRef.registry);
    const remote = await remoteImage(imageRef, platform || "linux/amd64", creds, fetchFn);
    const size = downloadSize(remote, await localDiffIds());

    // The local image, scanned again when its scan is old
    const current = await scanner.imageScan(id);
    if (!current || Date.now() - Date.parse(current.scannedAt) > CURRENT_SCAN_MAX_AGE) {
        await scanner.scanNow(id, ref);
    }

    // The newer image is already here, the same as in the registry: its own scan will do
    const local = await imageDetails(target).catch(() => null);
    if (local && remote.digest && local.digests.some(d => d.endsWith("@" + remote.digest))) {
        let scan = await scanner.imageScan(local.id);
        if (!scan || Date.now() - Date.parse(scan.scannedAt) > CURRENT_SCAN_MAX_AGE) {
            await scanner.scanNow(local.id, target);
            scan = await scanner.imageScan(local.id);
        }
        if (scan) {
            await db("update_scan").insert({
                ref: target,
                digest: remote.digest,
                platform,
                scanned_at: scan.scannedAt,
                trivy_version: scan.trivyVersion,
                findings: JSON.stringify(scan.findings),
                download_bytes: size.downloadBytes,
                total_bytes: size.totalBytes,
            }).onConflict("ref").merge();
            log.info("update-compare", `${target} is on this host: compared with its scan`);
            return;
        }
    }

    const row = await db("update_scan").where("ref", target).first();
    const fresh = row && row.digest === remote.digest && row.platform === platform && Date.now() - Date.parse(row.scanned_at) < REMOTE_SCAN_MAX_AGE;
    if (fresh) {
        await db("update_scan").where("ref", target).update({
            download_bytes: size.downloadBytes,
            total_bytes: size.totalBytes,
        });
        return;
    }
    const started = Date.now();
    const insecure = registryBase(imageRef.registry).startsWith("http://");
    const raw = await scanner.withTrivy(() => runTrivyRemote(target, platform, trivyImage, creds, insecure));
    const report = parseTrivyReport(raw);
    await db("update_scan").insert({
        ref: target,
        digest: remote.digest,
        platform,
        scanned_at: new Date().toISOString(),
        trivy_version: report.version,
        findings: JSON.stringify(report.findings),
        download_bytes: size.downloadBytes,
        total_bytes: size.totalBytes,
    }).onConflict("ref").merge();
    log.info("update-compare", `Scanned ${target} from the registry in ${Math.round((Date.now() - started) / 1000)} s: ${report.findings.length} findings`);
}

/**
 * Drop the stored comparisons no image needs any more: those of a newer image
 * that is no image's update target now (updated, or the image removed), and
 * those older than 30 days.
 * @returns How many were dropped
 */
export async function dropStaleCompares(): Promise<number> {
    const rows: { ref: string; scanned_at: string }[] = await db("update_scan").select("ref", "scanned_at");
    if (rows.length === 0) {
        return 0;
    }
    const { images } = await listImages();
    const targets = new Set(images.map(image => compareTarget(image.updateInfo)).filter(Boolean));
    const stale = rows
        .filter(row => !targets.has(row.ref) || !(Date.now() - Date.parse(row.scanned_at) < COMPARE_MAX_AGE))
        .map(row => row.ref);
    for (let i = 0; i < stale.length; i += 200) {
        await db("update_scan").whereIn("ref", stale.slice(i, i + 200)).delete();
    }
    if (stale.length > 0) {
        log.info("update-compare", `Dropped ${stale.length} stale comparisons`);
    }
    return stale.length;
}
