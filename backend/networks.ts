/**
 * The networks of this host for the Networks page: driver, subnets, which
 * containers are attached (and whether they run), the stack a network
 * belongs to; creating, removing and pruning networks.
 */
import childProcessAsync from "promisify-child-process";
import { stackNamer } from "./stack-names";
import { ValidationError } from "./util-server";
import { KontamaServer } from "./kontama-server";
import { externalNetworkNames } from "./stack-files";

export interface NetworkUser {
    container: string;
    /** Compose project (stack), "" when not from compose */
    project: string;
    service: string;
    running: boolean;
    /** IPv4 address in this network, "" when not running */
    ip: string;
}

/** in use: a running container is attached; idle: only stopped ones; unused: none */
export type NetworkStatus = "inUse" | "idle" | "unused";

export interface NetworkInfo {
    id: string;
    name: string;
    driver: string;
    scope: string;
    createdAt: string;
    subnets: { subnet: string; gateway: string }[];
    internal: boolean;
    attachable: boolean;
    ipv6: boolean;
    /** Stack compose made it for, "" otherwise */
    project: string;
    users: NetworkUser[];
    status: NetworkStatus;
    /** bridge, host, none: Docker's own, can't be removed */
    builtin: boolean;
    /** "Remove unused networks" would take it (see prunable) */
    prunable?: boolean;
}

const BUILTIN = [ "bridge", "host", "none" ];
const NETWORK_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const CIDR = /^[0-9a-fA-F:.]+\/\d{1,3}$/;
const IP = /^[0-9a-fA-F:.]+$/;

/**
 * Throw unless the name is a valid network name
 * @param name Name
 */
