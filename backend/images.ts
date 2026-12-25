/**
 * The images of this host for the Images page: size, age, which containers
 * use them, and whether a newer one is out (from the image update checker),
 * and removing unused ones.
 */
import childProcessAsync from "promisify-child-process";
import { stackNamer } from "./stack-names";
import { log } from "./log";
import { parseBytes } from "./stack-details";
import { ImageResult, ImageUpdateChecker } from "./image-updates";
import { ValidationError } from "./util-server";

export interface ImageUser {
    /** Container name */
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
    /** Repository without tag, for dangling ones the repository it had or "" */
    repository: string;
    sizeBytes: number;
    /** ISO time */
    createdAt: string;
    users: ImageUser[];
    dangling: boolean;
    /** A newer image or version is out for one of its tags */
    update: boolean;
    /** The update check of its most telling tag; null before a check */
    updateInfo: ImageUpdateInfo | null;
}

export interface ImageUpdateInfo extends ImageResult {
    /** The tag this result is for */
    ref: string;
}

export interface ImageList {
    images: ImageInfo[];
    /** When the update checker last ran, null before the first check */
    checkedAt: string | null;
    /** The containers could not be read, so "unused" means nothing */
    usersUnknown?: boolean;
}

/**
 * An image reference in one spelling, so compose's "nginx" and docker's
 * "docker.io/library/nginx:latest" compare equal
 * @param ref Image reference
 * @returns e.g. "nginx:latest"
 */
