/**
 * Containers that don't belong to a stack: made with `docker run` or by
 * another tool, so without the label of a compose project. The Stacks page
 * lists them per host, and starts, stops, restarts and removes them.
 *
 * Kontama's own short-lived tool containers (TOOL_LABEL) are left out. Its
 * own container, and the one of an agent, are listed but can't be stopped,
 * restarted or removed from here: nobody could start them again. Environment
 * values are never part of the list.
 */
import fsAsync from "fs/promises";
import os from "os";
import childProcessAsync from "promisify-child-process";
import { getContainerLogsTerminalName, COMBINED_TERMINAL_COLS, COMBINED_TERMINAL_ROWS } from "../common/util-common";
import { Actor, enforceContainer } from "./enforcement";
import { envSetting } from "./env";
import { listContainers } from "./host-overview";
import type { KontamaServer } from "./kontama-server";
import { Terminal } from "./terminal";
import { TOOL_LABEL } from "./tool-container";
import { KontamaSocket, ValidationError } from "./util-server";

export interface PortMapping {
    /** Address on the host, "" for all */
    ip: string;
    host: string;
    /** e.g. "80/tcp" */
    container: string;
}

export interface StandaloneContainer {
    id: string;
    name: string;
    image: string;
    /** running, exited, restarting, paused, created, dead */
    state: string;
    /** healthy, unhealthy, starting, or "" without a healthcheck */
    health: string;
    ports: PortMapping[];
    /** Volumes without a name of their own: kept when the container is removed */
    anonymousVolumes: string[];
    /** Started with --rm: Docker removes it, and its anonymous volumes, when it stops */
    autoRemove: boolean;
    /** Kontama itself or an agent: can't be stopped, restarted or removed */
    own: boolean;
}

/** A container with what the server needs and the list doesn't show */
interface InspectedContainer extends StandaloneContainer {
    project: string;
    tool: boolean;
    imageId: string;
}

const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const ANONYMOUS = /^[0-9a-f]{64}$/;
/** States in which a container has to stop first */
const ACTIVE = [ "running", "restarting", "paused" ];
const INSPECT_TIMEOUT = 15_000;
/** Stopping waits for the container's own stop timeout, 10 seconds unless it sets another */
const ACTION_TIMEOUT = 5 * 60_000;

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
 * The ID of the container this process runs in. Docker mounts files from the
 * container's folder over /etc/hostname and others, which holds even when
 * the host name was changed.
 * @returns Container ID, "" outside a container
 */
async function ownContainerId(): Promise<string> {
    try {
        const mounts = await fsAsync.readFile("/proc/self/mountinfo", "utf-8");
        return mounts.match(/\/containers\/([0-9a-f]{64})\/\S+ \/etc\/(?:hostname|hosts|resolv\.conf) /)?.[1] ?? "";
    } catch (e) {
        // Not Linux
        return "";
    }
}

/**
 * Whether a container is the one this process runs in, or a Kontama agent
 * @param id Container ID
 * @param name Container name
 * @param env Its environment, as docker inspect has it
 * @param self ID from ownContainerId
 * @returns Whether it is
 */
function isKontama(id: string, name: string, env: unknown, self: string): boolean {
    const configured = envSetting("AGENT_CONTAINER");
    const hostname = os.hostname();
    return (self !== "" && id === self)
        || (/^[0-9a-f]{12,64}$/.test(hostname) && id.startsWith(hostname))
        || (!!configured && (name === configured || (configured.length >= 12 && id.startsWith(configured))))
        || (Array.isArray(env) && env.some(line => typeof line === "string" && line.startsWith("KONTAMA_CONTROL_URL=")));
}

/** The parts of docker inspect used here */
interface Inspect {
    Id?: string;
    Name?: string;
    Image?: string;
    Config?: { Image?: string; Env?: unknown; Labels?: Record<string, string> | null };
    HostConfig?: { AutoRemove?: boolean; PortBindings?: Bindings };
    NetworkSettings?: { Ports?: Bindings };
    State?: { Status?: string; Health?: { Status?: string } | null };
    Mounts?: { Type?: string; Name?: string }[] | null;
}
type Bindings = Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;

/**
 * Published ports: those in use, or those set for a container that is stopped
 * @param obj Container from docker inspect
 * @returns Ports; the same port on IPv4 and IPv6 counts once
 */
function portsOf(obj: Inspect): PortMapping[] {
    const used = Object.entries(obj.NetworkSettings?.Ports ?? {}).filter(([ , bindings ]) => bindings && bindings.length > 0);
    const list = used.length > 0 ? used : Object.entries(obj.HostConfig?.PortBindings ?? {});
    const ports = new Map<string, PortMapping>();
    for (const [ container, bindings ] of list) {
        for (const binding of bindings ?? []) {
            const ip = [ "0.0.0.0", "::" ].includes(binding.HostIp ?? "") ? "" : binding.HostIp ?? "";
            const port = { ip,
                host: binding.HostPort ?? "",
                container };
            ports.set(`${ip}|${port.host}|${container}`, port);
        }
    }
    return [ ...ports.values() ];
}

/**
 * Containers as docker inspect has them. One that was removed in between is
 * left out: inspect fails for it, but still prints the others.
 * @param names Names or IDs
 * @returns Containers
 */
