/**
 * The files of a stack for its Files tab: the stack's folder, one level at
 * a time, and the host folders its compose file mounts from elsewhere.
 * Each entry says whether the compose file mounts or uses it, whether a
 * container mounts it now, and whether it is a leftover the compose file
 * no longer uses. Leftovers and other unused entries in the stack's folder
 * can be deleted; nothing outside it can.
 */
import fs from "fs";
import fsAsync from "fs/promises";
import os from "os";
import path from "path";
import yaml from "yaml";
import dotenv from "dotenv";
import childProcessAsync from "promisify-child-process";
import { KontamaServer } from "./kontama-server";
import { Stack } from "./stack";
import { TOOL_LABEL } from "./tool-container";
import { ValidationError } from "./util-server";
import { listVolumes, mountsOfContainers, MountStatus, MountUser } from "./volumes";
import { log } from "./log";
import { HELPER_IMAGE } from "./volume-backups";
import { composeProjectName, isStackName } from "../common/stack-name";

/** A bind mount of the compose file */
export interface ComposeMount {
    service: string;
    /** Absolute host path */
    source: string;
    /** Path in the container */
    target: string;
    readOnly: boolean;
}

export interface FileEntry {
    name: string;
    /** Relative to the listed root, with / */
    path: string;
    type: "dir" | "file" | "link";
    /** Bytes; -1 when unknown (not measured in time) */
    sizeBytes: number;
    /** ISO time */
    modifiedAt: string;
    /** The compose file mounts exactly this */
    mounts: ComposeMount[];
    /** The compose file mounts something inside it */
    containsMounts: boolean;
    /** The compose file uses it otherwise: compose file, .env, build context, env_file, configs, secrets */
    used: string;
    /** Containers that mount it, or something inside it, now (also stopped ones) */
    mountedBy: MountUser[];
    /** A folder the compose file doesn't use at all */
    leftover: boolean;
    /** Can be deleted from the Files tab */
    deletable: boolean;
}

export interface FileListing {
    /** Absolute path of the listed folder */
    root: string;
    entries: FileEntry[];
    /** Entries inside a mounted folder: the container's data */
    insideMount: boolean;
    /** Docker Compose couldn't read the compose file: nothing is offered for deletion */
    usageUnknown?: boolean;
}

export interface ExternalMount extends ComposeMount {
    /** Kontama can see the path (it may run in a container that doesn't) */
    visible: boolean;
    type: "dir" | "file" | "missing";
}

/** A named volume of the stack, as compose declares it and Docker has it */
export interface StackVolume {
    /** Key in the compose file */
    key: string;
    /** Docker's name for it */
    name: string;
    external: boolean;
    /** Docker has it; false until the stack is deployed */
    exists: boolean;
    sizeBytes: number;
    status: MountStatus | "missing";
    backups: number;
    lastBackup: string | null;
    mounts: { service: string; target: string; readOnly: boolean }[];
}

const MAX_ENTRIES = 1000;

/**
 * Whether a path is the other path or inside it
 * @param child Absolute path
 * @param parent Absolute path
 * @returns Inside
 */
function isInside(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Folder of a stack
 * @param server Server
 * @param stackName Stack
 * @returns Absolute path
 */
function stackDir(server: KontamaServer, stackName: unknown): string {
    if (!isStackName(stackName)) {
        throw new ValidationError("Invalid stack name");
    }
    const dir = path.join(server.stacksDir, stackName);
    if (!fs.existsSync(dir)) {
        throw new ValidationError("Stack not found");
    }
    return dir;
}

/**
 * The compose file of a stack, parsed, with its .env for ${VARIABLES}
 * @param dir Stack folder
 * @returns Compose file name, config, variables
 */
async function readCompose(dir: string): Promise<{ file: string; config: Record<string, unknown>; env: Record<string, string> }> {
    const names = [ "compose.yaml", "docker-compose.yaml", "docker-compose.yml", "compose.yml" ];
    const file = names.find(name => fs.existsSync(path.join(dir, name))) ?? "compose.yaml";
    let config: Record<string, unknown> = {};
    let env: Record<string, string> = {};
    try {
        config = yaml.parse(await fsAsync.readFile(path.join(dir, file), "utf-8")) ?? {};
    } catch (e) {
        // No compose file, or not valid: nothing is mounted
    }
    try {
        env = dotenv.parse(await fsAsync.readFile(path.join(dir, ".env"), "utf-8"));
    } catch (e) {
        // No .env
    }
    return {
        file,
        config: typeof config === "object" && config ? config : {},
        env,
    };
}

/**
 * Fill in ${VAR}, ${VAR:-default} and $VAR from .env
 * @param text Text
 * @param env Variables
 * @returns Text, or null when a variable has no value
 */
function interpolate(text: string, env: Record<string, string>): string | null {
    let missing = false;
    const result = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_all, braced, fallback, bare) => {
        const name = braced ?? bare;
        const value = env[name] ?? process.env[name];
        if (value !== undefined && value !== "") {
            return value;
        }
        if (fallback !== undefined) {
            return fallback;
        }
        missing = true;
        return "";
    });
    return missing ? null : result;
}

