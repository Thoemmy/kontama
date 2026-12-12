/** Images of a host as the agent event imageList returns them (backend/images.ts) */

export interface ImageUser {
    container: string;
    /** Compose project, "" for containers not made by compose */
    project: string;
    service: string;
    running: boolean;
}

export interface ImageInfo {
    /** sha256:… */
    id: string;
    /** repo:tag names; empty for a dangling image */
    tags: string[];
    /** Its repository is pinned: "Remove all unused" and the cleanup job keep it */
    pinned?: boolean;
    repository: string;
    sizeBytes: number;
    /** ISO time */
    createdAt: string;
    users: ImageUser[];
    dangling: boolean;
    /** A newer image or a newer version (same major) is out for one of its tags */
    update: boolean;
    /** The update check of its most telling tag; null before a check */
    updateInfo: ImageUpdateInfo | null;
}

/** An image tag's update check (backend/image-updates.ts) */
export interface ImageUpdateInfo {
    /** The tag this is for, repo:tag */
    ref: string;
    status: "update" | "current" | "unknown" | "error";
    reason?: string;
    needsLogin?: boolean;
    /** A newer version in the same major version, e.g. 1.6.0 for 1.5.0 */
    newerTag?: string;
    /** The newest tag of a later major version */
    newerMajor?: string;
}

/**
 * An image reference with another tag
 * @param ref repo:tag, as written (nginx:1.5, ghcr.io/x/y:2)
 * @param tag New tag
 * @returns repo:newtag
 */
export function withTag(ref: string, tag: string): string {
    const name = ref.split("@")[0];
    const colon = name.lastIndexOf(":");
    return (colon > name.lastIndexOf("/") ? name.slice(0, colon) : name) + ":" + tag;
}

/**
 * The tag of an image reference
 * @param ref repo:tag
 * @returns Tag, latest when none is written
 */
export function tagOf(ref: string): string {
    const name = ref.split("@")[0];
    const colon = name.lastIndexOf(":");
    return colon > name.lastIndexOf("/") ? name.slice(colon + 1) : "latest";
}

/**
 * Image references in one spelling, so compose's "nginx" and docker's
 * "docker.io/library/nginx:latest" compare equal (as backend/images.ts)
 * @param ref Image reference
 * @returns e.g. nginx:latest
 */
