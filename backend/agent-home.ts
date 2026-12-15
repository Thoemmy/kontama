/**
 * Agent side of headless agents: the connection to the control plane.
 *
 * The agent dials KONTAMA_CONTROL_URL/agent-link: the first time with
 * KONTAMA_JOIN_TOKEN, then with the id and secret it got back, kept in the
 * data directory. For each browser session the control plane opens, the
 * agent opens a local connection to its own server (127.0.0.1, bridge
 * secret) and passes events both ways (agent-links.ts on the other side).
 */
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { io, Socket as SocketClient } from "socket.io-client";
import { log } from "./log";
import { envSetting } from "./env";
import { getBridgeSecret } from "./agent-mode";
import { CHUNK_TIMEOUT_MS, isTransferPath, LinkRequest, sendChunks } from "./agent-stream";
import { selfUpdate } from "./agent-update";
import type { KontamaServer } from "./kontama-server";

interface Credentials {
    controlUrl: string;
    id: number;
    endpoint: string;
    secret: string;
}

type Ack = (...args: unknown[]) => void;

/**
 * Where the agent keeps its id and secret
 * @param server Kontama server
 * @returns Path
 */
function credentialsPath(server: KontamaServer) {
    return path.join(server.config.dataDir, "agent-credentials.json");
}

/**
 * The saved id and secret, if any
 * @param server Kontama server
 * @returns Credentials or undefined
 */
function readCredentials(server: KontamaServer): Credentials | undefined {
    try {
        const data = JSON.parse(fs.readFileSync(credentialsPath(server), "utf8"));
        if (typeof data.id === "number" && typeof data.secret === "string") {
            return data;
        }
    } catch {
        // Not joined yet
    }
    return undefined;
}

/**
 * Connect to the control plane and serve its sessions
 * @param server Kontama server, listening on its local port
 * @param version Version of this agent
 */
export function startAgentHome(server: KontamaServer, version: string) {
    const controlUrl = (envSetting("CONTROL_URL") ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(controlUrl)) {
        log.error("agent", "KONTAMA_CONTROL_URL is missing: set it to the address of your main Kontama, e.g. https://kontama.example.com");
        process.exit(1);
    }

    let saved = readCredentials(server);
    if (saved && saved.controlUrl !== controlUrl) {
        log.warn("agent", "KONTAMA_CONTROL_URL changed: joining again with KONTAMA_JOIN_TOKEN");
        saved = undefined;
    }
    const joinToken = envSetting("JOIN_TOKEN") ?? "";
    if (!saved && !joinToken) {
        log.error("agent", "Not joined yet and KONTAMA_JOIN_TOKEN is missing: create one on the main Kontama under Settings → Hosts → Install agent");
        process.exit(1);
    }

    const sessions = new Map<string, SocketClient>();
    const hostname = os.hostname();
    const link = io(controlUrl + "/agent-link", {
        transports: [ "websocket" ],
        reconnectionDelay: 1000,
        reconnectionDelayMax: 60000,
        auth: (callback) => {
            callback(saved
                ? { id: saved.id,
                    secret: saved.secret,
                    version,
                    hostname }
                : { token: joinToken,
                    version,
                    hostname });
        },
    });

    link.on("connect", () => {
        log.info("agent", `Connected to ${controlUrl}` + (saved ? ` as ${saved.endpoint}` : ""));
    });

    // Why the main Kontama ended the connection, if it said so
    let stopped = "";
    // A refused key falls back to the join token once
    let triedToken = false;
    const retry = (seconds: number) => setTimeout(() => {
        if (!stopped && !link.connected) {
            link.connect();
        }
    }, seconds * 1000);

    link.on("connect_error", (err) => {
        log.warn("agent", `Cannot reach ${controlUrl}: ${err.message}`);
        if (err.message === "agentUnknown" && saved && joinToken && !triedToken) {
            // Removed and added again: the new join token in the compose file wins over the old key
            triedToken = true;
            saved = undefined;
            log.info("agent", "The saved key was refused: joining again with KONTAMA_JOIN_TOKEN");
            link.connect();
        } else if ([ "joinTokenInvalid", "agentUnknown" ].includes(err.message)) {
            stopped = err.message;
            log.error("agent", err.message === "joinTokenInvalid"
                ? "The join token is unknown, used or expired: create a new one on the main Kontama"
                : "The main Kontama doesn't know this agent (removed?): add it again with a new join token");
        } else if (!link.active) {
            // Refused by the server for another reason: socket.io gives up, so try again later
            retry(30);
        }
    });

    link.on("removed", () => {
        stopped = "removed";
        log.error("agent", "This agent was removed on the main Kontama: add it again with a new join token");
    });

    link.on("replaced", () => {
        stopped = "replaced";
        log.error("agent", "Another agent with the same key connected to the main Kontama (a copied data folder?): this one stops");
    });

    link.on("joined", (data: { id: number; endpoint: string; secret: string }) => {
        saved = { controlUrl,
            id: data.id,
            endpoint: data.endpoint,
            secret: data.secret };
        fs.writeFileSync(credentialsPath(server), JSON.stringify(saved, null, 2), { mode: 0o600 });
        log.info("agent", `Joined as ${data.endpoint}; the join token is no longer needed`);
    });

    link.on("disconnect", (reason) => {
        log.warn("agent", `Disconnected from ${controlUrl}: ${reason}`);
        // socket.io reconnects by itself, except when the server ended the connection
        if (reason === "io server disconnect") {
            retry(5);
        }
        for (const client of sessions.values()) {
            client.disconnect();
        }
        sessions.clear();
    });

    // The main Kontama asks this agent to pull its image and restart with it
    link.on("selfUpdate", async (ack: Ack) => {
        try {
            ack(await selfUpdate());
        } catch (e) {
            log.error("agent", `Update failed: ${e instanceof Error ? e.message : e}`);
            ack({ ok: false,
                msg: e instanceof Error ? e.message : String(e) });
        }
    });

    // The main Kontama gives this agent a new key; it stores the key's hash once this answers
    link.on("rekey", (secret: string, ack: Ack) => {
        if (!saved || typeof secret !== "string" || secret.length < 32) {
            ack({ ok: false,
                msg: "Not joined" });
            return;
        }
        try {
            const next = { ...saved,
                secret };
            fs.writeFileSync(credentialsPath(server), JSON.stringify(next, null, 2), { mode: 0o600 });
            saved = next;
            log.info("agent", "Got a new key from the main Kontama");
            ack({ ok: true });
        } catch (e) {
            ack({ ok: false,
                msg: e instanceof Error ? e.message : String(e) });
        }
    });

    // A browser session on the control plane: open a local connection for it
    link.on("open", (sid: string, who: { username?: string; role?: string }, ack: Ack) => {
        sessions.get(sid)?.disconnect();
        const local = io(`http://127.0.0.1:${server.localPort}`, {
            transports: [ "websocket" ],
            reconnection: false,
            extraHeaders: {
                endpoint: saved?.endpoint ?? "agent",
                "x-kontama-bridge": getBridgeSecret(),
            },
        });
        sessions.set(sid, local);
        let answered = false;
        const answer = (res: { ok: boolean; msg?: string }) => {
            if (!answered) {
                answered = true;
                ack(res);
            }
        };
        local.on("connect", () => {
            local.emit("agentBridgeLogin", getBridgeSecret(), who, (res: { ok: boolean; msg?: string }) => answer(res));
        });
        local.on("connect_error", (err) => {
            sessions.delete(sid);
            answer({ ok: false,
                msg: err.message });
        });
        local.onAny((event: string, ...args: unknown[]) => {
            link.emit("event", sid, event, ...args);
        });
        local.on("disconnect", () => {
            if (sessions.get(sid) === local) {
                sessions.delete(sid);
            }
        });
    });

    link.on("call", (sid: string, ...args: unknown[]) => {
        const local = sessions.get(sid);
        if (local?.connected) {
            local.emit(...(args as [string, ...unknown[]]));
        } else {
            const ack = args[args.length - 1];
            if (typeof ack === "function") {
                ack({ ok: false,
                    msg: "Session closed" });
            }
        }
    });

    link.on("close", (sid: string) => {
        sessions.get(sid)?.disconnect();
        sessions.delete(sid);
    });

    serveTransfers(server, link);
}

