/**
 * The files inside a Docker volume, for the volume page's Files tab:
 * list a folder, read and write text files, make folders, rename, delete,
 * download and upload.
 *
 * Kontama often runs in a container without the host's volume folder, so
 * every operation runs in a short-lived helper container that mounts the
 * volume at /v (read-only for reading). Paths are passed as arguments, never
 * put into the script. New files and folders get the owner of the folder
 * they are made in, so apps that don't run as root can still use them.
 */
import { spawn } from "child_process";
import path from "path";
import { Readable, Writable } from "stream";
import { TOOL_LABEL } from "./tool-container";
import { ValidationError } from "./util-server";
import { checkVolumeName, HELPER_IMAGE } from "./volume-backups";

export interface VolumeFileEntry {
    name: string;
    /** Relative to the volume, with / */
    path: string;
    type: "dir" | "file" | "link";
    /** Files only; -1 for folders and links */
    sizeBytes: number;
    modifiedAt: string;
}

export interface VolumeFileListing {
    path: string;
    entries: VolumeFileEntry[];
    /** More entries than were listed */
    truncated: boolean;
}

export interface VolumeFileContent {
    path: string;
    sizeBytes: number;
    /** Not shown: binary, or too large to edit */
    binary: boolean;
    tooLarge: boolean;
    content: string;
}

const MAX_ENTRIES = 2000;
/** Larger files are downloaded, not edited */
export const MAX_EDIT_BYTES = 1024 * 1024;
const TIMEOUT = 60 * 1000;

/** Exit codes the scripts use */
const EXIT_MISSING = 3;
const EXIT_EXISTS = 4;
const EXIT_TOO_LARGE = 5;
/** An upload ended before all its bytes arrived */
const EXIT_INCOMPLETE = 6;

/**
 * A path inside the volume: relative, normalized, never above the volume
 * @param value Path from the browser
 * @param allowRoot The volume itself ("") is allowed
 * @returns Normalized path without leading /
 */
export function volumePath(value: unknown, allowRoot = false): string {
    if (typeof value !== "string" || value.includes("\0") || value.length > 4096) {
        throw new ValidationError("Invalid path");
    }
    const normalized = path.posix.normalize("/" + value).slice(1).replace(/\/+$/, "");
    if (normalized.startsWith("..") || normalized.split("/").includes("..")) {
        throw new ValidationError("Invalid path");
    }
    if (!allowRoot && normalized === "") {
        throw new ValidationError("Choose a file or folder in the volume");
    }
    return normalized;
}

/**
 * A file or folder name: no slashes, not . or ..
 * @param value Name
 * @returns Name
 */
export function fileName(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "" || value.includes("/") || value.includes("\0") || value === "." || value === ".." || value.length > 255) {
        throw new ValidationError("Invalid name");
    }
    return value;
}

interface RunOptions {
    readOnly?: boolean;
    /** Sent to the script's stdin */
    input?: string | Readable;
    /** Where stdout goes; collected as text otherwise */
    output?: Writable;
    /** Most bytes of stdout to collect */
    maxOutput?: number;
    /** Killed after this long; one minute by default */
    timeoutMs?: number;
    /** With a stream as input or output: the timeout starts again whenever bytes move */
    idleTimeout?: boolean;
}

interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
}

/**
 * Run a script in a helper container with the volume at /v
 * @param volume Volume
 * @param script sh script; its arguments are $1, $2, …
 * @param args Arguments
 * @param options Read-only, input, output
 * @returns Exit code and output
 */
