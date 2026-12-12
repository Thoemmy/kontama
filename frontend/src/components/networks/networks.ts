/** Networks as the networkList event gives them */
export interface NetworkUser {
    container: string;
    /** Compose project (stack), "" when not from compose */
    project: string;
    service: string;
    running: boolean;
    /** IPv4 address in this network, "" when not running */
    ip: string;
}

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
    status: "inUse" | "idle" | "unused";
    /** bridge, host, none */
    builtin: boolean;
    /** "Remove unused networks" would take it: made by compose, nothing attached, no stack uses it as external */
    prunable?: boolean;
}

/**
 * Whether Kontama lists a stack of that name on the host
 * @param completeStackList The root's stack list
 * @param name Stack name
 * @param endpoint Host
 * @returns Known stack
 */
export function stackKnown(completeStackList: Record<string, unknown> | undefined, name: string, endpoint: string): boolean {
    return Object.prototype.hasOwnProperty.call(completeStackList ?? {}, `${name}_${endpoint}`);
}