export function normalizeRef(ref: string): string {
    let name = ref.trim().split("@")[0];
    name = name.replace(/^(index\.)?docker\.io\//, "").replace(/^library\//, "");
    if (!name.slice(name.lastIndexOf("/") + 1).includes(":")) {
        name += ":latest";
    }
    return name;
}

/**
 * The name an image goes by: its first tag, or its short ID
 * @param image Image
 * @returns Name
 */
export function displayName(image: ImageInfo): string {
    return image.tags[0] ?? shortId(image.id);
}

/**
 * The 12 characters docker shows of an image ID
 * @param id sha256:…
 * @returns Short ID
 */
export function shortId(id: string): string {
    return id.replace("sha256:", "").slice(0, 12);
}

/**
 * Link to an image's page
 * @param id Image ID
 * @param endpoint Host, "" for this one
 * @param tab Tab to open
 * @returns Route
 */
export function imageLink(id: string, endpoint: string, tab?: string): { path: string; query: Record<string, string> } {
    const query: Record<string, string> = {};
    if (endpoint) {
        query.host = endpoint;
    }
    if (tab) {
        query.tab = tab;
    }
    return { path: `/images/${encodeURIComponent(id)}`,
        query };
}

/** One layer of an image (backend/images.ts) */
export interface ImageLayer {
    id: string;
    createdBy: string;
    createdAt: string;
    sizeBytes: number;
    comment: string;
    /** DiffID of the file layer this step made, "" when none or unknown */
    diffId: string;
}

/** Everything about one image, as the agent event imageDetails returns it */
export interface ImageDetails {
    id: string;
    tags: string[];
    digests: string[];
    createdAt: string;
    architecture: string;
    os: string;
    variant: string;
    sizeBytes: number;
    author: string;
    entrypoint: string[];
    cmd: string[];
    workingDir: string;
    user: string;
    env: string[];
    ports: string[];
    volumes: string[];
    labels: Record<string, string>;
    layers: ImageLayer[];
    layerCount: number;
    users: ImageUser[];
    update: boolean;
    updateInfo: ImageUpdateInfo | null;
}

/** What an image says about itself in its OCI labels (org.opencontainers.image.*) */
export interface OciInfo {
    title: string;
    description: string;
    version: string;
    /** Link to the source repository, only http(s) */
    source: string;
    /** Release notes of the source repository, GitHub and GitLab only */
    releases: string;
    revision: string;
    license: string;
    vendor: string;
    /** The image it was built on */
    base: string;
}

/**
 * Read the OCI labels of an image
 * @param labels The image's labels
 * @returns What it says; "" for each label it doesn't set
 */
export function ociInfo(labels: Record<string, string>): OciInfo {
    const get = (key: string) => (labels[`org.opencontainers.image.${key}`] ?? "").trim();
    let source = get("source") || get("url");
    if (!/^https?:\/\//i.test(source)) {
        source = "";
    }
    source = source.replace(/\.git$/, "").replace(/\/+$/, "");
    const forge = /^https:\/\/(github\.com|gitlab\.com)\/[^/]+\/[^/]+$/i.test(source);
    return {
        title: get("title"),
        description: get("description"),
        version: get("version"),
        source,
        releases: forge ? `${source}/releases` : "",
        revision: get("revision"),
        license: get("licenses"),
        vendor: get("vendor"),
        base: get("base.name"),
    };
}

/**
 * The repository of an image reference, without the tag
 * @param ref repo:tag
 * @returns repo
 */
export function repoOf(ref: string): string {
    const name = ref.split("@")[0];
    const colon = name.lastIndexOf(":");
    return colon > name.lastIndexOf("/") ? name.slice(0, colon) : name;
}

/**
 * An update check in sentences: a newer version, a new image for the tag,
 * up to date, or why it can't be told; and a later major version
 * @param info The check
 * @param t vue-i18n's t
 * @returns One sentence each
 */
export function updateDetail(info: ImageUpdateInfo, t: (key: string, args?: unknown[]) => string): string[] {
    const lines: string[] = [];
    const tag = tagOf(info.ref);
    if (info.newerTag) {
        lines.push(t("updNewerDetail", [ info.newerTag, tag ]));
    }
    if (info.status === "update") {
        lines.push(t("updNewImageDetail", [ tag ]));
    } else if (info.status === "current" && !info.newerTag) {
        lines.push(t("updCurrentDetail", [ tag ]));
    } else if (info.status === "unknown") {
        lines.push(info.reason?.includes("pinned") ? t("updPinnedDetail") : t("updLocalDetail"));
    } else if (info.status === "error") {
        lines.push(info.needsLogin ? t("updNeedsLoginDetail", [ info.reason ?? "" ]) : t("updErrorDetail", [ info.reason ?? "" ]));
    }
    if (info.newerMajor) {
        lines.push(t("updMajorDetail", [ info.newerMajor ]));
    }
    return lines;
}

/** One vulnerability of an update comparison (backend/update-compare.ts) */
export interface CompareFinding {
    id: string;
    severity: "critical" | "high" | "medium" | "low" | "unknown";
    pkg: string;
    title: string;
    url: string;
    cvss: number;
}

export interface UpdateCompare {
    /** The newer image, repo:tag */
    target: string;
    digest: string;
    comparedAt: string;
    fixed: CompareFinding[];
    added: CompareFinding[];
    fixedCounts: Record<CompareFinding["severity"], number>;
    addedCounts: Record<CompareFinding["severity"], number>;
    currentTotal: number;
    nextTotal: number;
    downloadBytes: number | null;
    totalBytes: number | null;
}

export interface CompareState {
    running: boolean;
    error: string;
    target: string | null;
    result: UpdateCompare | null;
}

/**
 * Whether a tag is a version (1.5.0, v3, 17-alpine), as backend/image-updates.ts reads them
 * @param tag Tag
 * @returns false for tags like latest, stable or alpine
 */
export function isVersionTag(tag: string): boolean {
    return /^(v?)(\d+(?:\.\d+){0,3})((?:[-_][0-9A-Za-z][\w.-]*)?)$/.test(tag);
}