/**
 * A host path of the compose file as an absolute path
 * @param source Path as written
 * @param dir Stack folder
 * @param env Variables
 * @returns Absolute path, null if it can't be known
 */
function hostPath(source: string, dir: string, env: Record<string, string>): string | null {
    const value = interpolate(source, env);
    if (!value) {
        return null;
    }
    if (value.startsWith("~")) {
        return path.join(os.homedir(), value.slice(1));
    }
    return path.resolve(dir, value);
}

/**
 * What the compose file mounts from the host, and the other paths it uses,
 * as Kontama reads the file itself: only compose.yaml and .env, so a path
 * that comes from global.env, an override file, include or extends is
 * missed. Docker's own reading (effectiveCompose) is added to it.
 * @param dir Stack folder
 * @returns Mounts, and used paths with what uses them
 */
async function ownComposePaths(dir: string): Promise<{ mounts: ComposeMount[]; used: Map<string, string> }> {
    const { file, config, env } = await readCompose(dir);
    const mounts: ComposeMount[] = [];
    const used = new Map<string, string>([
        [ path.join(dir, file), "compose" ],
        [ path.join(dir, ".env"), "env" ],
    ]);
    const use = (value: unknown, what: string) => {
        if (typeof value === "string") {
            const abs = hostPath(value, dir, env);
            if (abs && !used.has(abs)) {
                used.set(abs, what);
            }
        }
    };

    const services = (config.services ?? {}) as Record<string, Record<string, unknown>>;
    for (const [ service, def ] of Object.entries(typeof services === "object" ? services : {})) {
        if (!def || typeof def !== "object") {
            continue;
        }
        for (const entry of Array.isArray(def.volumes) ? def.volumes : []) {
            let source = "";
            let target = "";
            let readOnly = false;
            if (typeof entry === "string") {
                const parts = entry.split(":");
                if (parts.length > 1 && /^[a-zA-Z]$/.test(parts[0]) && /^[\\/]/.test(parts[1])) {
                    parts.splice(0, 2, parts[0] + ":" + parts[1]);
                }
                if (parts.length < 2) {
                    continue;
                }
                [ source, target ] = parts;
                readOnly = parts.slice(2).join(":").split(",").includes("ro");
                if (!/^[/.~$]/.test(source)) {
                    // Named volume
                    continue;
                }
            } else if (entry && typeof entry === "object" && entry.type === "bind") {
                source = String(entry.source ?? "");
                target = String(entry.target ?? "");
                readOnly = entry.read_only === true;
            } else {
                continue;
            }
            const abs = hostPath(source, dir, env);
            if (abs) {
                mounts.push({
                    service,
                    source: abs,
                    target,
                    readOnly,
                });
            }
        }
        const build = def.build;
        use(typeof build === "object" && build ? (build as Record<string, unknown>).context : build, "build");
        for (const envFile of Array.isArray(def.env_file) ? def.env_file : [ def.env_file ]) {
            use(typeof envFile === "object" && envFile ? (envFile as Record<string, unknown>).path : envFile, "env_file");
        }
    }
    for (const section of [ "configs", "secrets" ]) {
        const defs = (config[section] ?? {}) as Record<string, Record<string, unknown>>;
        for (const def of Object.values(typeof defs === "object" ? defs : {})) {
            use(def?.file, section);
        }
    }
    // Files the compose file pulls in, and the override files compose reads by itself
    for (const item of Array.isArray(config.include) ? config.include : []) {
        const paths = typeof item === "object" && item ? (item as Record<string, unknown>).path : item;
        for (const one of Array.isArray(paths) ? paths : [ paths ]) {
            use(one, "compose");
        }
    }
    for (const name of [ "compose.override.yaml", "compose.override.yml", "docker-compose.override.yaml", "docker-compose.override.yml" ]) {
        use(name, "compose");
    }
    return {
        mounts,
        used,
    };
}