export function runInVolume(volume: string, script: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
    checkVolumeName(volume);
    const dockerArgs = [
        "run", "--rm", "--label", TOOL_LABEL, "--network", "none",
        ...(options.input !== undefined ? [ "-i" ] : []),
        "-v", `${volume}:/v${options.readOnly ? ":ro" : ""}`,
        HELPER_IMAGE, "sh", "-c", script, "sh", ...args,
    ];
    return new Promise((resolve, reject) => {
        const child = spawn("docker", dockerArgs, { stdio: [ options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe" ] });
        const { stdout: out, stderr: err } = child;
        if (!out || !err) {
            reject(new Error("Could not start the helper container"));
            return;
        }
        const max = options.maxOutput ?? 16 * 1024 * 1024;
        let stdout = "";
        let stderr = "";
        const kill = () => child.kill("SIGKILL");
        let timer = setTimeout(kill, options.timeoutMs ?? TIMEOUT);
        const restart = () => {
            clearTimeout(timer);
            timer = setTimeout(kill, options.timeoutMs ?? TIMEOUT);
        };
        if (options.output) {
            const output = options.output;
            out.pipe(output, { end: false });
            if (options.idleTimeout) {
                out.on("data", restart);
            }
            // The browser went away: nobody reads the rest
            output.on("close", kill);
        } else {
            out.on("data", (chunk: Buffer) => {
                if (stdout.length < max) {
                    stdout += chunk.toString("utf-8");
                }
            });
        }
        err.on("data", (chunk: Buffer) => {
            if (stderr.length < 64 * 1024) {
                stderr += chunk.toString("utf-8");
            }
        });
        child.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? 1,
                stdout,
                stderr });
        });
        if (options.input !== undefined && child.stdin) {
            child.stdin.on("error", () => {});
            if (typeof options.input === "string") {
                child.stdin.end(options.input);
            } else {
                const input = options.input;
                if (options.idleTimeout) {
                    input.on("data", restart);
                }
                // A source that breaks off (browser gone, relay failed) must
                // not look like the end of the file: stop the helper
                input.on("error", kill);
                input.on("aborted", kill);
                input.on("close", () => {
                    if ((input as Readable & { complete?: boolean }).complete === false) {
                        kill();
                    }
                });
                input.pipe(child.stdin);
            }
        }
    });
}

/**
 * Throw a readable error for a failed script
 * @param res Result
 * @param what What was being done, for the message
 */
function check(res: RunResult, what: string) {
    if (res.code === 0) {
        return;
    }
    if (res.code === EXIT_MISSING) {
        throw new ValidationError("The file or folder doesn't exist (anymore)");
    }
    if (res.code === EXIT_EXISTS) {
        throw new ValidationError("A file or folder with that name already exists");
    }
    if (res.code === EXIT_INCOMPLETE) {
        throw new ValidationError("The upload broke off; nothing was changed");
    }
    if (res.code === EXIT_TOO_LARGE) {
        throw new ValidationError("The file is too large to open here; download it instead");
    }
    const detail = res.stderr.trim().split("\n").pop() ?? "";
    if (/no such volume/i.test(res.stderr)) {
        throw new ValidationError("The volume doesn't exist");
    }
    throw new ValidationError(`Could not ${what}${detail ? ": " + detail.replace(/^sh: /, "") : ""}`);
}

/** Give a new path the owner of its folder: $1 is the path inside /v */
const TAKE_OWNER = "chown -h \"$(stat -c %u:%g \"$(dirname \"/v/$1\")\")\" \"/v/$1\" 2>/dev/null || true";

/**
 * One folder of a volume
 * @param volume Volume
 * @param rel Folder, "" for the volume
 * @returns Entries, folders first
 */
export async function listVolumeFiles(volume: unknown, rel: unknown): Promise<VolumeFileListing> {
    checkVolumeName(volume);
    const dir = volumePath(rel, true);
    const script = [
        `[ -d "/v/$1" ] || exit ${EXIT_MISSING}`,
        "cd \"/v/$1\"",
        "find . -mindepth 1 -maxdepth 1 -exec stat -c '%F|%s|%Y|%n' {} +",
    ].join("; ");
    const res = await runInVolume(volume, script, [ dir ], { readOnly: true });
    check(res, "read the folder");
    const entries: VolumeFileEntry[] = [];
    for (const line of res.stdout.split("\n")) {
        const match = /^([^|]+)\|(\d+)\|(\d+)\|\.\/(.+)$/.exec(line);
        if (!match) {
            continue;
        }
        const [ , kind, size, mtime, name ] = match;
        const type = kind.includes("link") ? "link" : kind.includes("directory") ? "dir" : "file";
        entries.push({
            name,
            path: dir ? `${dir}/${name}` : name,
            type,
            sizeBytes: type === "file" ? Number(size) : -1,
            modifiedAt: new Date(Number(mtime) * 1000).toISOString(),
        });
    }
    entries.sort((a, b) => Number(b.type === "dir") - Number(a.type === "dir") || a.name.localeCompare(b.name));
    return {
        path: dir,
        entries: entries.slice(0, MAX_ENTRIES),
        truncated: entries.length > MAX_ENTRIES,
    };
}

