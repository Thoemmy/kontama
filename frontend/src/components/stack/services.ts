/**
 * Helpers for the live service data on the stack page.
 *
 * The page polls two lists every 5 seconds (pages/Compose.vue):
 * - serviceStatusList: per service, its containers from `docker compose ps`,
 *   as `{ name, status }`, where status is the health when the service has a
 *   healthcheck, otherwise the state (running, exited, ...)
 * - dockerStats: `docker stats` per container name (CPUPerc, MemUsage, ...)
 */

import { dockerSize } from "../hostData";

export interface ContainerStatus {
    name: string;
    status: string;
}

/** One line of `docker stats --format json` */
export interface ContainerStats {
    Name: string;
    CPUPerc: string;
    MemUsage: string;
    MemPerc: string;
    NetIO: string;
    BlockIO: string;
}

/** States that count as up */
const UP_STATES = [ "running", "healthy" ];

/**
 * The containers of a service
 * @param statusList serviceStatusList of the stack
 * @param service Service name
 * @returns Its containers, possibly none
 */
export function serviceContainers(statusList: Record<string, unknown>, service: string): ContainerStatus[] {
    const list = statusList?.[service];
    return Array.isArray(list) ? list as ContainerStatus[] : [];
}

/**
 * A service's state, from its first container; undefined when it has none
 * @param statusList serviceStatusList of the stack
 * @param service Service name
 * @returns State
 */
export function serviceState(statusList: Record<string, unknown>, service: string): string | undefined {
    return serviceContainers(statusList, service)[0]?.status;
}

/**
 * Whether a state counts as up
 * @param state State from serviceState()
 * @returns Up
 */
export function isUp(state: string | undefined): boolean {
    return state !== undefined && UP_STATES.includes(state);
}

/**
 * Stats for each of a service's containers that has some
 * @param statusList serviceStatusList of the stack
 * @param stats dockerStats of the host
 * @param service Service name
 * @returns Stats, sorted by container name
 */
export function serviceStats(statusList: Record<string, unknown>, stats: Record<string, unknown>, service: string): ContainerStats[] {
    return serviceContainers(statusList, service)
        .map(container => stats?.[container.name] as ContainerStats | undefined)
        .filter((stat): stat is ContainerStats => !!stat)
        .sort((a, b) => a.Name.localeCompare(b.Name));
}

/**
 * Total CPU of some containers, as `docker stats` reports it (100 = one core)
 * @param stats Stats from serviceStats()
 * @returns Percent, or undefined without stats
 */
export function cpuPercent(stats: ContainerStats[]): number | undefined {
    if (stats.length === 0) {
        return undefined;
    }
    return stats.reduce((sum, stat) => sum + (parseFloat(stat.CPUPerc) || 0), 0);
}

/**
 * Memory in use, the part before the slash of MemUsage ("842MiB / 15.5GiB"),
 * in the app's format ("883 MB")
 * @param stat Stats of one container
 * @returns Memory in use
 */
export function memoryUsed(stat: ContainerStats): string {
    const used = stat.MemUsage?.split("/")[0].trim() ?? "";
    return used ? dockerSize(used) : "";
}
