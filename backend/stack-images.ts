/**
 * The images of a stack as Docker Compose reads them: with global.env, .env,
 * override files, include, extends and YAML anchors, like the deploy does.
 */
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { parse as parseYAML } from "yaml";
import { composeProjectName } from "../common/stack-name";
import { envsubstYAML } from "../common/compose-yaml";
import { effectiveCompose } from "./stack-files";
import type { Stack } from "./stack";

/** A service that names an image */
export interface ServiceImage {
    service: string;
    image: string;
}

/** What starting a service uses */
export interface StartImage extends ServiceImage {
    /** Has a build section, so the image can be made here */
    build: boolean;
    /** Named in the file; false when compose makes the name up for a built image */
    named: boolean;
    /** pull_policy, "" when not set */
    pullPolicy: string;
    /** platform, "" when not set */
    platform: string;
    /** Services compose starts along with this one */
    dependsOn: string[];
}

/** How long a reading for the lists is kept; what it depends on most is in the key */
const CACHE_MS = 60_000;
/** docker compose processes at a time, for hosts with many stacks */
const CONCURRENCY = 4;

const cache = new Map<string, { key: string; at: number; images: Promise<ServiceImage[]> }>();
let running = 0;
const waiting: (() => void)[] = [];

/**
 * The images compose starts a stack with, always read afresh
 * @param stack Stack
 * @param allProfiles Also the services of profiles that are off
 * @returns By service, or null when compose can't read the file
 */
export async function startImages(stack: Stack, allProfiles = false): Promise<StartImage[] | null> {
    const config = await effectiveCompose(stack.path, path.dirname(stack.path), allProfiles);
    if (!config) {
        return null;
    }
    const project = typeof config.name === "string" ? config.name : composeProjectName(stack.name);
    const services = config.services && typeof config.services === "object" ? config.services as Record<string, Record<string, unknown> | null> : {};
    const list: StartImage[] = [];
    for (const [ service, def ] of Object.entries(services)) {
        const named = typeof def?.image === "string" && def.image !== "";
        const build = !!def?.build;
        if (!def || (!named && !build)) {
            continue;
        }
        list.push({
            service,
            image: named ? String(def.image) : `${project}-${service}`,
            build,
            named,
            pullPolicy: typeof def.pull_policy === "string" ? def.pull_policy : "",
            platform: typeof def.platform === "string" ? def.platform : "",
            dependsOn: def.depends_on && typeof def.depends_on === "object" ? Object.keys(def.depends_on) : [],
        });
    }
    return list;
}

/**
 * The images a stack's services name, for update checks, scans and lists. A
 * file compose can't read right now is read the simple way, so its images
 * don't disappear from the lists.
 * @param stack Stack
 * @param allProfiles Also the services of profiles that are off
 * @returns Service and image
 */
export async function stackImages(stack: Stack, allProfiles = true): Promise<ServiceImage[]> {
    const list = await startImages(stack, allProfiles);
    if (!list) {
        return ownReading(stack.composeYAML, stack.composeENV);
    }
    return list.filter(item => item.named).map(({ service, image }) => ({
        service,
        image,
    }));
}

/**
 * The same for views that go through all stacks: kept for a minute, unless a
 * file in the stack's folder or global.env changed
 * @param stack Stack
 * @returns Service and image
 */
export function cachedStackImages(stack: Stack): Promise<ServiceImage[]> {
    const key = filesKey(stack);
    const known = cache.get(stack.path);
    if (known && known.key === key && Date.now() - known.at < CACHE_MS) {
        return known.images;
    }
    const images = limited(() => stackImages(stack));
    cache.set(stack.path, {
        key,
        at: Date.now(),
        images,
    });
    // A failure isn't kept
    images.catch(() => cache.delete(stack.path));
    return images;
}

/**
 * Run something when a slot is free
 * @param fn What to run
 * @returns Its result
 */
async function limited<T>(fn: () => Promise<T>): Promise<T> {
    while (running >= CONCURRENCY) {
        await new Promise<void>(resolve => waiting.push(resolve));
    }
    running++;
    try {
        return await fn();
    } finally {
        running--;
        waiting.shift()?.();
    }
}

/**
 * Changes when a file next to the compose file, or global.env, does
 * @param stack Stack
 * @returns Names, sizes and times
 */
function filesKey(stack: Stack): string {
    const parts: string[] = [];
    const add = (file: string) => {
        try {
            const stat = fs.statSync(file);
            if (stat.isFile()) {
                parts.push(`${file}:${stat.size}:${stat.mtimeMs}`);
            }
        } catch (e) {
            // Not there: that is part of the key too
        }
    };
    add(path.join(path.dirname(stack.path), "global.env"));
    try {
        for (const name of fs.readdirSync(stack.path).filter(name => /\.ya?ml$|env/i.test(name)).sort()) {
            add(path.join(stack.path, name));
        }
    } catch (e) {
        // No folder
    }
    return parts.join("|");
}

/**
 * Kontama's own reading: compose.yaml with .env only
 * @param composeYAML compose.yaml
 * @param composeENV .env
 * @returns Service and image, for services that name an image
 */
function ownReading(composeYAML: string, composeENV: string): ServiceImage[] {
    try {
        const env = dotenv.parse(composeENV ?? "");
        const config = parseYAML(envsubstYAML(composeYAML, env), { merge: true }) ?? {};
        const services = config.services && typeof config.services === "object" ? config.services : {};
        return Object.entries(services as Record<string, { image?: unknown } | null>)
            .filter(([ , service ]) => typeof service?.image === "string" && service.image !== "")
            .map(([ service, value ]) => ({
                service,
                image: String(value?.image),
            }));
    } catch (e) {
        return [];
    }
}
