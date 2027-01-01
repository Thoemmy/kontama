/**
 * The volumes of this host for the Volumes page: size, which containers
 * mount them (and whether those run), the stack they belong to, their
 * backups; host folders that containers mount (bind mounts); creating and
 * removing volumes.
 */
import childProcessAsync from "promisify-child-process";
import { log } from "./log";
import { parseBytes } from "./stack-details";
import { ValidationError } from "./util-server";
import { KontamaServer } from "./kontama-server";
import { checkVolumeName, listBackups, VolumeBackup } from "./volume-backups";
import { stackDeletions } from "./activity";
import { Stack } from "./stack";
import { projectOfStack, stackVolumeNames } from "./stack-files";
import { projectFolderExists, stackNamer } from "./stack-names";
import { composeProjectName } from "../common/stack-name";

export interface MountUser {
    container: string;
    /** Compose project, "" for containers not made by compose */
    project: string;
    service: string;
    running: boolean;
    /** Path inside the container */
    destination: string;
    readOnly: boolean;
}

/** mounted: a running container uses it; idle: only stopped ones; unused: none */
export type MountStatus = "mounted" | "idle" | "unused";

export interface VolumeInfo {
    name: string;
    driver: string;
    /** Folder of the volume on the host, as docker says */
    mountpoint: string;
    scope: string;
    labels: Record<string, string>;
    options: Record<string, string>;
    /** ISO time, "" when docker doesn't say */
    createdAt: string;
    /** Bytes; -1 when docker doesn't report it */
    sizeBytes: number;
    /** Compose project from the volume's labels, "" when it has none */
    project: string;
    users: MountUser[];
    status: MountStatus;
    /** Not created by compose and no container uses it: a leftover, or made by hand */
    anonymous: boolean;
    /**
     * Removed by "Remove unused": unused, and either anonymous or left from a
     * stack that was deleted in Kontama (see leftoverVolumes). Named volumes of
     * stacks that are down, and of projects Kontama doesn't know, keep their data.
     */
    prunable: boolean;
    backups: number;
    lastBackup: string | null;
}

export interface BindMount {
    /** Host path */
    source: string;
    users: MountUser[];
    status: MountStatus;
}

export interface VolumeList {
    volumes: VolumeInfo[];
    binds: BindMount[];
    /** Bytes all backups take */
    backupBytes: number;
}

/**
 * Status from who mounts something
 * @param users Users
 * @returns Status
 */
function statusOf(users: MountUser[]): MountStatus {
    if (users.some(user => user.running)) {
        return "mounted";
    }
    return users.length > 0 ? "idle" : "unused";
}

/**
 * What each container mounts
 * @returns Volume users by volume name, bind users by host path
 */