/**
 * The compose file as Docker Compose reads it, with the same --env-file
 * options Kontama starts the stack with: variables from global.env and
 * .env filled in, override files, include and extends merged, ~ and
 * relative paths made absolute
 * @param dir Stack folder
 * @param stacksDir Stacks folder, where global.env is
 * @param allProfiles Also the services of profiles that are off
 * @returns The merged config, null when compose can't read it
 */
export async function effectiveCompose(dir: string, stacksDir: string, allProfiles = false): Promise<Record<string, unknown> | null> {
    const args = [ "compose" ];
    if (allProfiles) {
        args.push("--profile", "*");
    }
    if (fs.existsSync(path.join(stacksDir, "global.env"))) {
        args.push("--env-file", "../global.env");
        if (fs.existsSync(path.join(dir, ".env"))) {
            args.push("--env-file", "./.env");
        }
    }
    args.push("config", "--format", "json");
    try {
        const res = await childProcessAsync.spawn("docker", args, {
            cwd: dir,
            encoding: "utf-8",
            timeout: 15_000,
            maxBuffer: 16 * 1024 * 1024,
        });
        const config = JSON.parse(res.stdout?.toString() ?? "");
        return config && typeof config === "object" ? config : null;
    } catch (e) {
        log.debug("stackFiles", `docker compose config failed in ${dir}: ${(e as { stderr?: unknown })?.stderr ?? e}`);
        return null;
    }
}

/**
 * The compose project of a stack, as its containers and volumes are labelled:
 * the name the compose file or COMPOSE_PROJECT_NAME sets, else the one
 * compose makes from the folder
 * @param stacksDir Stacks folder
 * @param name Stack name
 * @returns Compose project
 */
export async function projectOfStack(stacksDir: string, name: string): Promise<string> {
    const config = isStackName(name) ? await effectiveCompose(path.join(stacksDir, name), stacksDir) : null;
    return typeof config?.name === "string" && config.name ? config.name : composeProjectName(name);
}

/**
 * What the compose file mounts from the host, and the other paths it uses:
 * Docker Compose's reading of it together with Kontama's own. When compose
 * can't read the file, `known` is false: then no folder may be offered for
 * deletion, as one used only through global.env, an override file, include
 * or extends would look unused.
 * @param dir Stack folder
 * @param stacksDir Stacks folder
 * @returns Mounts, used paths with what uses them, and whether compose read the file
 */
async function composePaths(dir: string, stacksDir: string): Promise<{ mounts: ComposeMount[]; used: Map<string, string>; known: boolean }> {
    const [ own, config ] = await Promise.all([ ownComposePaths(dir), effectiveCompose(dir, stacksDir) ]);
    const { mounts, used } = own;
    if (!config) {
        return { mounts,
            used,
            known: false };
    }
    const use = (value: unknown, what: string) => {
        if (typeof value === "string" && path.isAbsolute(value) && !used.has(value)) {
            used.set(value, what);
        }
    };
    const services = (config.services && typeof config.services === "object" ? config.services : {}) as Record<string, Record<string, unknown>>;
    for (const [ service, def ] of Object.entries(services)) {
        if (!def || typeof def !== "object") {
            continue;
        }
        for (const entry of Array.isArray(def.volumes) ? def.volumes : []) {
            if (!entry || typeof entry !== "object" || entry.type !== "bind" || typeof entry.source !== "string" || !path.isAbsolute(entry.source)) {
                continue;
            }
            const mount = { service,
                source: path.normalize(entry.source),
                target: String(entry.target ?? ""),
                readOnly: entry.read_only === true };
            if (!mounts.some(m => m.service === mount.service && m.source === mount.source && m.target === mount.target)) {
                mounts.push(mount);
            }
        }
        const build = def.build;
        use(typeof build === "object" && build ? (build as Record<string, unknown>).context : build, "build");
        for (const envFile of Array.isArray(def.env_file) ? def.env_file : [ def.env_file ]) {
            use(typeof envFile === "object" && envFile ? (envFile as Record<string, unknown>).path : envFile, "env_file");
        }
    }
    for (const section of [ "configs", "secrets" ]) {
        const defs = (config[section] && typeof config[section] === "object" ? config[section] : {}) as Record<string, Record<string, unknown>>;
        for (const def of Object.values(defs)) {
            use(def?.file, section);
        }
    }
    return { mounts,
        used,
        known: true };
}

