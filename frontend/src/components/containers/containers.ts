/** Containers without a stack, as the server lists them (backend/containers.ts) */

export interface PortMapping {
    ip: string;
    host: string;
    container: string;
}

export interface StandaloneContainer {
    id: string;
    name: string;
    image: string;
    state: string;
    health: string;
    ports: PortMapping[];
    /** Volumes without a name of their own */
    anonymousVolumes: string[];
    /** Started with --rm: Docker removes it when it stops */
    autoRemove: boolean;
    /** Kontama itself or an agent */
    own: boolean;
}

/** A container with its host and what `docker stats` says */
export interface ContainerRow extends StandaloneContainer {
    key: string;
    endpoint: string;
    host: string;
    cpu: number | undefined;
    memory: number | undefined;
}

export type ContainerAction = "startContainer" | "stopContainer" | "restartContainer";

/**
 * Whether a container has something to stop
 * @param container Container
 * @returns Running, restarting or paused
 */
export function isActive(container: StandaloneContainer): boolean {
    return [ "running", "restarting", "paused" ].includes(container.state);
}

/**
 * The state to show: the healthcheck's while it runs
 * @param container Container
 * @returns State for DkStatus
 */
export function shownState(container: StandaloneContainer): string {
    return container.state === "running" && container.health !== "" && container.health !== "none" ? container.health : container.state;
}

/**
 * A published port in words
 * @param port Port
 * @returns e.g. "8080 → 80/tcp"
 */
export function portText(port: PortMapping): string {
    const ip = port.ip.includes(":") ? `[${port.ip}]` : port.ip;
    return `${ip ? ip + ":" : ""}${port.host || "?"} → ${port.container}`;
}