/**
 * Downloads and uploads the main Kontama passes on (agent-stream.ts): each
 * is an HTTP request to this agent's own transfer routes on 127.0.0.1
 * @param server Kontama server
 * @param link Connection to the main Kontama
 */
function serveTransfers(server: KontamaServer, link: SocketClient) {
    const uploads = new Map<string, http.ClientRequest>();

    link.on("httpRequest", (rid: string, request: LinkRequest, ack: Ack) => {
        if (typeof rid !== "string" || !request || ![ "GET", "PUT" ].includes(request.method) || !isTransferPath(request.path)) {
            ack({ ok: false,
                msg: "Not a transfer" });
            return;
        }
        const headers: Record<string, string> = { "x-kontama-bridge": getBridgeSecret() };
        for (const name of [ "content-type", "content-length" ]) {
            if (typeof request.headers?.[name] === "string") {
                headers[name] = request.headers[name];
            }
        }
        const local = http.request({
            host: "127.0.0.1",
            port: server.localPort,
            method: request.method,
            path: request.path,
            headers,
        }, async (res) => {
            uploads.delete(rid);
            try {
                link.emit("httpResponse", rid, res.statusCode ?? 500, {
                    "content-type": res.headers["content-type"] ?? "",
                    "content-length": res.headers["content-length"] ?? "",
                    "content-disposition": res.headers["content-disposition"] ?? "",
                });
                await sendChunks(res, async (chunk) => {
                    const answer = await link.timeout(CHUNK_TIMEOUT_MS).emitWithAck("httpData", rid, chunk);
                    if (answer !== true) {
                        throw new Error("The download was stopped");
                    }
                });
                link.emit("httpDone", rid);
            } catch (e) {
                res.destroy();
                link.emit("httpFailed", rid, e instanceof Error ? e.message : String(e));
            }
        });
        local.on("error", (e) => {
            uploads.delete(rid);
            link.emit("httpFailed", rid, e.message);
        });
        if (request.method === "PUT") {
            uploads.set(rid, local);
        } else {
            local.end();
        }
        ack({ ok: true });
    });

    // Upload: chunks of the body, each confirmed once written
    link.on("httpChunk", (rid: string, chunk: unknown, ack: Ack) => {
        const local = uploads.get(rid);
        if (!local || !Buffer.isBuffer(chunk)) {
            ack(false);
            return;
        }
        local.write(chunk, () => ack(true));
    });

    link.on("httpEnd", (rid: string) => {
        uploads.get(rid)?.end();
    });

    link.on("httpAbort", (rid: string) => {
        uploads.get(rid)?.destroy();
        uploads.delete(rid);
    });
}