/**
 * Sizes of paths, by `du`, given a few seconds
 * @param paths Absolute paths
 * @returns Bytes per path
 */
async function sizes(paths: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (paths.length === 0) {
        return result;
    }
    try {
        const res = await childProcessAsync.spawn("du", [ "-sb", "--", ...paths ], {
            encoding: "utf-8",
            timeout: 5000,
            maxBuffer: 4 * 1024 * 1024,
        });
        parseDu(res.stdout?.toString() ?? "", result);
    } catch (e) {
        // du exits 1 when it can't read some files, but still prints sizes
        parseDu(String((e as { stdout?: unknown })?.stdout ?? ""), result);
    }
    return result;
}

/**
 * Read `du -sb` output
 * @param text Output
 * @param into Map to fill
 */
function parseDu(text: string, into: Map<string, number>) {
    for (const line of text.split("\n")) {
        const match = /^(\d+)\t(.+)$/.exec(line);
        if (match) {
            into.set(match[2], Number(match[1]));
        }
    }
}

/**
 * Which roots a listing may start from: the stack folder, and the host
 * folders the compose file mounts from outside it
 * @param dir Stack folder
 * @param mounts Compose mounts
 * @param root Requested root: "" for the stack folder
 * @returns Absolute root
 */
function checkRoot(dir: string, mounts: ComposeMount[], root: string): string {
    if (!root) {
        return dir;
    }
    if (mounts.some(mount => mount.source === root && !isInside(root, dir))) {
        return root;
    }
    throw new ValidationError("This folder is not mounted by the stack");
}

/**
 * A relative path inside a root, as an absolute path, refusing anything
 * that leads out of it, also through a symbolic link
 * @param root Absolute root
 * @param rel Relative path
 * @returns Absolute path
 */
async function resolveInside(root: string, rel: unknown): Promise<string> {
    if (typeof rel !== "string" || rel.includes("\0")) {
        throw new ValidationError("Invalid path");
    }
    const abs = path.resolve(root, rel);
    if (!isInside(abs, root)) {
        throw new ValidationError("Invalid path");
    }
    // The folder that holds it must really be inside the root
    const parent = abs === root ? root : path.dirname(abs);
    const [ realRoot, realParent ] = await Promise.all([ fsAsync.realpath(root), fsAsync.realpath(parent).catch(() => parent) ]);
    if (!isInside(realParent, realRoot)) {
        throw new ValidationError("Invalid path");
    }
    return abs;
}

/**
 * List one folder of a stack
 * @param server Server
 * @param stackName Stack
 * @param rel Folder, relative to the root
 * @param root "" for the stack folder, else a host folder the compose file mounts
 * @returns Listing
 */
