/**
 * Image update checks for the images of this host.
 *
 * For each image a managed stack uses, and each tagged image on the host,
 * the digest the registry serves for its tag now is compared with the
 * digests of the local image. For tags that are versions (1.5.0, 17-alpine,
 * v3.1) the registry's tag list also tells whether a newer version is out:
 * the newest one in the same major version, and the newest of a later
 * major version. The registry
 * is asked with a HEAD request for the manifest, with a token where the
 * registry wants one: with the host's login for that registry (Settings →
 * Registries), else anonymous. Docker Hub doesn't count those requests
 * towards its pull limit. Runs every few hours (Settings → Image updates:
 * on or off, 1, 6, 12 or 24 hours; default every 6), and on request.
 */
import childProcessAsync from "promisify-child-process";
import { log } from "./log";
import { Stack } from "./stack";
import { KontamaServer } from "./kontama-server";
import { cachedStackImages, stackImages } from "./stack-images";
import { Settings } from "./settings";
import { authorize, registryBase, registryCredentials, RegistryCredentials, RegistryLoginError } from "./registries";

/** update: a newer image is out; current: up to date; unknown: can't tell (local build, pinned digest, no registry digest); error: the registry didn't answer */
export type ImageStatus = "update" | "current" | "unknown" | "error";

export interface ImageResult {
    status: ImageStatus;
    /** Why, for unknown and error */
    reason?: string;
    /** error: the registry wants a login, or refused the stored one */
    needsLogin?: boolean;
    /** A newer version tag in the same major version, e.g. 1.6.0 for 1.5.0 */
    newerTag?: string;
    /** The newest tag of a later major version, e.g. 18-alpine for 17-alpine */
    newerMajor?: string;
}

export interface StackImage extends ImageResult {
    service: string;
    image: string;
}

export interface ImageUpdateReport {
    /** ISO time of the last finished check, or null before the first */
    checkedAt: string | null;
    checking: boolean;
    /** Images of each managed stack */
    stacks: Record<string, StackImage[]>;
}

export interface ImageRef {
    /** Host as written, docker.io for Docker Hub */
    registry: string;
    /** Path in the registry, library/nginx for nginx */
    repository: string;
    tag: string;
    /** Pinned to a digest (image@sha256:...): never updates */
    pinned: boolean;
}

/** How often the image check may run, in hours; the default */
export const IMAGE_CHECK_HOURS = [ 1, 6, 12, 24 ];
const DEFAULT_CHECK_HOURS = 6;

/**
 * The image check settings of this host
 * @returns Whether the check runs on its own, and every how many hours
 */
export async function imageCheckSettings(): Promise<{ enabled: boolean; hours: number }> {
    const enabled = await Settings.get("imageUpdateCheck");
    const hours = Number(await Settings.get("imageUpdateHours"));
    return {
        enabled: enabled !== false,
        hours: IMAGE_CHECK_HOURS.includes(hours) ? hours : DEFAULT_CHECK_HOURS,
    };
}
const FIRST_CHECK_DELAY = 2 * 60 * 1000;
/** Tag list pages read at most, and tags asked for per page */
const TAG_PAGES = 20;
const TAGS_PER_PAGE = 1000;
const CONCURRENCY = 3;
const TIMEOUT = 15_000;

export const MANIFEST_TYPES = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/**
 * Split an image reference as compose writes it
 * @param image e.g. nginx, ghcr.io/owner/app:1.2, localhost:5000/x
 * @returns Its parts
 */
export function parseImageRef(image: string): ImageRef {
    let rest = image.trim();
    const pinned = rest.includes("@");
    rest = rest.split("@")[0];

    let registry = "docker.io";
    const slash = rest.indexOf("/");
    if (slash > 0) {
        const first = rest.slice(0, slash);
        if (first.includes(".") || first.includes(":") || first === "localhost") {
            registry = first;
            rest = rest.slice(slash + 1);
        }
    }

    let tag = "latest";
    const colon = rest.lastIndexOf(":");
    if (colon > rest.lastIndexOf("/")) {
        tag = rest.slice(colon + 1);
        rest = rest.slice(0, colon);
    }

    if ((registry === "docker.io" || registry === "index.docker.io") && !rest.includes("/")) {
        rest = "library/" + rest;
    }
    return {
        registry: registry === "index.docker.io" ? "docker.io" : registry,
        repository: rest,
        tag,
        pinned,
    };
}

/**
 * The digest the registry serves for an image's tag
 * @param ref Image reference
 * @param creds Login for the registry, or undefined for anonymous access
 * @param fetchFn fetch, replaceable in tests
 * @returns Digest (sha256:...)
 */
