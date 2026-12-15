/**
 * Control plane side of headless agents.
 *
 * An agent dials home to the namespace /agent-link: the first time with a
 * one-time join token, after that with its id and secret. One connection
 * per agent carries all browser sessions: each session of a signed-in user
 * opens a LinkClient, which the agent answers with a local connection to its
 * own server (agent-home.ts). LinkClient looks like the socket.io client
 * AgentManager uses for full instances, so the rest of the app doesn't care
 * which kind of host it talks to.
 */
import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import { R } from "redbean-node";
import type { Namespace, Socket } from "socket.io";
import { log } from "./log";
import { newSecret, secretHash, secretMatches } from "./agent-mode";
import { recordAudit } from "./audit";
import type { KontamaServer } from "./kontama-server";
import type { KontamaSocket } from "./util-server";
import type { Role } from "./permissions";

/** How long a join token stays valid */
export const JOIN_TOKEN_HOURS = 24;

/** Endpoints are short names: they show in addresses and lists */
const ENDPOINT = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

type Handler = (...args: unknown[]) => void;

/** Open agent connections, by endpoint */
class AgentLinkRegistry extends EventEmitter {
    links = new Map<string, Socket>();
    /** Browser sessions opened on an agent, by session id */
    sessions = new Map<string, LinkClient>();
}

export const agentLinks = new AgentLinkRegistry();
agentLinks.setMaxListeners(0);

/**
 * Turn a name into an endpoint: lower case, letters, digits and dashes
 * @param name Name typed by the admin
 * @returns Endpoint, or "" when nothing is left
 */
export function endpointFromName(name: string) {
    return name.toLowerCase()
        .normalize("NFKD").replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32)
        .replace(/-+$/, "");
}

/**
 * A new join token for an agent
 * @param name Name of the host, also the source of its endpoint
 * @param createdBy User who asked
 * @returns The token (shown once), the endpoint and when the token expires
 */
export async function createJoinToken(name: unknown, createdBy: string) {
    if (typeof name !== "string" || name.trim() === "") {
        throw new Error("agentNameRequired");
    }
    const endpoint = endpointFromName(name.trim());
    if (!ENDPOINT.test(endpoint)) {
        throw new Error("agentNameInvalid");
    }
    const taken = await R.knex("agent").select("url");
    if (taken.some((row: { url: string }) => endpointOfUrl(row.url) === endpoint)) {
        throw new Error("agentNameTaken");
    }
    const now = new Date();
    // An open token for the same name is replaced
    await R.knex("agent_join_token").where({ endpoint }).whereNull("used_at").delete();
    const token = newSecret("kj_");
    await R.knex("agent_join_token").insert({
        token_hash: secretHash(token),
        endpoint,
        name: name.trim().slice(0, 255),
        created_by: createdBy,
        created_at: now,
        expires_at: new Date(now.getTime() + JOIN_TOKEN_HOURS * 3600 * 1000),
    });
    return {
        token,
        endpoint,
        expiresAt: new Date(now.getTime() + JOIN_TOKEN_HOURS * 3600 * 1000).toISOString(),
    };
}

/**
 * The endpoint of a host's URL: host:port for an instance, the name for an agent
 * @param url URL as stored
 * @returns Endpoint
 */
export function endpointOfUrl(url: string) {
    try {
        return new URL(url).host;
    } catch {
        return "";
    }
}

interface LinkAuth {
    token?: unknown;
    id?: unknown;
    secret?: unknown;
    version?: unknown;
    hostname?: unknown;
}

/**
 * Accept agents on /agent-link
 * @param server Kontama server
 */