export async function listStackFiles(server: KontamaServer, stackName: unknown, rel: unknown, root: unknown = ""): Promise<FileListing> {
    const dir = stackDir(server, stackName);
    const [{ mounts, used, known }, containers ] = await Promise.all([
        composePaths(dir, server.stacksDir),
        mountsOfContainers().catch(() => ({ binds: new Map<string, MountUser[]>() })),
    ]);
    const base = checkRoot(dir, mounts, typeof root === "string" ? root : "");
    if (base !== dir && !fs.existsSync(base)) {
        // Kontama runs in a container that doesn't mount it: ask Docker
        return listThroughDocker(base, rel ?? "");
    }
    const folder = await resolveInside(base, rel ?? "");
    const stat = await fsAsync.stat(folder).catch(() => null);
    if (!stat?.isDirectory()) {
        throw new ValidationError("Folder not found");
    }
    // A symbolic link to a folder elsewhere is not followed
    if (!isInside(await fsAsync.realpath(folder), await fsAsync.realpath(base))) {
        throw new ValidationError("Invalid path");
    }
    const inStack = base === dir;
    // Inside a mounted folder: the container's data, not Kontama's to delete
    const insideMount = !inStack || mounts.some(mount => isInside(folder, mount.source));

    const names = (await fsAsync.readdir(folder)).sort((a, b) => a.localeCompare(b)).slice(0, MAX_ENTRIES);
    const stats = await Promise.all(names.map(name => fsAsync.lstat(path.join(folder, name)).catch(() => null)));
    const measured = await sizes(names.map(name => path.join(folder, name)));

    const entries: FileEntry[] = [];
    names.forEach((name, index) => {
        const info = stats[index];
        if (!info) {
            return;
        }
        const abs = path.join(folder, name);
        const type = info.isSymbolicLink() ? "link" : info.isDirectory() ? "dir" : "file";
        const own = mounts.filter(mount => mount.source === abs);
        const containsMounts = type === "dir" && mounts.some(mount => mount.source !== abs && isInside(mount.source, abs));
        const mountedBy = [ ...containers.binds.entries() ]
            .filter(([ source ]) => isInside(source, abs))
            .flatMap(([ , users ]) => users);
        const usedFor = [ ...used.entries() ].find(([ usedPath ]) => usedPath === abs || (type === "dir" && isInside(usedPath, abs)))?.[1] ?? "";
        // Without compose's own reading of the file, nothing counts as free
        const free = known && own.length === 0 && !containsMounts && !usedFor && mountedBy.length === 0;
        entries.push({
            name,
            path: path.relative(base, abs).split(path.sep).join("/"),
            type,
            sizeBytes: measured.get(abs) ?? (type === "file" ? info.size : -1),
            modifiedAt: info.mtime.toISOString(),
            mounts: own,
            containsMounts,
            used: usedFor,
            mountedBy,
            leftover: inStack && !insideMount && type === "dir" && free,
            deletable: inStack && !insideMount && free,
        });
    });
    // Folders first
    entries.sort((a, b) => Number(b.type === "dir") - Number(a.type === "dir"));

    return {
        root: folder,
        entries,
        insideMount,
        ...(inStack && !known ? { usageUnknown: true } : {}),
    };
}

/**
 * List a host folder Kontama can't see itself, through a short-lived helper
 * container that mounts it read-only. --mount (not -v) so that Docker
 * doesn't create the folder when it is missing.
 * @param source Host folder the stack mounts
 * @param rel Folder inside it
 * @returns Listing, read-only
 */
async function listThroughDocker(source: string, rel: unknown): Promise<FileListing> {
    if (typeof rel !== "string" || rel.includes("\0") || source.includes(",")) {
        throw new ValidationError("Invalid path");
    }
    const relPath = path.posix.normalize("/" + rel).slice(1);
    if (relPath.startsWith("..")) {
        throw new ValidationError("Invalid path");
    }
    const script = [
        "cd \"/x/$1\" || exit 3",
        "find . -mindepth 1 -maxdepth 1 -exec stat -c '%F|%s|%Y|%n' {} +",
        "echo '--du--'",
        "find . -mindepth 1 -maxdepth 1 -exec du -sk {} +",
    ].join("; ");
    let output = "";
    try {
        const res = await childProcessAsync.spawn("docker", [
            "run", "--rm", "--label", TOOL_LABEL, "--network", "none",
            "--mount", `type=bind,source=${source},target=/x,readonly`,
            HELPER_IMAGE, "sh", "-c", script, "sh", relPath,
        ], {
            encoding: "utf-8",
            timeout: 30000,
            maxBuffer: 8 * 1024 * 1024,
        });
        output = res.stdout?.toString() ?? "";
    } catch (e) {
        const stderr = String((e as { stderr?: unknown })?.stderr ?? "");
        const stdout = String((e as { stdout?: unknown })?.stdout ?? "");
        if (/does not exist|no such file/i.test(stderr)) {
            throw new ValidationError("The folder doesn't exist on the host yet: Docker creates it when the stack is deployed");
        }
        if (!stdout.includes("--du--")) {
            throw new ValidationError("Could not read the folder through Docker: " + (stderr.trim().split("\n").pop() || "unknown error"));
        }
        // Some files unreadable: use what was listed
        output = stdout;
    }
    const [ statPart, duPart = "" ] = output.split("--du--");
    const kb = new Map<string, number>();
    for (const line of duPart.split("\n")) {
        const match = /^(\d+)\s+\.\/(.+)$/.exec(line);
        if (match) {
            kb.set(match[2], Number(match[1]) * 1024);
        }
    }
    const entries: FileEntry[] = [];
    for (const line of statPart.split("\n")) {
        const match = /^([^|]+)\|(\d+)\|(\d+)\|\.\/(.+)$/.exec(line);
        if (!match) {
            continue;
        }
        const [ , kind, size, mtime, name ] = match;
        const type = kind.includes("link") ? "link" : kind.includes("directory") ? "dir" : "file";
        entries.push({
            name,
            path: relPath ? `${relPath}/${name}` : name,
            type,
            sizeBytes: type === "file" ? Number(size) : kb.get(name) ?? -1,
            modifiedAt: new Date(Number(mtime) * 1000).toISOString(),
            mounts: [],
            containsMounts: false,
            used: "",
            mountedBy: [],
            leftover: false,
            deletable: false,
        });
    }
    entries.sort((a, b) => Number(b.type === "dir") - Number(a.type === "dir") || a.name.localeCompare(b.name));
    return {
        root: path.posix.join(source, relPath),
        entries: entries.slice(0, MAX_ENTRIES),
        insideMount: true,
    };
}