export async function remoteDigest(ref: ImageRef, creds?: RegistryCredentials, fetchFn: typeof fetch = fetch): Promise<string> {
    const url = `${registryBase(ref.registry)}/v2/${ref.repository}/manifests/${encodeURIComponent(ref.tag)}`;
    const headers: Record<string, string> = {
        Accept: MANIFEST_TYPES,
    };

    let res = await fetchFn(url, {
        method: "HEAD",
        headers,
        signal: AbortSignal.timeout(TIMEOUT),
    });

    if (res.status === 401) {
        headers.Authorization = await authorize(res.headers.get("www-authenticate"), `repository:${ref.repository}:pull`, creds, fetchFn);
        res = await fetchFn(url, {
            method: "HEAD",
            headers,
            signal: AbortSignal.timeout(TIMEOUT),
        });
        if (res.status === 401 || res.status === 403) {
            throw new RegistryLoginError(creds ? "the registry refused the login" : "the registry wants a login");
        }
    }

    if (!res.ok) {
        throw new Error(res.status === 404 ? "tag not found in the registry" : `the registry answered ${res.status}`);
    }
    const digest = res.headers.get("docker-content-digest");
    if (!digest) {
        throw new Error("the registry sent no digest");
    }
    return digest;
}

/**
 * All tags of a repository, page by page as the registry hands them out
 * @param ref Image reference
 * @param creds Login for the registry, or undefined for anonymous access
 * @param fetchFn fetch, replaceable in tests
 * @returns Tags
 */
export async function remoteTags(ref: ImageRef, creds?: RegistryCredentials, fetchFn: typeof fetch = fetch): Promise<string[]> {
    const base = registryBase(ref.registry);
    const headers: Record<string, string> = {
        Accept: "application/json",
    };
    const tags: string[] = [];
    let url: string | null = `${base}/v2/${ref.repository}/tags/list?n=${TAGS_PER_PAGE}`;
    for (let page = 0; url && page < TAG_PAGES; page++) {
        let res: Response = await fetchFn(url, {
            headers,
            signal: AbortSignal.timeout(TIMEOUT),
        });
        if (res.status === 401 && !headers.Authorization) {
            headers.Authorization = await authorize(res.headers.get("www-authenticate"), `repository:${ref.repository}:pull`, creds, fetchFn);
            res = await fetchFn(url, {
                headers,
                signal: AbortSignal.timeout(TIMEOUT),
            });
        }
        if (res.status === 401 || res.status === 403) {
            throw new RegistryLoginError(creds ? "the registry refused the login" : "the registry wants a login");
        }
        if (!res.ok) {
            throw new Error(`the registry answered ${res.status} for the tag list`);
        }
        const body = await res.json() as { tags?: unknown };
        if (Array.isArray(body.tags)) {
            tags.push(...body.tags.filter((tag): tag is string => typeof tag === "string"));
        }
        // Link: </v2/x/tags/list?n=1000&last=abc>; rel="next"
        const next = /<([^>]+)>\s*;\s*rel="?next"?/.exec(res.headers.get("link") ?? "")?.[1];
        url = next ? new URL(next, base).toString() : null;
    }
    return tags;
}

interface VersionTag {
    prefix: string;
    numbers: number[];
    suffix: string;
}

/**
 * Read a tag as a version: an optional v, up to four numbers, and a suffix
 * such as -alpine
 * @param tag e.g. 1.5.0, v3, 17-alpine, 29-apache
 * @returns Its parts, or null for tags like latest or stable
 */
export function parseVersionTag(tag: string): VersionTag | null {
    const m = /^(v?)(\d+(?:\.\d+){0,3})((?:[-_][0-9A-Za-z][\w.-]*)?)$/.exec(tag);
    if (!m) {
        return null;
    }
    return {
        prefix: m[1],
        numbers: m[2].split(".").map(Number),
        suffix: m[3],
    };
}

/**
 * Compare two versions with the same number of parts
 * @param a Numbers
 * @param b Numbers
 * @returns Negative when a is older
 */
function compareVersions(a: number[], b: number[]): number {
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return a[i] - b[i];
        }
    }
    return 0;
}

/**
 * Newer versions of a tag among the registry's tags. Only tags written the
 * same way count: same v, same number of parts, same suffix (so 17-alpine
 * is followed by 18-alpine, not 18 or 18-bookworm, and 1.5.0 not by 1.6.0-rc1).
 * Tags like dates (20240101 after 17) are left out.
 * @param tag Current tag
 * @param tags The registry's tags
 * @returns The newest in the same major version and the newest of a later one
 */