export function normalizeRef(ref: string): string {
    let name = ref.trim().split("@")[0];
    name = name.replace(/^docker\.io\//, "").replace(/^index\.docker\.io\//, "").replace(/^library\//, "");
    const lastSlash = name.lastIndexOf("/");
    if (!name.slice(lastSlash + 1).includes(":")) {
        name += ":latest";
    }
    return name;
}

/**
 * Run a docker command and read its output as JSON lines
 * @param args Arguments
 * @returns Parsed lines
 */
async function dockerJSONLines(args: string[]): Promise<Record<string, unknown>[]> {
    const res = await childProcessAsync.spawn("docker", args, {
        encoding: "utf-8",
        maxBuffer: 32 * 1024 * 1024,
    });
    const result: Record<string, unknown>[] = [];
    for (const line of (res.stdout?.toString() ?? "").split("\n")) {
        if (line.trim() === "") {
            continue;
        }
        try {
            result.push(JSON.parse(line));
        } catch (e) {
            // Not JSON
        }
    }
    return result;
}

/**
 * Which image each container uses, by image ID
 * @returns Users per image ID
 */
export async function usersByImage(): Promise<Map<string, ImageUser[]>> {
    const users = new Map<string, ImageUser[]>();
    const ids = await childProcessAsync.spawn("docker", [ "ps", "-a", "-q", "--no-trunc" ], {
        encoding: "utf-8",
    });
    const idList = (ids.stdout?.toString() ?? "").split("\n").map(id => id.trim()).filter(id => id !== "");
    if (idList.length === 0) {
        return users;
    }
    // A container removed since "ps" (a redeploy, Kontama's own --rm tool
    // containers) makes inspect fail for that one ID; it still prints the
    // others, so read what it printed instead of losing every user
    const res = await childProcessAsync.spawn("docker", [ "inspect", ...idList ], {
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
    }).catch((e: { stdout?: unknown }) => e);
    const printed = String(res.stdout ?? "").trim();
    const list = printed ? JSON.parse(printed) : null;
    if (!Array.isArray(list)) {
        throw new Error("docker inspect printed no container list" + (res instanceof Error ? ": " + res.message : ""));
    }
    const stackNameOf = stackNamer();
    for (const obj of list) {
        const image = String(obj.Image ?? "");
        if (!image) {
            continue;
        }
        const labels = obj.Config?.Labels ?? {};
        const entry = users.get(image) ?? [];
        entry.push({
            container: String(obj.Name ?? "").replace(/^\//, ""),
            project: stackNameOf(String(labels["com.docker.compose.project"] ?? "")),
            service: String(labels["com.docker.compose.service"] ?? ""),
            running: obj.State?.Running === true,
        });
        users.set(image, entry);
    }
    return users;
}

/**
 * Whether a check result offers something newer: a new image for the tag, or
 * a newer version in the same major version
 * @param result Check result
 * @returns True when there is an update
 */
function hasUpdate(result: ImageResult | null | undefined): boolean {
    return result?.status === "update" || Boolean(result?.newerTag);
}

/**
 * The update state of an image with several tags: the first tag with an
 * update, else one with a later major version, else the first checked one
 * @param tags repo:tag names
 * @returns Result with its tag, or null when none was checked
 */
function updateInfoOf(tags: string[]): ImageUpdateInfo | null {
    const checker = ImageUpdateChecker.instance;
    if (!checker) {
        return null;
    }
    const results = tags
        .map(ref => ({ ref,
            ...checker.resultFor(ref) }))
        .filter((item): item is ImageUpdateInfo => "status" in item && item.status !== undefined);
    return results.find(hasUpdate) ?? results.find(item => item.newerMajor) ?? results[0] ?? null;
}

/**
 * All images of this host
 * @returns Images, newest first
 */
export async function listImages(): Promise<ImageList> {
    const [ lines, users ] = await Promise.all([
        dockerJSONLines([ "image", "ls", "--no-trunc", "--format", "json" ]),
        usersByImage().catch((e) => {
            log.warn("images", "Could not read the containers: " + (e instanceof Error ? e.message : e));
            return null;
        }),
    ]);
    // docker image ls prints one line per tag: merge them per image ID
    const byId = new Map<string, ImageInfo>();
    for (const line of lines) {
        const id = String(line.ID ?? "");
        if (!id) {
            continue;
        }
        const repository = String(line.Repository ?? "");
        const tag = String(line.Tag ?? "");
        let image = byId.get(id);
        if (!image) {
            image = {
                id,
                tags: [],
                repository: repository === "<none>" ? "" : repository,
                sizeBytes: parseBytes(String(line.Size ?? "")),
                createdAt: dockerTime(String(line.CreatedAt ?? "")),
                users: users?.get(id) ?? [],
                dangling: false,
                update: false,
                updateInfo: null,
            };
            byId.set(id, image);
        }
        if (repository !== "<none>" && tag !== "<none>") {
            const name = `${repository}:${tag}`;
            image.tags.push(name);
        }
    }
    const images = [ ...byId.values() ];
    for (const image of images) {
        image.dangling = image.tags.length === 0;
        image.tags.sort();
        image.updateInfo = updateInfoOf(image.tags);
        image.update = hasUpdate(image.updateInfo);
    }
    images.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    // Pulled since the last check: check those in the background
    const unchecked = images.filter(image => !image.updateInfo).flatMap(image => image.tags);
    if (unchecked.length > 0) {
        ImageUpdateChecker.instance?.checkMissing(unchecked)
            .catch(e => log.warn("imageUpdates", e));
    }
    return {
        images,
        checkedAt: ImageUpdateChecker.instance?.report().checkedAt ?? null,
        ...(users ? {} : { usersUnknown: true }),
    };
}

/**
 * docker image ls's time ("2024-05-01 10:00:00 +0200 CEST") as ISO
 * @param text Time
 * @returns ISO time, "" when unreadable
 */
export function dockerTime(text: string): string {
    const match = text.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)/);
    if (!match) {
        return "";
    }
    return realTime(`${match[1]}T${match[2]}${match[3]}:${match[4]}`);
}

/**
 * A creation time as ISO, or "" when the image didn't record a real one.
 * Reproducible builds (ko, distroless, Nix, …) set it to the zero time
 * (0001-01-01 or 1970-01-01), which would read as "2025 years ago".
 * @param text Any date docker prints or Created from docker image inspect
 * @returns ISO time or ""
 */
export function realTime(text: string): string {
    const date = new Date(text);
    if (isNaN(date.getTime()) || date.getUTCFullYear() < 1980) {
        return "";
    }
    return date.toISOString();
}

/**
 * The space docker says a command freed ("Total reclaimed space: 1.2GB")
 * @param output Output of docker image prune / rm
 * @returns Bytes, 0 when it doesn't say
 */