/**
 * Networks that a stack in the stacks folder declares as external: shared
 * networks (a reverse proxy's, say) that a prune must leave alone even
 * while nothing is attached, or those stacks won't start again
 * @param server Server
 * @returns Network names
 */
export async function externalNetworkNames(server: KontamaServer): Promise<Set<string>> {
    const names = new Set<string>();
    const entries = await fsAsync.readdir(server.stacksDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }
        const { config, env } = await readCompose(path.join(server.stacksDir, entry.name));
        const declared = (config.networks && typeof config.networks === "object" ? config.networks : {}) as Record<string, unknown>;
        for (const [ key, value ] of Object.entries(declared)) {
            const def = (value && typeof value === "object" ? value : {}) as { name?: unknown; external?: unknown };
            const external = def.external;
            if (external !== true && (typeof external !== "object" || external === null)) {
                continue;
            }
            // The old spelling: external: { name: proxy }
            const oldName = (external as { name?: unknown }).name;
            const name = typeof def.name === "string" && def.name ? def.name : typeof oldName === "string" && oldName ? oldName : key;
            names.add(interpolate(name, env) ?? name);
        }
    }
    return names;
}

/**
 * The volumes the stacks in the stacks folder name, down or not, external
 * ones included, and their project names, which can differ from the folder
 * (name: in the compose file, COMPOSE_PROJECT_NAME)
 * @param server Server
 * @returns Volume names and project names, null when a compose file can't be
 * read: then nobody knows what that stack needs
 */
export async function stackVolumeNames(server: KontamaServer): Promise<{ volumes: Set<string>; projects: Set<string> } | null> {
    const volumes = new Set<string>();
    const projects = new Set<string>();
    const entries = await fsAsync.readdir(server.stacksDir, { withFileTypes: true });
    for (const entry of entries) {
        if (!entry.isDirectory() || !await Stack.composeFileExists(server.stacksDir, entry.name)) {
            continue;
        }
        const dir = path.join(server.stacksDir, entry.name);
        const config = await effectiveCompose(dir, server.stacksDir, true);
        if (!config) {
            return null;
        }
        const project = typeof config.name === "string" && config.name ? config.name : composeProjectName(entry.name);
        projects.add(project);
        for (const def of Object.values((config.volumes ?? {}) as Record<string, { name?: unknown } | null>)) {
            if (typeof def?.name === "string") {
                volumes.add(def.name);
            }
        }
        // Compose leaves out volumes that no service mounts
        const { config: raw, env } = await readCompose(dir);
        const declared = (raw.volumes && typeof raw.volumes === "object" ? raw.volumes : {}) as Record<string, { name?: unknown; external?: unknown } | null>;
        for (const [ key, def ] of Object.entries(declared)) {
            volumes.add(typeof def?.name === "string" ? interpolate(def.name, env) ?? def.name : def?.external ? key : `${project}_${key}`);
        }
    }
    return { volumes,
        projects };
}

/**
 * Host folders the compose file mounts from outside the stack folder
 * @param server Server
 * @param stackName Stack
 * @returns Mounts
 */
export async function externalMounts(server: KontamaServer, stackName: unknown): Promise<ExternalMount[]> {
    const dir = stackDir(server, stackName);
    const { mounts } = await composePaths(dir, server.stacksDir);
    const result: ExternalMount[] = [];
    for (const mount of mounts) {
        if (isInside(mount.source, dir)) {
            continue;
        }
        const stat = await fsAsync.stat(mount.source).catch(() => null);
        result.push({
            ...mount,
            visible: !!stat,
            type: !stat ? "missing" : stat.isDirectory() ? "dir" : "file",
        });
    }
    return result;
}