export function newerVersions(tag: string, tags: string[]): { newerTag?: string; newerMajor?: string } {
    const current = parseVersionTag(tag);
    if (!current) {
        return {};
    }
    const majorDigits = String(current.numbers[0]).length;
    let sameMajor: VersionTag | null = null;
    let laterMajor: VersionTag | null = null;
    const names = new Map<VersionTag, string>();
    for (const name of tags) {
        const v = parseVersionTag(name);
        if (!v || v.prefix !== current.prefix || v.suffix !== current.suffix || v.numbers.length !== current.numbers.length) {
            continue;
        }
        if (String(v.numbers[0]).length > majorDigits + 1 || compareVersions(v.numbers, current.numbers) <= 0) {
            continue;
        }
        names.set(v, name);
        if (v.numbers[0] === current.numbers[0] && current.numbers.length > 1) {
            if (!sameMajor || compareVersions(v.numbers, sameMajor.numbers) > 0) {
                sameMajor = v;
            }
        } else if (v.numbers[0] > current.numbers[0]) {
            if (!laterMajor || compareVersions(v.numbers, laterMajor.numbers) > 0) {
                laterMajor = v;
            }
        }
    }
    return {
        ...(sameMajor ? { newerTag: names.get(sameMajor) } : {}),
        ...(laterMajor ? { newerMajor: names.get(laterMajor) } : {}),
    };
}

/**
 * The key results are kept under: nginx and docker.io/library/nginx:latest
 * are the same image
 * @param image Image reference
 * @returns registry/repository:tag, or the reference itself when pinned
 */
export function refKey(image: string): string {
    const ref = parseImageRef(image);
    return ref.pinned ? image.trim() : `${ref.registry}/${ref.repository}:${ref.tag}`;
}

/**
 * Digests the local image was pulled with ("RepoDigests")
 * @param image Image as in compose.yaml
 * @returns Digests, empty for an image that was built here or isn't pulled
 */
async function localDigests(image: string): Promise<string[]> {
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "inspect", "--format", "{{json .RepoDigests}}", image ], {
            encoding: "utf-8",
        });
        const list = JSON.parse(res.stdout?.toString().trim() || "[]");
        return Array.isArray(list) ? list.map((item: string) => item.split("@")[1]).filter(Boolean) : [];
    } catch (e) {
        return [];
    }
}

/** Tags asked for their digest at most, when looking for an image's version */
const MAX_TAG_LOOKUPS = 60;

export interface VersionTagSearch {
    /** Version tags that point to the same image, the most exact first (2.1.1, 2.1, 2) */
    tags: string[];
    /** Tags asked, and version tags there are */
    checked: number;
    candidates: number;
}

/**
 * The order to try version tags in, to find the one an image is: the hint
 * first (the image's version label), tags with the current tag as suffix
 * (3.20-alpine for alpine) or without one before others, and newer ones
 * first, a floating tag (2.1) before the versions it covers (2.1.1)
 * @param tags Version tags
 * @param tag The image's tag, e.g. latest or alpine
 * @param hint Version from the image's labels, "" when none
 * @returns Sorted copy
 */
export function versionSearchOrder(tags: string[], tag: string, hint: string): string[] {
    const bare = (t: string) => t.replace(/^v/, "");
    const group = (t: string) => {
        const v = parseVersionTag(t)!;
        if (hint && bare(t) === bare(hint)) {
            return 0;
        }
        return v.suffix === `-${tag}` ? 1 : v.suffix === "" ? 2 : 3;
    };
    const key = (t: string) => {
        const n = parseVersionTag(t)!.numbers;
        return [ 0, 1, 2, 3 ].map(i => n[i] ?? Infinity);
    };
    return [ ...tags ].sort((a, b) => {
        const g = group(a) - group(b);
        if (g !== 0) {
            return g;
        }
        const ka = key(a);
        const kb = key(b);
        for (let i = 0; i < 4; i++) {
            if (ka[i] !== kb[i]) {
                return kb[i] - ka[i];
            }
        }
        return a.localeCompare(b);
    });
}

/**
 * Which version tags of the registry are the image a floating tag (latest,
 * stable, alpine) points to here, so it can be pinned: tags whose digest
 * is one the local image was pulled with. Asks the tag list, then the
 * digest of at most MAX_TAG_LOOKUPS version tags, in versionSearchOrder,
 * and stops once an exact version (all parts, like 2.1.1) is found.
 * @param image Image reference, e.g. foxcpp/maddy:latest
 * @param local Digests the local image was pulled with (sha256:…)
 * @param hint Version from the image's labels, "" when none
 * @param fetchFn fetch, replaceable in tests
 * @returns Matching tags and how many were asked
 */