async function inspect(names: string[]): Promise<InspectedContainer[]> {
    if (names.length === 0) {
        return [];
    }
    const res = await childProcessAsync.spawn("docker", [ "container", "inspect", ...names ], {
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: INSPECT_TIMEOUT,
    }).catch((e: { stdout?: unknown }) => e);
    const printed = String(res.stdout ?? "").trim();
    const list = printed ? JSON.parse(printed) : null;
    // Docker also prints an empty list when it can't be reached
    if (!Array.isArray(list) || (list.length === 0 && !/no such container/i.test(dockerError(res)))) {
        throw new Error(dockerError(res));
    }
    const self = await ownContainerId();
    return (list as Inspect[]).map((obj) => {
        const id = String(obj.Id ?? "");
        const name = String(obj.Name ?? "").replace(/^\//, "");
        const labels = obj.Config?.Labels ?? {};
        return {
            id,
            name,
            image: String(obj.Config?.Image ?? ""),
            imageId: String(obj.Image ?? ""),
            state: String(obj.State?.Status ?? "").toLowerCase(),
            health: String(obj.State?.Health?.Status ?? ""),
            ports: portsOf(obj),
            anonymousVolumes: (obj.Mounts ?? []).filter(mount => mount.Type === "volume" && ANONYMOUS.test(mount.Name ?? "")).map(mount => String(mount.Name)),
            autoRemove: obj.HostConfig?.AutoRemove === true,
            own: isKontama(id, name, obj.Config?.Env, self),
            project: labels["com.docker.compose.project"] ?? "",
            tool: TOOL_LABEL in labels,
        };
    });
}

/**
 * The containers of this host that don't belong to a stack
 * @returns Containers, by name
 */
export async function listStandaloneContainers(): Promise<StandaloneContainer[]> {
    const names = (await listContainers()).filter(container => container.project === "").map(container => container.name);
    return (await inspect(names))
        .filter(container => container.project === "" && !container.tool)
        .map(({ project, tool, imageId, ...container }) => container)
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The container a user named, when it is one this file is about
 * @param name Name from the browser
 * @returns Container
 * @throws ValidationError for a wrong name, an unknown container or one of a stack
 */
async function standaloneContainer(name: unknown): Promise<InspectedContainer> {
    if (typeof name !== "string" || !CONTAINER_NAME.test(name) || name.length > 255) {
        throw new ValidationError("containerNameInvalid");
    }
    const container = (await inspect([ name ])).find(item => item.name === name);
    if (!container || container.tool) {
        throw new ValidationError("containerNotFound");
    }
    if (container.project !== "") {
        throw new ValidationError("containerInStack");
    }
    return container;
}

/**
 * Same as standaloneContainer, but not for Kontama itself or an agent
 * @param name Name from the browser
 * @returns Container
 */
async function changeableContainer(name: unknown): Promise<InspectedContainer> {
    const container = await standaloneContainer(name);
    if (container.own) {
        throw new ValidationError("containerIsKontama");
    }
    return container;
}

/**
 * Run a docker command on one container
 * @param args Arguments
 * @throws ValidationError with docker's own words
 */
async function docker(...args: string[]) {
    try {
        await childProcessAsync.spawn("docker", args, {
            encoding: "utf-8",
            timeout: ACTION_TIMEOUT,
        });
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
}

/**
 * Start or restart a container, when enforcement lets its image run
 * @param name Name from the browser
 * @param action What to do
 * @param actor Who asked, with "go ahead anyway"
 * @returns The container's name
 * @throws EnforcementBlocked when its image fails
 */
export async function startStandaloneContainer(name: unknown, action: "start" | "restart", actor: Actor): Promise<string> {
    const container = await changeableContainer(name);
    await enforceContainer(container, action === "start" ? "start_container" : "restart_container", actor);
    // By ID: that is the container whose image was checked
    await docker(action, container.id);
    return container.name;
}

/**
 * Stop a container
 * @param name Name from the browser
 * @returns The container's name
 */
export async function stopStandaloneContainer(name: unknown): Promise<string> {
    const container = await changeableContainer(name);
    await docker("stop", container.id);
    return container.name;
}

/**
 * Stop a container if it runs, and remove it. Its volumes stay, also the
 * anonymous ones, unless it was started with --rm: Docker then removes it
 * and those by itself.
 * @param name Name from the browser
 */
export async function removeStandaloneContainer(name: unknown): Promise<void> {
    const container = await changeableContainer(name);
    if (ACTIVE.includes(container.state)) {
        await docker("stop", container.id);
        if (container.autoRemove) {
            return;
        }
    }
    await docker("rm", container.id);
}

/**
 * Follow a container's log in a terminal, as a stack's log is followed
 * @param server Server
 * @param socket Socket that reads along
 * @param name Name from the browser
 * @returns Terminal name
 */
export async function joinContainerLogs(server: KontamaServer, socket: KontamaSocket, name: unknown): Promise<string> {
    const container = await standaloneContainer(name);
    const terminalName = getContainerLogsTerminalName(socket.endpoint, container.name);
    const terminal = Terminal.getOrCreateTerminal(server, terminalName, "docker", [ "logs", "--follow", "--tail", "500", "--timestamps", container.id ], server.stacksDir);
    terminal.enableKeepAlive = true;
    terminal.bufferLimit = 2000;
    terminal.keepBufferAfterExit = true;
    terminal.rows = COMBINED_TERMINAL_ROWS;
    terminal.cols = COMBINED_TERMINAL_COLS;
    terminal.join(socket);
    terminal.start();
    return terminalName;
}

/**
 * Stop reading a container's log
 * @param socket Socket
 * @param name Name from the browser
 */
export function leaveContainerLogs(socket: KontamaSocket, name: unknown) {
    if (typeof name === "string") {
        Terminal.getTerminal(getContainerLogsTerminalName(socket.endpoint, name))?.leave(socket);
    }
}