/**
 * A file's text, to view and edit
 * @param volume Volume
 * @param rel File
 * @returns Content; binary or large files come without it
 */
export async function readVolumeFile(volume: unknown, rel: unknown): Promise<VolumeFileContent> {
    checkVolumeName(volume);
    const file = volumePath(rel);
    // First line: the size; then the content when it is small enough
    const script = [
        `[ -f "/v/$1" ] || exit ${EXIT_MISSING}`,
        "size=$(stat -c %s \"/v/$1\")",
        "echo \"$size\"",
        `[ "$size" -le ${MAX_EDIT_BYTES} ] && cat "/v/$1"`,
        "exit 0",
    ].join("; ");
    const res = await runInVolume(volume, script, [ file ], { readOnly: true,
        maxOutput: MAX_EDIT_BYTES + 64 });
    check(res, "read the file");
    const newline = res.stdout.indexOf("\n");
    const sizeBytes = Number(res.stdout.slice(0, newline));
    const content = res.stdout.slice(newline + 1);
    const tooLarge = sizeBytes > MAX_EDIT_BYTES;
    const binary = !tooLarge && (content.includes("\0") || content.includes("�"));
    return {
        path: file,
        sizeBytes,
        binary,
        tooLarge,
        content: tooLarge || binary ? "" : content,
    };
}

/**
 * Save a text file
 * @param volume Volume
 * @param rel File
 * @param content Text
 * @param create A new file: refuse if one exists
 */
export async function writeVolumeFile(volume: unknown, rel: unknown, content: unknown, create = false) {
    checkVolumeName(volume);
    const file = volumePath(rel);
    if (typeof content !== "string") {
        throw new ValidationError("Invalid content");
    }
    if (Buffer.byteLength(content) > MAX_EDIT_BYTES) {
        throw new ValidationError("The file is too large to save here");
    }
    const script = create
        ? [
            `[ -d "$(dirname "/v/$1")" ] || exit ${EXIT_MISSING}`,
            `[ -e "/v/$1" ] && exit ${EXIT_EXISTS}`,
            "cat > \"/v/$1\" || exit 1",
            TAKE_OWNER,
        ].join("; ")
        // Existing file: cat > keeps its owner and mode
        : `[ -f "/v/$1" ] || exit ${EXIT_MISSING}; cat > "/v/$1"`;
    check(await runInVolume(volume, script, [ file ], { input: content }), "save the file");
}

/**
 * Make a folder
 * @param volume Volume
 * @param rel Folder
 */
export async function makeVolumeFolder(volume: unknown, rel: unknown) {
    checkVolumeName(volume);
    const dir = volumePath(rel);
    const script = [
        `[ -d "$(dirname "/v/$1")" ] || exit ${EXIT_MISSING}`,
        `[ -e "/v/$1" ] && exit ${EXIT_EXISTS}`,
        "mkdir \"/v/$1\" || exit 1",
        TAKE_OWNER,
    ].join("; ");
    check(await runInVolume(volume, script, [ dir ]), "make the folder");
}

/**
 * Rename (or move) a file or folder
 * @param volume Volume
 * @param from Current path
 * @param to New path
 */