export async function findVersionTags(image: string, local: string[], hint = "", fetchFn: typeof fetch = fetch): Promise<VersionTagSearch> {
    const ref = parseImageRef(image);
    if (ref.pinned) {
        throw new Error("pinned to a digest");
    }
    if (local.length === 0) {
        throw new Error("not pulled from a registry");
    }
    const creds = await registryCredentials(ref.registry);
    const all = await remoteTags(ref, creds, fetchFn);
    const versions = all.filter(t => t !== ref.tag && parseVersionTag(t));
    const order = versionSearchOrder(versions, ref.tag, hint);
    const exactParts = Math.max(0, ...versions.map(t => parseVersionTag(t)!.numbers.length));
    const found: string[] = [];
    let checked = 0;
    for (let i = 0; i < order.length && checked < MAX_TAG_LOOKUPS; i += CONCURRENCY) {
        const batch = order.slice(i, Math.min(i + CONCURRENCY, i + MAX_TAG_LOOKUPS - checked));
        checked += batch.length;
        const digests = await Promise.all(batch.map(t => remoteDigest({ ...ref,
            tag: t }, creds, fetchFn).catch(() => "")));
        batch.forEach((t, j) => {
            if (digests[j] && local.includes(digests[j])) {
                found.push(t);
            }
        });
        if (found.some(t => parseVersionTag(t)!.numbers.length === exactParts)) {
            break;
        }
    }
    const rank = new Map(order.map((t, i) => [ t, i ]));
    found.sort((a, b) => parseVersionTag(b)!.numbers.length - parseVersionTag(a)!.numbers.length || rank.get(a)! - rank.get(b)!);
    return {
        tags: found,
        checked,
        candidates: versions.length,
    };
}

/**
 * Check one image
 * @param image Image as in compose.yaml
 * @param tagLists Tag lists already asked for in this check, by repository
 * @returns Result
 */
export async function checkImage(image: string, tagLists = new Map<string, Promise<string[]>>()): Promise<ImageResult> {
    const ref = parseImageRef(image);
    if (ref.pinned) {
        return {
            status: "unknown",
            reason: "pinned to a digest",
        };
    }
    const local = await localDigests(image);
    if (local.length === 0) {
        return {
            status: "unknown",
            reason: "not pulled from a registry",
        };
    }
    try {
        const creds = await registryCredentials(ref.registry);
        const digest = await remoteDigest(ref, creds);
        const result: ImageResult = {
            status: local.includes(digest) ? "current" : "update",
        };
        if (parseVersionTag(ref.tag)) {
            const repo = `${ref.registry}/${ref.repository}`;
            let list = tagLists.get(repo);
            if (!list) {
                list = remoteTags(ref, creds);
                tagLists.set(repo, list);
            }
            try {
                Object.assign(result, newerVersions(ref.tag, await list));
            } catch (e) {
                // Without the tag list the image is still up to date or not
                log.debug("imageUpdates", `No tag list for ${repo}: ${e instanceof Error ? e.message : e}`);
            }
        }
        return result;
    } catch (e) {
        return {
            status: "error",
            reason: e instanceof Error ? e.message : String(e),
            ...(e instanceof RegistryLoginError ? { needsLogin: true } : {}),
        };
    }
}

/**
 * The tagged images on this host
 * @returns repository:tag of each
 */
async function localTags(): Promise<string[]> {
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "ls", "--format", "json" ], {
            encoding: "utf-8",
            maxBuffer: 16 * 1024 * 1024,
        });
        const tags: string[] = [];
        for (const line of res.stdout?.toString().split("\n") ?? []) {
            if (!line.trim()) {
                continue;
            }
            const obj = JSON.parse(line);
            if (obj.Repository && obj.Repository !== "<none>" && obj.Tag && obj.Tag !== "<none>") {
                tags.push(`${obj.Repository}:${obj.Tag}`);
            }
        }
        return tags;
    } catch (e) {
        log.warn("imageUpdates", `Couldn't list the images: ${e instanceof Error ? e.message : e}`);
        return [];
    }
}

/** Results of the last check, shared by all sockets */
export class ImageUpdateChecker {
    static instance: ImageUpdateChecker;

    protected results = new Map<string, ImageResult>();
    protected stacks: Record<string, { service: string; image: string }[]> = {};
    protected checkedAt: string | null = null;
    protected running: Promise<void> | null = null;
    protected timer: NodeJS.Timeout | null = null;
    /** Images being checked because the list found them without a result */
    protected missing = new Set<string>();