export function reclaimedBytes(output: string): number {
    const match = output.match(/Total reclaimed space:\s*([\d.]+\s*[a-z]+)/i);
    return match ? parseBytes(match[1].replace(/\s+/g, "")) : 0;
}

/**
 * Error text of a failed docker command
 * @param e Error from childProcessAsync
 * @returns Message
 */
function dockerError(e: unknown): string {
    const stderr = (e as { stderr?: unknown })?.stderr;
    const text = stderr ? stderr.toString().trim() : (e instanceof Error ? e.message : String(e));
    return text.replace(/^Error response from daemon:\s*/i, "");
}

/**
 * Remove one image. Without force: docker refuses an image a container
 * still uses, stopped ones included.
 * @param ref Image ID, or repo:tag to remove one tag of an image with several
 * @returns Docker's output
 */
export async function removeImage(ref: string): Promise<string> {
    if (!/^[\w.\-/:@]+$/.test(ref) || ref.startsWith("-")) {
        throw new ValidationError("Invalid image reference");
    }
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "rm", ref ], {
            encoding: "utf-8",
        });
        return res.stdout?.toString() ?? "";
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
}

/**
 * Pull an image (a new image for its tag, or a newer version tag), then
 * check it again so the Images page shows the new state
 * @param ref repo:tag
 * @returns docker pull's last line
 */
export async function pullImage(ref: string): Promise<string> {
    if (!/^[\w.\-/:]+$/.test(ref) || ref.startsWith("-") || ref.length > 255) {
        throw new ValidationError("Invalid image reference");
    }
    let out: string;
    try {
        const res = await childProcessAsync.spawn("docker", [ "pull", "--quiet", ref ], {
            encoding: "utf-8",
            timeout: 30 * 60 * 1000,
        });
        out = res.stdout?.toString().trim().split("\n").pop() ?? "";
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
    await ImageUpdateChecker.instance?.recheckImage(ref).catch(e => log.warn("images", `Recheck of ${ref} failed: ${e}`));
    return out;
}

/**
 * Remove dangling images (no tag, no container). "All unused" goes through
 * removableImages() in jobs.ts, which keeps pinned images.
 * @returns Bytes freed
 */
export async function pruneDanglingImages(): Promise<number> {
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "prune", "-f" ], {
            encoding: "utf-8",
        });
        return reclaimedBytes(res.stdout?.toString() ?? "");
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
}

/** One layer of an image, from docker image history */
export interface ImageLayer {
    /** Layer image ID, "<missing>" for layers built elsewhere */
    id: string;
    /** The Dockerfile step that made it */
    createdBy: string;
    /** ISO time */
    createdAt: string;
    sizeBytes: number;
    comment: string;
    /** DiffID of the file layer this step made (as in Trivy's findings), "" for steps without files or when unknown */
    diffId: string;
}

export interface ImageDetails {
    id: string;
    tags: string[];
    /** repo@sha256:… of the registry it came from */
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
    /** Base first */
    layers: ImageLayer[];
    /** Filesystem layers (RootFS) */
    layerCount: number;
    users: ImageUser[];
    update: boolean;
    updateInfo: ImageUpdateInfo | null;
}

/**
 * A Dockerfile step as docker history shows it, without the shell noise
 * @param text CreatedBy
 * @returns Step
 */
