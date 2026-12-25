/**
 * What the home dashboard shows about a host: CPU, memory, and every
 * container with its compose project, from one `docker ps -a`.
 */
import os from "os";
import fsAsync from "fs/promises";
import childProcessAsync from "promisify-child-process";
import { stackNamer } from "./stack-names";
import { log } from "./log";

export interface ContainerInfo {
    name: string;
    /** Stack name, or the compose project of others; "" for containers not made by compose */
    project: string;
    /** com.docker.compose.service */
    service: string;
    image: string;
    /** running, exited, restarting, paused, created, dead */
    state: string;
    /** healthy, unhealthy, starting, or "" without a healthcheck */
    health: string;
    /** Exit code of an exited container */
    exitCode?: number;
    /** Docker's own words, e.g. "Exited (137) 12 minutes ago" */
    status: string;
}

export interface HostOverview {
    cpu: {
        /** Busy share of all cores over the last interval, 0–100 */
        percent: number;
        cores: number;
        /** 1-minute load average (0 on Windows) */
        load: number;
    };
    memory: {
        totalBytes: number;
        usedBytes: number;
    };
    containers: ContainerInfo[];
}

interface CpuSample {
    idle: number;
    total: number;
}

let lastSample: CpuSample | undefined;

/**
 * Idle and total CPU time of all cores since boot
 * @returns Sample
 */
function sampleCpu(): CpuSample {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
        idle += cpu.times.idle;
        total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
    }
    return {
        idle,
        total,
    };
}

/**
 * CPU use since the last call; the first call measures over half a second
 * @returns Percent, 0–100
 */
async function cpuPercent(): Promise<number> {
    if (!lastSample) {
        lastSample = sampleCpu();
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const sample = sampleCpu();
    const total = sample.total - lastSample.total;
    const idle = sample.idle - lastSample.idle;
    lastSample = sample;
    if (total <= 0) {
        return 0;
    }
    return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

/**
 * Memory in use. On Linux from MemAvailable, so the page cache doesn't count
 * as used; elsewhere total minus free.
 * @returns Total and used bytes
 */
async function memory(): Promise<HostOverview["memory"]> {
    const totalBytes = os.totalmem();
    try {
        const meminfo = await fsAsync.readFile("/proc/meminfo", "utf-8");
        const match = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
        if (match) {
            return {
                totalBytes,
                usedBytes: totalBytes - parseInt(match[1]) * 1024,
            };
        }
    } catch (e) {
        // Not Linux
    }
    return {
        totalBytes,
        usedBytes: totalBytes - os.freemem(),
    };
}

/**
 * Labels as docker ps prints them: "a=b,c=d"
 * @param text Labels
 * @returns Map of label to value
 */
function parseLabels(text: unknown): Record<string, string> {
    const labels: Record<string, string> = {};
    if (typeof text !== "string") {
        return labels;
    }
    for (const pair of text.split(",")) {
        const index = pair.indexOf("=");
        if (index > 0) {
            labels[pair.slice(0, index)] = pair.slice(index + 1);
        }
    }
    return labels;
}

/**
 * One line of `docker ps -a --format json`
 * @param obj Parsed line
 * @returns Container
 */
export function parseContainer(obj: Record<string, unknown>): ContainerInfo {
    const labels = parseLabels(obj.Labels);
    const status = String(obj.Status ?? "");
    const health = status.match(/\((healthy|unhealthy|health: starting)\)/)?.[1].replace("health: ", "") ?? "";
    const exit = status.match(/^Exited \((-?\d+)\)/);
    return {
        name: String(obj.Names ?? ""),
        project: labels["com.docker.compose.project"] ?? "",
        service: labels["com.docker.compose.service"] ?? "",
        image: String(obj.Image ?? ""),
        state: String(obj.State ?? "").toLowerCase(),
        health,
        exitCode: exit ? parseInt(exit[1]) : undefined,
        status,
    };
}

/**
 * All containers of the host
 * @returns Containers
 */
export async function listContainers(): Promise<ContainerInfo[]> {
    try {
        const res = await childProcessAsync.spawn("docker", [ "ps", "-a", "--no-trunc", "--format", "json" ], {
            encoding: "utf-8",
        });
        const containers: ContainerInfo[] = [];
        const stackNameOf = stackNamer();
        for (const line of (res.stdout?.toString() ?? "").split("\n")) {
            if (line.trim() === "") {
                continue;
            }
            try {
                const container = parseContainer(JSON.parse(line));
                container.project = stackNameOf(container.project);
                containers.push(container);
            } catch (e) {
                // Not JSON
            }
        }
        return containers;
    } catch (e) {
        log.error("hostOverview", e);
        return [];
    }
}

/**
 * CPU, memory and containers of this host
 * @returns Overview
 */
export async function getHostOverview(): Promise<HostOverview> {
    const [ percent, mem, containers ] = await Promise.all([ cpuPercent(), memory(), listContainers() ]);
    return {
        cpu: {
            percent,
            cores: os.cpus().length,
            load: os.loadavg()[0],
        },
        memory: mem,
        containers,
    };
}