export function startAgentLinks(server: KontamaServer) {
    const ns: Namespace = server.io.of("/agent-link");

    ns.use(async (socket, next) => {
        const auth = (socket.handshake.auth ?? {}) as LinkAuth;
        const address = await server.getClientIP(socket);
        try {
            if (typeof auth.token === "string") {
                // First start: trade the join token for an id and a secret
                const row = await R.knex("agent_join_token").where({ token_hash: secretHash(auth.token) }).first();
                if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
                    log.warn("agent-link", `Join refused (token unknown, used or expired), IP: ${address}`);
                    recordAudit({ action: "agent_join_refused",
                        username: "",
                        ip: address,
                        ok: false,
                        target: row?.endpoint ?? "" });
                    return next(new Error("joinTokenInvalid"));
                }
                const secret = newSecret("ks_");
                const [ id ] = await R.knex("agent").insert({
                    url: "agent://" + row.endpoint,
                    username: "",
                    password: "",
                    name: row.name ?? "",
                    kind: "agent",
                    secret_hash: secretHash(secret),
                    active: true,
                });
                await R.knex("agent_join_token").where({ id: row.id }).update({ used_at: new Date() });
                socket.data.endpoint = row.endpoint;
                socket.data.agentId = id;
                socket.data.joined = { id,
                    endpoint: row.endpoint,
                    secret };
                recordAudit({ action: "agent_joined",
                    username: row.created_by ?? "",
                    ip: address,
                    ok: true,
                    target: row.endpoint,
                    detail: { name: row.name ?? "",
                        hostname: String(auth.hostname ?? "") } });
            } else {
                const row = typeof auth.id === "number" ? await R.knex("agent").where({ id: auth.id,
                    kind: "agent" }).first() : undefined;
                if (!row || !secretMatches(auth.secret, row.secret_hash)) {
                    log.warn("agent-link", `Agent refused (unknown or removed), IP: ${address}`);
                    return next(new Error("agentUnknown"));
                }
                socket.data.endpoint = endpointOfUrl(row.url);
                socket.data.agentId = row.id;
            }
            socket.data.version = String(auth.version ?? "").slice(0, 64);
            socket.data.hostname = String(auth.hostname ?? "").slice(0, 255);
            next();
        } catch (e) {
            log.error("agent-link", e);
            next(new Error("agentLinkError"));
        }
    });

    ns.on("connection", async (socket) => {
        const endpoint: string = socket.data.endpoint;
        const old = agentLinks.links.get(endpoint);
        if (old && old.id !== socket.id) {
            // Another process with the same key: the newer one wins
            old.emit("replaced");
            setTimeout(() => old.disconnect(true), 250);
        }
        agentLinks.links.set(endpoint, socket);
        log.info("agent-link", `Agent ${endpoint} connected (${socket.data.hostname || "?"}, ${socket.data.version || "?"})`);
        await R.knex("agent").where({ id: socket.data.agentId }).update({
            last_seen: new Date(),
            version: socket.data.version,
            hostname: socket.data.hostname,
        });

        if (socket.data.joined) {
            socket.emit("joined", socket.data.joined);
            delete socket.data.joined;
            // A new host: every signed-in browser lists it and opens a session
            for (const raw of server.io.sockets.sockets.values()) {
                const browser = raw as KontamaSocket;
                if (browser.userID) {
                    browser.instanceManager.connectAll();
                    browser.instanceManager.sendAgentList();
                }
            }
        }

        socket.on("event", (sid: unknown, ...args: unknown[]) => {
            const client = typeof sid === "string" ? agentLinks.sessions.get(sid) : undefined;
            if (client && client.endpoint === endpoint) {
                client.receive(args);
            }
        });

        socket.on("disconnect", async () => {
            if (agentLinks.links.get(endpoint) === socket) {
                agentLinks.links.delete(endpoint);
                log.info("agent-link", `Agent ${endpoint} disconnected`);
                await R.knex("agent").where({ id: socket.data.agentId }).update({ last_seen: new Date() }).catch(() => undefined);
                agentLinks.emit("down", endpoint);
            }
        });

        agentLinks.emit("up", endpoint);
    });
}

/**
 * Drop the connection of a removed agent; its secret no longer works
 * @param endpoint Endpoint
 */
export function kickAgent(endpoint: string) {
    const link = agentLinks.links.get(endpoint);
    // Say why first, then hang up
    link?.emit("removed");
    setTimeout(() => link?.disconnect(true), 250);
}

/**
 * Whether an agent is connected now
 * @param endpoint Endpoint
 * @returns Connected
 */
export function agentOnline(endpoint: string) {
    return agentLinks.links.has(endpoint);
}

/**
 * One browser session on a headless agent. Has the parts of a socket.io
 * client that AgentManager uses: connected, on, emit, disconnect.
 */
export class LinkClient {
    readonly sid = randomUUID();
    readonly endpoint: string;
    connected = false;
    private handlers = new Map<string, Handler[]>();
    private closed = false;
    private who: () => Promise<{ username: string; role: Role | undefined }>;
    private onUp = (endpoint: string) => endpoint === this.endpoint && this.open();
    private onDown = (endpoint: string) => endpoint === this.endpoint && this.lost();

    /**
     * @param endpoint Agent endpoint
     * @param who The signed-in user, asked each time a session opens
     */
    constructor(endpoint: string, who: () => Promise<{ username: string; role: Role | undefined }>) {
        this.endpoint = endpoint;
        this.who = who;
        agentLinks.sessions.set(this.sid, this);
        agentLinks.on("up", this.onUp);
        agentLinks.on("down", this.onDown);
        // Let the caller add its handlers first
        setImmediate(() => this.open());
    }

    on(event: string, handler: Handler) {
        this.handlers.set(event, [ ...(this.handlers.get(event) ?? []), handler ]);
        return this;
    }

    private fire(event: string, ...args: unknown[]) {
        for (const handler of this.handlers.get(event) ?? []) {
            handler(...args);
        }
    }

    /**
     * An event from the agent's local server for this session
     * @param args Event name and arguments
     */
    receive(args: unknown[]) {
        const [ event, ...rest ] = args;
        this.fire(String(event), ...rest);
    }

    emit(...args: unknown[]) {
        const link = agentLinks.links.get(this.endpoint);
        if (!link || !this.connected) {
            return this;
        }
        link.emit("call", this.sid, ...args);
        return this;
    }

    private async open() {
        const link = agentLinks.links.get(this.endpoint);
        if (this.closed || !link) {
            if (!link) {
                this.fire("connect_error", new Error("Agent offline"));
            }
            return;
        }
        const who = await this.who();
        link.timeout(30000).emit("open", this.sid, who, (err: unknown, res: { ok?: boolean; msg?: string }) => {
            if (this.closed) {
                return;
            }
            if (err || !res?.ok) {
                log.warn("agent-link", `${this.endpoint}: session not opened: ${err instanceof Error ? err.message : res?.msg}`);
                this.connected = false;
                this.fire("connect_error", new Error("Session not opened"));
                return;
            }
            this.connected = true;
            this.fire("connect");
        });
    }

    private lost() {
        if (this.connected) {
            this.connected = false;
            this.fire("disconnect");
        } else {
            this.fire("connect_error", new Error("Agent offline"));
        }
    }

    disconnect() {
        if (this.closed) {
            return this;
        }
        this.closed = true;
        agentLinks.links.get(this.endpoint)?.emit("close", this.sid);
        agentLinks.sessions.delete(this.sid);
        agentLinks.off("up", this.onUp);
        agentLinks.off("down", this.onDown);
        this.connected = false;
        return this;
    }
}
