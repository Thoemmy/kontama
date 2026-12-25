import { db } from "../database";
import { LooseObject } from "../../common/util-common";

/** A host, as stored in the `agent` table */
export interface AgentRow {
    id: number;
    url: string;
    username: string;
    password: string;
    name: string | null;
    kind: string;
    last_seen: number | string | null;
    version: string | null;
    hostname: string | null;
}

/**
 * The endpoint (host:port) of a host
 * @param agent The host
 */
export function agentEndpoint(agent : Pick<AgentRow, "url">) : string {
    return new URL(agent.url).host;
}

/**
 * All hosts, by endpoint
 */
export async function getAgentList() : Promise<Record<string, AgentRow>> {
    const list : AgentRow[] = await db("agent");
    const result : Record<string, AgentRow> = {};
    for (const agent of list) {
        result[agentEndpoint(agent)] = agent;
    }
    return result;
}

/**
 * What the browser gets to see of a host: never its password or key
 * @param agent The host
 */
export function agentInfo(agent : AgentRow) : LooseObject {
    return {
        url: agent.url,
        username: agent.username,
        endpoint: agentEndpoint(agent),
        name: agent.name,
        kind: agent.kind === "agent" ? "agent" : "instance",
        lastSeen: agent.last_seen ? new Date(agent.last_seen).toISOString() : undefined,
        version: agent.version || undefined,
        hostname: agent.hostname || undefined,
    };
}