export function cleanStep(text: string): string {
    return text
        .replace(/^\/bin\/sh -c #\(nop\)\s*/, "")
        .replace(/^\/bin\/sh -c\s+/, "RUN ")
        .replace(/^\|\d+ (?:[^\s=]+=\S* )+\/bin\/sh -c\s+/, "RUN ")
        .trim();
}

/** Steps that only change the config and make no file layer (WORKDIR sometimes does) */
const CONFIG_ONLY = new Set([ "ENV", "CMD", "ENTRYPOINT", "LABEL", "EXPOSE", "USER", "ARG", "VOLUME", "STOPSIGNAL", "HEALTHCHECK", "SHELL", "ONBUILD", "MAINTAINER" ]);

/**
 * Which build steps made the image's file layers. docker image history
 * doesn't say, so this guesses from the steps and keeps the guess only
 * when it gives exactly as many layers as the image has.
 * @param steps Build steps, base first: cleaned step and size
 * @param diffIds The image's layers, base first (RootFS.Layers)
 * @returns DiffID per step, "" for steps without one (all "" when no guess fits)
 */
export function layerDiffIds(steps: { createdBy: string; sizeBytes: number }[], diffIds: string[]): string[] {
    const word = (step: string) => step.split(/\s/, 1)[0].toUpperCase();
    const guesses = [
        // Every step but config-only ones and unknown empty ones
        steps.map(s => !CONFIG_ONLY.has(word(s.createdBy)) && word(s.createdBy) !== "WORKDIR" && (s.createdBy !== "" || s.sizeBytes > 0)),
        // ... with WORKDIR
        steps.map(s => !CONFIG_ONLY.has(word(s.createdBy)) && (s.createdBy !== "" || s.sizeBytes > 0)),
        // Only steps with files
        steps.map(s => s.sizeBytes > 0),
    ];
    const fit = guesses.find(guess => guess.filter(Boolean).length === diffIds.length);
    if (!fit || diffIds.length === 0) {
        return steps.map(() => "");
    }
    let next = 0;
    return fit.map(made => made ? diffIds[next++] : "");
}

/**
 * Everything about one image: config, layers, containers using it
 * @param id Image ID or name
 * @returns Details
 */
export async function imageDetails(id: string): Promise<ImageDetails> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(id) || id.length > 512) {
        throw new ValidationError("Not an image ID");
    }
    let inspect: Record<string, unknown>[];
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "inspect", id ], {
            encoding: "utf-8",
            maxBuffer: 32 * 1024 * 1024,
        });
        inspect = JSON.parse(res.stdout?.toString() || "[]");
    } catch (e) {
        inspect = [];
    }
    const obj = Array.isArray(inspect) ? inspect[0] : undefined;
    if (!obj) {
        throw new ValidationError("imageNotFound");
    }
    const imageId = String(obj.Id ?? id);
    const [ history, users ] = await Promise.all([
        dockerJSONLines([ "image", "history", "--no-trunc", "--format", "json", imageId ]).catch(() => []),
        usersByImage().catch(() => new Map<string, ImageUser[]>()),
    ]);
    const config = (obj.Config ?? {}) as Record<string, unknown>;
    const strings = (value: unknown) => Array.isArray(value) ? value.map(String) : [];
    const keys = (value: unknown) => value && typeof value === "object" ? Object.keys(value).sort() : [];
    const tags = strings(obj.RepoTags).sort();
    const diffIds = strings((obj.RootFS as { Layers?: unknown } | undefined)?.Layers);
    const layers = history.map(line => ({
        id: String(line.ID ?? ""),
        createdBy: cleanStep(String(line.CreatedBy ?? "")),
        createdAt: dockerTime(String(line.CreatedAt ?? "")),
        sizeBytes: parseBytes(String(line.Size ?? "")),
        comment: String(line.Comment ?? ""),
        diffId: "",
    })).reverse();
    layerDiffIds(layers, diffIds).forEach((diffId, i) => {
        layers[i].diffId = diffId;
    });
    return {
        id: imageId,
        tags,
        digests: strings(obj.RepoDigests),
        createdAt: realTime(String(obj.Created ?? "")),
        architecture: String(obj.Architecture ?? ""),
        os: String(obj.Os ?? ""),
        variant: String(obj.Variant ?? ""),
        sizeBytes: Number(obj.Size ?? 0),
        author: String(obj.Author ?? ""),
        entrypoint: strings(config.Entrypoint),
        cmd: strings(config.Cmd),
        workingDir: String(config.WorkingDir ?? ""),
        user: String(config.User ?? ""),
        env: strings(config.Env),
        ports: keys(config.ExposedPorts),
        volumes: keys(config.Volumes),
        labels: Object.fromEntries(Object.entries((config.Labels ?? {}) as Record<string, unknown>).map(([ k, v ]) => [ k, String(v) ])),
        layers,
        layerCount: diffIds.length,
        users: users.get(imageId) ?? [],
        update: hasUpdate(updateInfoOf(tags)),
        updateInfo: updateInfoOf(tags),
    };
}