/**
 * The named volumes a stack's compose file uses, with what Docker knows of them
 * @param server Server
 * @param stackName Stack
 * @returns Volumes, in the order the file names them
 */
export async function stackNamedVolumes(server: KontamaServer, stackName: unknown): Promise<StackVolume[]> {
    const dir = stackDir(server, stackName);
    const { config } = await readCompose(dir);
    const project = composeProjectName(path.basename(dir));
    const declared = (config.volumes && typeof config.volumes === "object" ? config.volumes : {}) as Record<string, unknown>;
    const byKey = new Map<string, StackVolume>();
    const volumeFor = (key: string) => {
        let volume = byKey.get(key);
        if (!volume) {
            const def = (declared[key] && typeof declared[key] === "object" ? declared[key] : {}) as { name?: unknown; external?: unknown };
            const external = def.external === true || (typeof def.external === "object" && def.external !== null);
            const name = typeof def.name === "string" && def.name ? def.name : external ? key : `${project}_${key}`;
            volume = { key,
                name,
                external,
                exists: false,
                sizeBytes: -1,
                status: "missing",
                backups: 0,
                lastBackup: null,
                mounts: [] };
            byKey.set(key, volume);
        }
        return volume;
    };
    for (const key of Object.keys(declared)) {
        volumeFor(key);
    }

    const services = (config.services ?? {}) as Record<string, Record<string, unknown>>;
    for (const [ service, def ] of Object.entries(typeof services === "object" ? services : {})) {
        if (!def || typeof def !== "object") {
            continue;
        }
        for (const entry of Array.isArray(def.volumes) ? def.volumes : []) {
            let key = "";
            let target = "";
            let readOnly = false;
            if (typeof entry === "string") {
                const parts = entry.split(":");
                if (parts.length < 2 || /^[/.~$]/.test(parts[0]) || /^[a-zA-Z]$/.test(parts[0])) {
                    continue;
                }
                [ key, target ] = parts;
                readOnly = parts.slice(2).join(":").split(",").includes("ro");
            } else if (entry && typeof entry === "object" && entry.type === "volume" && typeof entry.source === "string" && entry.source) {
                key = entry.source;
                target = String(entry.target ?? "");
                readOnly = entry.read_only === true;
            } else {
                continue;
            }
            volumeFor(key).mounts.push({ service,
                target,
                readOnly });
        }
    }

    if (byKey.size === 0) {
        return [];
    }
    const { volumes } = await listVolumes(server);
    for (const volume of byKey.values()) {
        const info = volumes.find(item => item.name === volume.name);
        if (info) {
            Object.assign(volume, { exists: true,
                sizeBytes: info.sizeBytes,
                status: info.status,
                backups: info.backups,
                lastBackup: info.lastBackup });
        }
    }
    return [ ...byKey.values() ];
}

/**
 * Delete a file or folder in a stack's folder that nothing uses
 * @param server Server
 * @param stackName Stack
 * @param rel Path, relative to the stack folder
 */
export async function deleteStackPath(server: KontamaServer, stackName: unknown, rel: unknown): Promise<void> {
    const dir = stackDir(server, stackName);
    const abs = await resolveInside(dir, rel);
    if (abs === dir) {
        throw new ValidationError("Invalid path");
    }
    const parentRel = path.relative(dir, path.dirname(abs));
    const listing = await listStackFiles(server, stackName, parentRel);
    const entry = listing.entries.find(item => item.name === path.basename(abs));
    if (!entry) {
        throw new ValidationError("Not found");
    }
    if (!entry.deletable) {
        throw new ValidationError(entry.mountedBy.length > 0
            ? `A container still mounts ${entry.name}: deploy the stack first`
            : `The stack uses ${entry.name}`);
    }
    try {
        await fsAsync.rm(abs, {
            recursive: true,
            force: false,
        });
    } catch (e) {
        const code = (e as { code?: string })?.code;
        if (code === "EACCES" || code === "EPERM") {
            throw new ValidationError(`Kontama may not delete ${entry.name}: some files belong to another user`);
        }
        throw e;
    }
    log.info("stackFiles", `Deleted ${entry.path} of stack ${stackName}`);
}
