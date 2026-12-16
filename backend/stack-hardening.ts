/**
 * Hardening checks per stack (issue #89): the compose hints of
 * common/compose-hints.ts, worked out on this host for the stack list, so a
 * list can show and sort by each stack's security grade. Hints hidden for a
 * stack do not count. Whether a service runs as root is read from its image
 * (Config.User) when the compose file does not set `user:`.
 */
import fs from "fs";
import path from "path";
import childProcessAsync from "promisify-child-process";
import { parse as parseYAML } from "yaml";
import dotenv from "dotenv";
import { envsubstYAML } from "../common/compose-yaml";
import { composeHints, composeImages, securityGrade, severityCounts } from "../common/compose-hints";
import type { ComposeConfig, HintSeverity, SecurityGrade } from "../common/compose-hints";
import { hiddenHints } from "./compose-hints";
import type { Stack } from "./stack";

export interface StackSecurity {
    grade: SecurityGrade;
    counts: Record<Exclude<HintSeverity, "info">, number>;
}

/** How long an image's user is kept */
const USER_TTL = 5 * 60 * 1000;
const MAX_IMAGES = 500;

const userCache = new Map<string, { user: string | null; at: number }>();
const stackCache = new Map<string, { key: string; security: StackSecurity }>();

/**
 * The name docker lists an image under: a tag added when there is none, and
 * Docker Hub's default registry left out
 * @param ref Image reference as in the compose file
 * @returns Normalised reference
 */
export function normaliseRef(ref: string): string {
    let name = ref.trim().replace(/^docker\.io\//, "").replace(/^index\.docker\.io\//, "").replace(/^library\//, "");
    if (name.includes("@")) {
        return name;
    }
    const lastPart = name.slice(name.lastIndexOf("/") + 1);
    if (!lastPart.includes(":")) {
        name += ":latest";
    }
    return name;
}

/**
 * The user each image runs as, from `docker image inspect`. Images that are
 * not on this host are left out: their user is not known.
 * @param refs Image references as in the compose file
 * @returns Reference → user ("" means root by default)
 */
export async function imageUsers(refs: unknown): Promise<Record<string, string>> {
    const list = Array.isArray(refs) ? [ ...new Set(refs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0 && ref.length <= 500)) ].slice(0, MAX_IMAGES) : [];
    const now = Date.now();
    const missing = list.filter(ref => (userCache.get(ref)?.at ?? 0) < now - USER_TTL);
    if (missing.length > 0) {
        const wanted = [ ...new Set(missing.map(normaliseRef)) ];
        // Exits with an error when one of them is not here; the rest is still printed
        const res = await childProcessAsync.spawn("docker", [ "image", "inspect", ...wanted ], {
            encoding: "utf-8",
            maxBuffer: 64 * 1024 * 1024,
        }).catch((e: { stdout?: unknown }) => e);
        let images: { Id?: string; RepoTags?: string[]; RepoDigests?: string[]; Config?: { User?: string } }[] = [];
        try {
            const parsed = JSON.parse(String(res.stdout ?? "[]"));
            images = Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            // Unreadable: no user known
        }
        for (const ref of missing) {
            const norm = normaliseRef(ref);
            const image = images.find(i => i.Id === ref || i.RepoTags?.includes(norm) || i.RepoDigests?.includes(norm));
            userCache.set(ref, {
                user: image ? String(image.Config?.User ?? "") : null,
                at: now,
            });
        }
    }
    const users: Record<string, string> = {};
    for (const ref of list) {
        const user = userCache.get(ref)?.user;
        if (typeof user === "string") {
            users[ref] = user;
        }
    }
    return users;
}

/**
 * The compose file of a stack with its .env filled in, read from disk: a
 * stack from the cached list may still hold an older copy
 * @param stack Stack
 * @returns Config, or null when it cannot be read
 */
function stackConfig(stack: Stack): ComposeConfig | null {
    try {
        const yaml = fs.readFileSync(path.join(stack.path, stack.composeFileName), "utf-8");
        let env = "";
        try {
            env = fs.readFileSync(path.join(stack.path, ".env"), "utf-8");
        } catch (e) {
            // No .env
        }
        const config = parseYAML(envsubstYAML(yaml, dotenv.parse(env)));
        return config && typeof config === "object" ? config : null;
    } catch (e) {
        return null;
    }
}

/**
 * Grade and counts of a stack, kept until its files, its hidden hints or its
 * images' users change
 * @param stack Stack
 * @param config Its compose file with .env filled in
 * @param users Image reference → user, for all images of the stack
 * @returns Security
 */
async function gradeStack(stack: Stack, config: ComposeConfig, users: Record<string, string>): Promise<StackSecurity> {
    const hidden = await hiddenHints(stack.name).catch(() => [] as string[]);
    const key = JSON.stringify([ stack.filesVersion, hidden, users ]);
    const cached = stackCache.get(stack.name);
    if (cached?.key === key) {
        return cached.security;
    }
    const hints = composeHints(config, { imageUsers: users }).filter(hint => !hidden.includes(hint.id));
    const security = {
        grade: securityGrade(hints),
        counts: severityCounts(hints),
    };
    stackCache.set(stack.name, {
        key,
        security,
    });
    return security;
}

/**
 * Security of every stack in a list; one `docker image inspect` for all
 * @param stacks Stack name → stack
 * @returns Stack name → security, null for a stack without a readable compose file
 */
export async function stacksSecurity(stacks: Map<string, Stack>): Promise<Map<string, StackSecurity | null>> {
    const configs = new Map<string, { stack: Stack; config: ComposeConfig; images: string[] }>();
    for (const [ name, stack ] of stacks) {
        const config = stackConfig(stack);
        if (config) {
            configs.set(name, {
                stack,
                config,
                images: composeImages(config),
            });
        }
    }
    const users = await imageUsers([ ...configs.values() ].flatMap(c => c.images)).catch(() => ({} as Record<string, string>));

    const result = new Map<string, StackSecurity | null>();
    for (const name of stacks.keys()) {
        const entry = configs.get(name);
        if (!entry) {
            result.set(name, null);
            continue;
        }
        const own: Record<string, string> = {};
        for (const image of entry.images) {
            if (image in users) {
                own[image] = users[image];
            }
        }
        result.set(name, await gradeStack(entry.stack, entry.config, own).catch(() => null));
    }
    for (const name of stackCache.keys()) {
        if (!stacks.has(name)) {
            stackCache.delete(name);
        }
    }
    return result;
}