export async function renameVolumePath(volume: unknown, from: unknown, to: unknown) {
    checkVolumeName(volume);
    const source = volumePath(from);
    const target = volumePath(to);
    if (target === source) {
        return;
    }
    if (target.startsWith(source + "/")) {
        throw new ValidationError("A folder can't be moved into itself");
    }
    const script = [
        `[ -e "/v/$1" ] || [ -L "/v/$1" ] || exit ${EXIT_MISSING}`,
        `[ -e "/v/$2" ] && exit ${EXIT_EXISTS}`,
        `[ -d "$(dirname "/v/$2")" ] || exit ${EXIT_MISSING}`,
        "mv \"/v/$1\" \"/v/$2\"",
    ].join("; ");
    check(await runInVolume(volume, script, [ source, target ]), "rename");
}

/**
 * Delete a file or folder (with everything in it)
 * @param volume Volume
 * @param rel Path
 */
export async function deleteVolumePath(volume: unknown, rel: unknown) {
    checkVolumeName(volume);
    const target = volumePath(rel);
    const script = `[ -e "/v/$1" ] || [ -L "/v/$1" ] || exit ${EXIT_MISSING}; rm -rf "/v/$1"`;
    check(await runInVolume(volume, script, [ target ]), "delete");
}

/**
 * Whether a path is a file or a folder, for downloads
 * @param volume Volume
 * @param rel Path ("" for the whole volume)
 * @returns Type
 */
export async function volumePathType(volume: string, rel: string): Promise<"file" | "dir"> {
    const res = await runInVolume(volume, `[ -f "/v/$1" ] && echo file && exit 0; [ -d "/v/$1" ] && echo dir && exit 0; exit ${EXIT_MISSING}`, [ rel ], { readOnly: true });
    check(res, "read the path");
    return res.stdout.trim() === "dir" ? "dir" : "file";
}

/**
 * Stream a file, or a folder as .tar.gz
 * @param volume Volume
 * @param rel Path ("" for the whole volume)
 * @param type From volumePathType
 * @param output Where the bytes go
 */
export async function streamVolumePath(volume: string, rel: string, type: "file" | "dir", output: Writable) {
    const script = type === "file"
        ? "cat \"/v/$1\""
        : "cd \"/v/$1\" && tar -czf - .";
    // A big folder over a slow line takes as long as it takes: only a
    // minute without any bytes counts as stuck
    const res = await runInVolume(volume, script, [ rel ], { readOnly: true,
        output,
        idleTimeout: true });
    check(res, "read the path");
}

/**
 * Write an uploaded file into a folder of the volume
 * @param volume Volume
 * @param dir Folder ("" for the volume)
 * @param name File name
 * @param overwrite Replace a file of that name
 * @param input The file's bytes
 */
export async function uploadIntoVolume(volume: string, dir: string, name: string, overwrite: boolean, input: Readable, size: number) {
    if (!Number.isSafeInteger(size) || size < 0) {
        throw new ValidationError("The upload has no size");
    }
    const target = dir ? `${dir}/${name}` : name;
    const script = [
        `[ -d "$(dirname "/v/$1")" ] || exit ${EXIT_MISSING}`,
        overwrite ? `[ -d "/v/$1" ] && exit ${EXIT_EXISTS}` : `[ -e "/v/$1" ] && exit ${EXIT_EXISTS}`,
        "new=1; [ -e \"/v/$1\" ] && new=0",
        "cat > \"/v/$1.kontama-upload\" || { rm -f \"/v/$1.kontama-upload\"; exit 1; }",
        // Only a complete file replaces anything: an upload that broke off is thrown away
        `[ "$(wc -c < "/v/$1.kontama-upload" | tr -d " ")" = "$2" ] || { rm -f "/v/$1.kontama-upload"; exit ${EXIT_INCOMPLETE}; }`,
        "mv \"/v/$1.kontama-upload\" \"/v/$1\"",
        `[ "$new" = 1 ] && { ${TAKE_OWNER}; }`,
        "exit 0",
    ].join("; ");
    check(await runInVolume(volume, script, [ target, String(size) ], { input,
        idleTimeout: true }), "upload the file");
}