function checkNetworkName(name: unknown): asserts name is string {
    if (typeof name !== "string" || !NETWORK_NAME.test(name) || name.length > 255) {
        throw new ValidationError("Invalid network name");
    }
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
 * The networks each container is attached to, stopped containers included
 * @returns Users by network name
 */
async function attachments(): Promise<Map<string, NetworkUser[]>> {
    const users = new Map<string, NetworkUser[]>();
    const ids = await childProcessAsync.spawn("docker", [ "ps", "-a", "-q", "--no-trunc" ], {
        encoding: "utf-8",
    });
    const idList = (ids.stdout?.toString() ?? "").split("\n").map(id => id.trim()).filter(id => id !== "");
    if (idList.length === 0) {
        return users;
    }
    const res = await childProcessAsync.spawn("docker", [ "inspect", ...idList ], {
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
    });
    const list = JSON.parse(res.stdout?.toString() || "[]");
    const stackNameOf = stackNamer();
    for (const obj of Array.isArray(list) ? list : []) {
        const labels = obj.Config?.Labels ?? {};
        const running = obj.State?.Running === true;
        const networks = (obj.NetworkSettings?.Networks ?? {}) as Record<string, { IPAddress?: string }>;
        for (const [ network, settings ] of Object.entries(networks)) {
            const entry = users.get(network) ?? [];
            entry.push({
                container: String(obj.Name ?? "").replace(/^\//, ""),
                project: stackNameOf(String(labels["com.docker.compose.project"] ?? "")),
                service: String(labels["com.docker.compose.service"] ?? ""),
                running,
                ip: running ? String(settings?.IPAddress ?? "") : "",
            });
            users.set(network, entry);
        }
    }
    return users;
}

/**
 * Every network of this host
 * @returns Networks, by name
 */
export async function listNetworks(): Promise<NetworkInfo[]> {
    const ids = await childProcessAsync.spawn("docker", [ "network", "ls", "-q", "--no-trunc" ], {
        encoding: "utf-8",
    });
    const idList = (ids.stdout?.toString() ?? "").split("\n").map(id => id.trim()).filter(id => id !== "");
    const [ inspected, users ] = await Promise.all([
        idList.length > 0 ? childProcessAsync.spawn("docker", [ "network", "inspect", ...idList ], {
            encoding: "utf-8",
            maxBuffer: 32 * 1024 * 1024,
        }).then(res => JSON.parse(res.stdout?.toString() || "[]")) : Promise.resolve([]),
        attachments(),
    ]);

    const stackNameOf = stackNamer();
    return (Array.isArray(inspected) ? inspected : []).map((obj: Record<string, unknown>) => {
        const name = String(obj.Name ?? "");
        const labels = (obj.Labels ?? {}) as Record<string, string>;
        const attached = users.get(name) ?? [];
        const ipam = (obj.IPAM ?? {}) as { Config?: { Subnet?: string; Gateway?: string }[] };
        const status: NetworkStatus = attached.some(user => user.running) ? "inUse" : attached.length > 0 ? "idle" : "unused";
        return {
            id: String(obj.Id ?? ""),
            name,
            driver: String(obj.Driver ?? ""),
            scope: String(obj.Scope ?? "local"),
            createdAt: typeof obj.Created === "string" ? new Date(obj.Created).toISOString() : "",
            subnets: (ipam.Config ?? []).filter(cfg => cfg.Subnet).map(cfg => ({ subnet: String(cfg.Subnet),
                gateway: String(cfg.Gateway ?? "") })),
            internal: obj.Internal === true,
            attachable: obj.Attachable === true,
            ipv6: obj.EnableIPv6 === true,
            project: stackNameOf(labels["com.docker.compose.project"] ?? ""),
            users: attached.sort((a, b) => a.container.localeCompare(b.container)),
            status,
            builtin: BUILTIN.includes(name),
        };
    }).sort((a, b) => a.name.localeCompare(b.name));
}

export interface NetworkOptions {
    name?: unknown;
    subnet?: unknown;
    gateway?: unknown;
    internal?: unknown;
    attachable?: unknown;
}

/**
 * Create a bridge network
 * @param options Name; optional subnet (CIDR) and gateway; internal (no outside access); attachable
 */
export async function createNetwork(options: NetworkOptions): Promise<void> {
    const { name, subnet, gateway } = options;
    checkNetworkName(name);
    const args = [ "network", "create", "--driver", "bridge" ];
    if (subnet !== undefined && subnet !== "") {
        if (typeof subnet !== "string" || !CIDR.test(subnet)) {
            throw new ValidationError("The subnet must look like 172.30.0.0/16");
        }
        args.push("--subnet", subnet);
    }
    if (gateway !== undefined && gateway !== "") {
        if (typeof gateway !== "string" || !IP.test(gateway)) {
            throw new ValidationError("The gateway must be an IP address");
        }
        if (!subnet) {
            throw new ValidationError("A gateway needs a subnet");
        }
        args.push("--gateway", gateway);
    }
    if (options.internal === true) {
        args.push("--internal");
    }
    if (options.attachable === true) {
        args.push("--attachable");
    }
    args.push(name);
    try {
        await childProcessAsync.spawn("docker", args, {
            encoding: "utf-8",
        });
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
}

/**
 * Remove a network. Docker refuses one with running containers attached.
 * @param name Name
 */
export async function removeNetwork(name: unknown): Promise<void> {
    checkNetworkName(name);
    if (BUILTIN.includes(name)) {
        throw new ValidationError(`${name} is one of Docker's own networks`);
    }
    try {
        await childProcessAsync.spawn("docker", [ "network", "rm", name ], {
            encoding: "utf-8",
        });
    } catch (e) {
        throw new ValidationError(dockerError(e));
    }
}

/**
 * The networks with whether "Remove unused networks" would take each
 * @param server Server
 * @returns Networks
 */
export async function listNetworksForPage(server: KontamaServer): Promise<NetworkInfo[]> {
    const [ networks, external ] = await Promise.all([ listNetworks(), externalNetworkNames(server) ]);
    return networks.map(net => ({ ...net,
        prunable: prunable(net, external) }));
}

/**
 * Whether "Remove unused networks" may take a network: compose made it for
 * a stack, no container is attached, and no stack declares it as external.
 * Networks made by hand or by other tools (a shared proxy network, kind,
 * CI runners) are left alone; they can still be removed one by one.
 * @param net Network
 * @param external Names stacks declare as external
 * @returns True when it may go
 */
export function prunable(net: NetworkInfo, external: Set<string>): boolean {
    return !net.builtin && net.status === "unused" && net.project !== "" && !external.has(net.name);
}

/**
 * Remove the networks prunable() allows. Not "docker network prune": that
 * also takes shared external networks while their stacks are down.
 * @param server Server
 * @returns Names of the removed networks
 */
export async function pruneNetworks(server: KontamaServer): Promise<string[]> {
    const external = await externalNetworkNames(server);
    const removed: string[] = [];
    const failed: string[] = [];
    for (const net of (await listNetworks()).filter(net => prunable(net, external))) {
        try {
            await removeNetwork(net.name);
            removed.push(net.name);
        } catch (e) {
            failed.push(`${net.name}: ${e instanceof Error ? e.message : e}`);
        }
    }
    if (removed.length === 0 && failed.length > 0) {
        throw new ValidationError(failed.join("; "));
    }
    return removed;
}
