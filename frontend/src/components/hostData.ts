/**
 * Live data about each host, shared by the home dashboard and the stack
 * lists: CPU, memory and every container (hostOverview), and `docker stats`
 * per container (dockerStats).
 *
 * One `docker ps -a` and one `docker stats` per online host every 15
 * seconds, while at least one component uses the data and the tab is
 * visible. The stack summaries (containers up, CPU) of the lists come from
 * the same data, so a list doesn't ask each stack on its own.
 */
import { effectScope, reactive, watch } from "vue";
import type { ContainerStats } from "./stack/services";
import { formatBytes } from "./stack/stackDetails";

/** A container as hostOverview lists it (backend/host-overview.ts) */
export interface ContainerInfo {
    name: string;
    project: string;
    service: string;
    image: string;
    state: string;
    health: string;
    exitCode?: number;
    status: string;
}

export interface HostOverview {
    cpu: {
        percent: number;
        cores: number;
        load: number;
    };
    memory: {
        totalBytes: number;
        usedBytes: number;
    };
    containers: ContainerInfo[];
}

export interface HostData {
    overview?: HostOverview;
    stats?: Record<string, ContainerStats>;
    /** When the overview last came, ms */
    updatedAt?: number;
}

export interface StackSummary {
    /** Containers of the stack, not counting those that finished with exit code 0 (one-off jobs) */
    containers: number;
    /** Of those, running and not unhealthy */
    up: number;
    /** Running but unhealthy */
    unhealthy: number;
    /** Total CPU, 100 = one core; undefined without stats */
    cpu: number | undefined;
    /** Memory in use, bytes; undefined without stats */
    memoryBytes: number | undefined;
}

/** A stack as the lists have it */
interface ListStack {
    name: string;
    endpoint?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Root = any;

const INTERVAL = 15_000;
/** An agent that doesn't answer (an older version without the event) */
const TIMEOUT = 20_000;

/** Data by endpoint ("" for this host) */
export const hosts = reactive<Record<string, HostData>>({});

let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let root: Root;
let watching = false;

/**
 * Emit an agent event and wait for its answer, or give up after a while
 * @param endpoint Agent endpoint
 * @param event Event name
 * @param args Arguments before the callback
 * @returns The answer; { ok: false, timedOut: true } when none came
 */
export function requestAgent(endpoint: string, event: string, ...args: unknown[]): Promise<{ ok: boolean; [key: string]: unknown }> {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve({ ok: false,
            timedOut: true }), TIMEOUT);
        root.emitAgent(endpoint, event, ...args, (res: { ok: boolean }) => {
            clearTimeout(timeout);
            resolve(res ?? { ok: false });
        });
    });
}

/**
 * Endpoints of the agents that are online
 * @returns Endpoints, "" for this host
 */
export function onlineEndpoints(): string[] {
    return Object.keys(root?.agentList ?? {}).filter(endpoint => root.agentStatusList[endpoint] === "online");
}

/** Fetch the data of every online host */
export async function refreshHosts(): Promise<void> {
    if (!root || document.visibilityState === "hidden") {
        return;
    }
    await Promise.all(onlineEndpoints().map(async (endpoint) => {
        const [ overview, stats ] = await Promise.all([
            requestAgent(endpoint, "hostOverview"),
            requestAgent(endpoint, "dockerStats"),
        ]);
        const data = hosts[endpoint] ?? (hosts[endpoint] = {});
        if (overview.ok) {
            data.overview = overview.overview as HostOverview;
            data.updatedAt = Date.now();
        }
        if (stats.ok) {
            data.stats = stats.dockerStats as Record<string, ContainerStats>;
        }
    }));
}

const onVisible = () => {
    if (document.visibilityState === "visible") {
        refreshHosts();
    }
};

/**
 * Start using the data: polling runs while anyone uses it
 * @param rootComponent Root component (has emitAgent, agentList)
 */