    constructor(protected server: KontamaServer) {
        ImageUpdateChecker.instance = this;
    }

    /** Check soon after start, then as often as the settings say */
    start() {
        this.schedule(FIRST_CHECK_DELAY);
    }

    /**
     * Plan the next check; after the settings changed, call without a delay
     * to plan it from the last check
     * @param delay Milliseconds until the check, instead of the interval
     */
    async schedule(delay?: number) {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const { enabled, hours } = await imageCheckSettings();
        if (!enabled) {
            return;
        }
        if (delay === undefined) {
            const last = this.checkedAt ? Date.parse(this.checkedAt) : Date.now();
            delay = Math.max(FIRST_CHECK_DELAY, last + hours * 3600000 - Date.now());
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.check()
                .catch(e => log.warn("imageUpdates", e))
                .finally(() => this.schedule(hours * 3600000));
        }, delay);
    }

    /**
     * Check all images of the managed stacks; a check already running is reused
     * @returns When done
     */
    check(): Promise<void> {
        if (!this.running) {
            this.running = this.runCheck().finally(() => {
                this.running = null;
            });
        }
        return this.running;
    }

    protected async runCheck() {
        const stackList = await Stack.getStackList(this.server, true);
        const stacks: Record<string, { service: string; image: string }[]> = {};
        await Promise.all([ ...stackList ].filter(([ , stack ]) => stack.isManagedByKontama).map(async ([ name, stack ]) => {
            stacks[name] = await cachedStackImages(stack);
        }));

        // The stacks' images, then every other tagged image on the host
        const byKey = new Map<string, string>();
        for (const image of [ ...Object.values(stacks).flat().map(item => item.image), ...await localTags() ]) {
            if (!byKey.has(refKey(image))) {
                byKey.set(refKey(image), image);
            }
        }
        const queue = [ ...byKey ];
        const results = new Map<string, ImageResult>();
        const tagLists = new Map<string, Promise<string[]>>();
        const worker = async () => {
            for (let item = queue.shift(); item; item = queue.shift()) {
                results.set(item[0], await checkImage(item[1], tagLists));
            }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));

        this.stacks = stacks;
        this.results = results;
        this.checkedAt = new Date().toISOString();
        const updates = [ ...results.values() ].filter(result => result.status === "update").length;
        log.info("imageUpdates", `Checked ${results.size} images, ${updates} with updates`);
    }

    /**
     * After a stack was updated: check its images again
     * @param name Stack name
     */
    async recheckStack(name: string) {
        const stack = await Stack.getStack(this.server, name);
        const images = await stackImages(stack);
        this.stacks[name] = images;
        for (const image of new Set(images.map(item => item.image))) {
            this.results.set(refKey(image), await checkImage(image));
        }
    }

    /**
     * After an image was pulled: check it again
     * @param image Image reference
     */
    async recheckImage(image: string) {
        this.results.set(refKey(image), await checkImage(image));
    }

    /**
     * Images the list shows without a result (pulled since the last check):
     * check them in the background, once, if checks are on
     * @param images Image references
     */
    async checkMissing(images: string[]) {
        const todo = images.filter(image => !this.results.has(refKey(image)) && !this.missing.has(refKey(image)));
        if (todo.length === 0 || this.running || !(await imageCheckSettings()).enabled) {
            return;
        }
        for (const image of todo) {
            this.missing.add(refKey(image));
        }
        const tagLists = new Map<string, Promise<string[]>>();
        const worker = async () => {
            for (let image = todo.shift(); image; image = todo.shift()) {
                try {
                    this.results.set(refKey(image), await checkImage(image, tagLists));
                } finally {
                    this.missing.delete(refKey(image));
                }
            }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    }

    /**
     * The last result for an image
     * @param image Image reference, as compose or docker writes it
     * @returns Result, or undefined when it wasn't checked
     */
    resultFor(image: string): ImageResult | undefined {
        return this.results.get(refKey(image));
    }

    /** @returns The last results, by stack */
    report(): ImageUpdateReport {
        const stacks: Record<string, StackImage[]> = {};
        for (const [ name, images ] of Object.entries(this.stacks)) {
            stacks[name] = images.map(item => ({
                ...item,
                ...(this.results.get(refKey(item.image)) ?? { status: "unknown" as const }),
            }));
        }
        return {
            checkedAt: this.checkedAt,
            checking: this.running !== null,
            stacks,
        };
    }
}