export async function mountsOfContainers(): Promise<{ volumes: Map<string, MountUser[]>; binds: Map<string, MountUser[]> }> {
    const volumes = new Map<string, MountUser[]>();
    const binds = new Map<string, MountUser[]>();
    const ids = await childProcessAsync.spawn("docker", [ "ps", "-a", "-q", "--no-trunc" ], {
        encoding: "utf-8",
    });
    const idList = (ids.stdout?.toString() ?? "").split("\n").map(id => id.trim()).filter(id => id !== "");
    if (idList.length === 0) {
        return {
            volumes,
            binds,
        };
    }
    const res = await childProcessAsync.spawn("docker", [ "inspect", ...idList ], {
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
    });
    const list = JSON.parse(res.stdout?.toString() || "[]");
    const stackNameOf = stackNamer();
    for (const obj of Array.isArray(list) ? list : []) {
        const labels = obj.Config?.Labels ?? {};
        for (const mount of Array.isArray(obj.Mounts) ? obj.Mounts : []) {
            const user: MountUser = {
                container: String(obj.Name ?? "").replace(/^\//, ""),
                project: stackNameOf(String(labels["com.docker.compose.project"] ?? "")),
                service: String(labels["com.docker.compose.service"] ?? ""),
                running: obj.State?.Running === true,
                destination: String(mount.Destination ?? ""),
                readOnly: mount.RW === false,
            };
            const map = mount.Type === "volume" ? volumes : mount.Type === "bind" ? binds : null;
            const key = String(mount.Type === "volume" ? mount.Name : mount.Source ?? "");
            if (!map || !key) {
                continue;
            }
            const entry = map.get(key) ?? [];
            entry.push(user);
            map.set(key, entry);
        }
    }
    return {
        volumes,
        binds,
    };
}

let sizeCache: { at: number; sizes: Map<string, number> } | undefined;
const SIZE_CACHE_MS = 60 * 1000;

/**
 * Size of each volume. `docker system df -v` walks every volume, so its
 * answer is kept for a minute.
 * @param fresh Ask docker even if the last answer is recent
 * @returns Bytes per volume name
 */
async function volumeSizes(fresh = false): Promise<Map<string, number>> {
    if (!fresh && sizeCache && Date.now() - sizeCache.at < SIZE_CACHE_MS) {
        return sizeCache.sizes;
    }
    const sizes = new Map<string, number>();
    try {
        const res = await childProcessAsync.spawn("docker", [ "system", "df", "-v", "--format", "json" ], {
            encoding: "utf-8",
            maxBuffer: 64 * 1024 * 1024,
        });
        const data = JSON.parse(res.stdout?.toString() || "{}");
        for (const volume of Array.isArray(data.Volumes) ? data.Volumes : []) {
            sizes.set(String(volume.Name), parseBytes(String(volume.Size ?? "")));
        }
    } catch (e) {
        log.warn("volumes", "Could not read volume sizes: " + (e instanceof Error ? e.message : e));
    }
    sizeCache = {
        at: Date.now(),
        sizes,
    };
    return sizes;
}

/** Name prefix of a restore test's throwaway volume */
export const RESTORE_TEST_PREFIX = "kontama-restore-test-";

/**
 * Named volumes left from stacks that were deleted in Kontama. A project that
 * is only down looks the same to Docker, so each of these has to hold: Kontama
 * itself deleted the stack after the volume was made, no folder or project has
 * its name now, and no stack names the volume. Projects elsewhere on the host
 * were never deleted here, so they never count.
 * @param server Server
 * @param volumes Volumes of this host
 * @returns Names; empty when it can't be told
 */
async function leftoverVolumes(server: KontamaServer, volumes: VolumeInfo[]): Promise<Set<string>> {
    let candidates = volumes.filter(volume => volume.status === "unused" && volume.project !== "" && volume.createdAt !== "");
    if (candidates.length === 0) {
        return new Set();
    }
    try {
        const deletedAt = await stackDeletions();
        candidates = candidates.filter(volume => !projectFolderExists(volume.project) && Date.parse(volume.createdAt) < (deletedAt.get(volume.project) ?? 0));
        if (candidates.length === 0) {
            return new Set();
        }
        const [ projects, named ] = await Promise.all([ Stack.getStatusList(), stackVolumeNames(server) ]);
        if (!named) {
            return new Set();
        }
        return new Set(candidates
            .filter(volume => !projects.has(volume.project) && !named.projects.has(volume.project) && !named.volumes.has(volume.name))
            .map(volume => volume.name));
    } catch (e) {
        log.warn("volumes", `Can't tell which volumes are left over: ${e instanceof Error ? e.message : e}`);
        return new Set();
    }
}

/**
 * All volumes and bind mounts of this host
 * @param server Server
 * @param fresh Measure sizes now
 * @returns List
 */
export async function listVolumes(server: KontamaServer, fresh = false): Promise<VolumeList> {
    const names = await childProcessAsync.spawn("docker", [ "volume", "ls", "-q" ], {
        encoding: "utf-8",
    });
    // Throwaway volumes of a restore test (backup-overview.ts) aren't shown
    const nameList = (names.stdout?.toString() ?? "").split("\n").map(name => name.trim()).filter(name => name !== "" && !name.startsWith(RESTORE_TEST_PREFIX));

    const [ inspected, mounts, sizes, backups ] = await Promise.all([
        nameList.length > 0 ? childProcessAsync.spawn("docker", [ "volume", "inspect", ...nameList ], {
            encoding: "utf-8",
            maxBuffer: 32 * 1024 * 1024,
        }).then(res => JSON.parse(res.stdout?.toString() || "[]")) : Promise.resolve([]),
        mountsOfContainers(),
        volumeSizes(fresh),
        listBackups(server),
    ]);

    const backupsOf = new Map<string, VolumeBackup[]>();
    for (const backup of backups) {
        const list = backupsOf.get(backup.volume) ?? [];
        list.push(backup);
        backupsOf.set(backup.volume, list);
    }

    const stackNameOf = stackNamer();
    const volumes: VolumeInfo[] = (Array.isArray(inspected) ? inspected : []).map((obj: Record<string, unknown>) => {
        const name = String(obj.Name ?? "");
        const labels = (obj.Labels ?? {}) as Record<string, string>;
        const users = mounts.volumes.get(name) ?? [];
        const project = stackNameOf(labels["com.docker.compose.project"] ?? "") || (users.find(user => user.project)?.project ?? "");
        const own = backupsOf.get(name) ?? [];
        const status = statusOf(users);
        const anonymous = !project && users.length === 0 && /^[0-9a-f]{64}$/.test(name);
        return {
            name,
            driver: String(obj.Driver ?? "local"),
            mountpoint: String(obj.Mountpoint ?? ""),
            scope: String(obj.Scope ?? "local"),
            labels,
            options: (obj.Options && typeof obj.Options === "object" ? obj.Options : {}) as Record<string, string>,
            createdAt: typeof obj.CreatedAt === "string" ? new Date(obj.CreatedAt).toISOString() : "",
            sizeBytes: sizes.get(name) ?? -1,
            project,
            users,
            status,
            anonymous,
            prunable: status === "unused" && anonymous,
            backups: own.length,
            lastBackup: own[0]?.createdAt ?? null,
        };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const leftovers = await leftoverVolumes(server, volumes);
    for (const volume of volumes) {
        volume.prunable ||= leftovers.has(volume.name);
    }

    const binds: BindMount[] = [ ...mounts.binds.entries() ]
        // The Docker socket is how Kontama itself works, not storage
        .filter(([ source ]) => !source.endsWith("docker.sock"))
        .map(([ source, users ]) => ({
            source,
            users,
            status: statusOf(users),
        }))
        .sort((a, b) => a.source.localeCompare(b.source));

    return {
        volumes,
        binds,
        backupBytes: backups.reduce((sum, backup) => sum + backup.sizeBytes, 0),
    };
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
 * Create a volume with the local driver
 * @param name Name
 */
export async function createVolume(name: unknown): Promise<void> {
    checkVolumeName(name);
    const existing = await childProcessAsync.spawn("docker", [ "volume", "ls", "-q", "--filter", `name=^${name}$` ], {
        encoding: "utf-8",
    });
    if ((existing.stdout?.toString() ?? "").trim() !== "") {
        throw new ValidationError(`A volume named ${name} already exists`);
    }
    try {
        await childProcessAsync.spawn("docker", [ "volume", "create", name ], {
            encoding: "utf-8",
        });
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
    sizeCache = undefined;
}

/**
 * Remove a volume and its data. Docker refuses one a container uses,
 * stopped ones included. Its backups stay.
 * @param name Name
 */
export async function removeVolume(name: unknown): Promise<void> {
    checkVolumeName(name);
    try {
        await childProcessAsync.spawn("docker", [ "volume", "rm", name ], {
            encoding: "utf-8",
        });
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
    sizeCache = undefined;
}

/**
 * Names of the volumes a stack's containers mount, and the volumes compose
 * made for it
 * @param server Server
 * @param stackName Stack name
 * @returns Volumes
 */
export async function volumesOfStack(server: KontamaServer, stackName: string): Promise<VolumeInfo[]> {
    const [{ volumes }, wanted ] = await Promise.all([ listVolumes(server), projectOfStack(server.stacksDir, stackName) ]);
    // By project: a backup must not miss volumes over upper and lower case, or a name the compose file sets
    const isOwn = (name: string) => name === wanted || (wanted !== "" && composeProjectName(name) === wanted);
    return volumes.filter(volume => isOwn(volume.project) || volume.users.some(user => isOwn(user.project)));
}

/**
 * One volume, for its page
 * @param server Server
 * @param name Volume
 * @returns Volume
 */
export async function volumeDetail(server: KontamaServer, name: unknown): Promise<VolumeInfo> {
    checkVolumeName(name);
    const { volumes } = await listVolumes(server);
    const volume = volumes.find(item => item.name === name);
    if (!volume) {
        throw new ValidationError(`There is no volume named ${name}`);
    }
    return volume;
}

/**
 * Remove several volumes. "unused", the ones marked prunable now, is only for
 * older Kontama versions: the page sends the names its dialog showed. Volumes Docker refuses are reported, the others
 * still go.
 * @param server Server
 * @param names Volumes, or "unused"
 * @returns Removed names, bytes freed (as last measured) and failures
 */
export async function removeVolumes(server: KontamaServer, names: unknown): Promise<{ removed: string[]; freedBytes: number; failed: { name: string; msg: string }[] }> {
    const { volumes } = await listVolumes(server);
    let targets: VolumeInfo[];
    if (names === "unused") {
        targets = volumes.filter(volume => volume.prunable);
    } else if (Array.isArray(names) && names.length > 0 && names.length <= 500) {
        for (const name of names) {
            checkVolumeName(name);
        }
        targets = volumes.filter(volume => names.includes(volume.name));
    } else {
        throw new ValidationError("Choose the volumes to remove");
    }
    const removed: string[] = [];
    const failed: { name: string; msg: string }[] = [];
    let freedBytes = 0;
    for (const volume of targets) {
        try {
            await childProcessAsync.spawn("docker", [ "volume", "rm", volume.name ], {
                encoding: "utf-8",
            });
            removed.push(volume.name);
            freedBytes += Math.max(0, volume.sizeBytes);
        } catch (e) {
            failed.push({ name: volume.name,
                msg: dockerError(e) });
        }
    }
    sizeCache = undefined;
    return { removed,
        freedBytes,
        failed };
}