export function useHosts(rootComponent: Root): void {
    root = rootComponent;
    users++;
    if (!watching) {
        // Agents connect after the page loads; fetch as soon as one is online.
        // (JSON, not join: this host is the endpoint "", so [] and [""] join alike)
        // (in a scope of its own, so it outlives the component that came first)
        watching = true;
        effectScope(true).run(() => {
            watch(() => JSON.stringify(onlineEndpoints()), () => {
                if (users > 0) {
                    refreshHosts();
                }
            });
        });
    }
    if (users === 1) {
        refreshHosts();
        timer = setInterval(refreshHosts, INTERVAL);
        document.addEventListener("visibilitychange", onVisible);
    }
}

/** Stop using the data */
export function releaseHosts(): void {
    users = Math.max(0, users - 1);
    if (users === 0 && timer) {
        clearInterval(timer);
        timer = undefined;
        document.removeEventListener("visibilitychange", onVisible);
    }
}

const UNITS: Record<string, number> = {
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
};

/**
 * Bytes of a size as docker stats prints it
 * @param text e.g. "842MiB", "1.1GiB", "12kB"
 * @returns Bytes, 0 if it can't be read
 */
export function parseBytes(text: string | undefined): number {
    const match = text?.trim().match(/^([\d.]+)\s*([a-z]+)$/i);
    if (!match) {
        return 0;
    }
    return parseFloat(match[1]) * (UNITS[match[2].toUpperCase()] ?? 0);
}

/**
 * Memory a container uses, from MemUsage ("842MiB / 15.5GiB")
 * @param stat Stats of one container
 * @returns Bytes
 */
export function memoryBytes(stat: ContainerStats): number {
    return parseBytes(stat.MemUsage?.split("/")[0]);
}

/**
 * The containers of a stack on its host
 * @param stack Stack
 * @returns Containers, empty until the host's data came
 */
export function stackContainers(stack: ListStack): ContainerInfo[] {
    const containers = hosts[stack.endpoint ?? ""]?.overview?.containers ?? [];
    return containers.filter(container => container.project === stack.name);
}

/**
 * Containers up, CPU and memory of a stack
 * @param stack Stack
 * @returns Summary, undefined until the host's data came
 */
export function stackSummary(stack: ListStack): StackSummary | undefined {
    const data = hosts[stack.endpoint ?? ""];
    if (!data?.overview) {
        return undefined;
    }
    const containers = stackContainers(stack).filter(container => !(container.state === "exited" && container.exitCode === 0));
    const running = containers.filter(container => container.state === "running");
    const stats = data.stats ? running.map(container => data.stats?.[container.name]).filter((stat): stat is ContainerStats => !!stat) : [];
    return {
        containers: containers.length,
        up: running.filter(container => container.health !== "unhealthy").length,
        unhealthy: running.filter(container => container.health === "unhealthy").length,
        cpu: stats.length > 0 ? stats.reduce((sum, stat) => sum + (parseFloat(stat.CPUPerc) || 0), 0) : undefined,
        memoryBytes: stats.length > 0 ? stats.reduce((sum, stat) => sum + memoryBytes(stat), 0) : undefined,
    };
}

/**
 * A size in GB with one decimal, as the dashboard shows memory. Decimal
 * units, like every other size in the app (formatBytes).
 * @param bytes Bytes
 * @returns e.g. "6.2"
 */
export function gigabytes(bytes: number): string {
    return (bytes / 1e9).toFixed(1);
}

/**
 * A size as docker prints it ("842MiB"), in the app's own format ("883 MB")
 * @param text Docker's size
 * @returns Formatted size; Docker's text when it can't be read
 */
export function dockerSize(text: string | undefined): string {
    const trimmed = text?.trim() ?? "";
    const bytes = parseBytes(trimmed);
    return bytes > 0 || /^0(\.0+)?\s*[a-z]*$/i.test(trimmed) ? formatBytes(bytes) : trimmed;
}

/**
 * Two sizes as docker stats prints them ("842MiB / 15.5GiB", NetIO, BlockIO)
 * @param text Docker's pair
 * @returns e.g. "883 MB / 16.6 GB"
 */
export function dockerSizes(text: string | undefined): string {
    return (text ?? "").split("/").map(part => dockerSize(part)).join(" / ");
}
