import { SocketHandler } from "../socket-handler.js";
import { KontamaServer } from "../kontama-server";
import { log } from "../log";
import { callbackError, callbackResult, checkLogin, KontamaSocket } from "../util-server";
import { LooseObject } from "../../common/util-common";
import { recordAudit } from "../audit";
import { createJoinToken, endpointOfUrl, rotateAgentKey, selfUpdateAgent } from "../agent-links";
import { R } from "redbean-node";

export class ManageAgentSocketHandler extends SocketHandler {

    create(socket : KontamaSocket, server : KontamaServer) {
        // addAgent
        socket.on("addAgent", async (requestData : unknown, callback : unknown) => {
            try {
                log.debug("manage-agent-socket-handler", "addAgent");
                checkLogin(socket);

                if (typeof(requestData) !== "object") {
                    throw new Error("Data must be an object");
                }

                let data = requestData as LooseObject;
                let manager = socket.instanceManager;
                await manager.test(data.url, data.username, data.password);
                await manager.add(data.url, data.username, data.password, data.name);

                // connect to the agent
                manager.connect(data.url, data.username, data.password);
                recordAudit({ action: "agent_added",
                    socket,
                    ok: true,
                    target: String(data.url),
                    detail: { name: data.name ?? "",
                        username: data.username ?? "" } });

                // Refresh another sockets
                // It is a bit difficult to control another browser sessions to connect/disconnect agents, so force them to refresh the page will be easier.
                server.disconnectAllSocketClients(undefined, socket.id);
                manager.sendAgentList();

                callbackResult({
                    ok: true,
                    msg: "agentAddedSuccessfully",
                    msgi18n: true,
                }, callback);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        // agentJoinToken: a one-time token for "Install agent"
        socket.on("agentJoinToken", async (requestData : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const data = (requestData && typeof requestData === "object" ? requestData : {}) as LooseObject;
                const user = await R.knex("user").where({ id: socket.userID }).first();
                const result = await createJoinToken(data.name, user?.username ?? "");
                recordAudit({ action: "agent_join_token_created",
                    socket,
                    ok: true,
                    target: result.endpoint,
                    detail: { name: String(data.name ?? "") } });
                callbackResult({ ok: true,
                    ...result }, callback);
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                if ([ "agentNameRequired", "agentNameInvalid", "agentNameTaken" ].includes(msg)) {
                    callbackResult({ ok: false,
                        msg,
                        msgi18n: true }, callback);
                } else {
                    callbackError(e, callback);
                }
            }
        });

        // agentSelfUpdate: a headless agent pulls its image and restarts with it
        socket.on("agentSelfUpdate", async (endpoint : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const row = await headlessAgent(endpoint);
                const res = await selfUpdateAgent(endpointOfUrl(row.url));
                recordAudit({ action: "agent_update_started",
                    socket,
                    ok: !!res.ok,
                    target: String(endpoint),
                    detail: { status: String(res.status ?? res.msg ?? ""),
                        from: row.version ?? "" } });
                if (!res.ok) {
                    callbackResult({ ok: false,
                        msg: String(res.msg ?? ""),
                        msgi18n: !!res.msgi18n }, callback);
                    return;
                }
                callbackResult({ ok: true,
                    status: res.status,
                    msg: res.status === "upToDate" ? "agentUpToDate" : "agentUpdateStarted",
                    msgi18n: true }, callback);
            } catch (e) {
                agentError(e, callback);
            }
        });

        // agentRotateKey: a new key for a headless agent, without joining again
        socket.on("agentRotateKey", async (endpoint : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const row = await headlessAgent(endpoint);
                await rotateAgentKey(endpointOfUrl(row.url));
                recordAudit({ action: "agent_key_rotated",
                    socket,
                    ok: true,
                    target: String(endpoint) });
                callbackResult({ ok: true,
                    msg: "agentKeyRotated",
                    msgi18n: true }, callback);
            } catch (e) {
                agentError(e, callback);
            }
        });

        // removeAgent
        socket.on("removeAgent", async (url : unknown, callback : unknown) => {
            try {
                log.debug("manage-agent-socket-handler", "removeAgent");
                checkLogin(socket);

                if (typeof(url) !== "string") {
                    throw new Error("URL must be a string");
                }

                let manager = socket.instanceManager;
                await manager.remove(url);
                recordAudit({ action: "agent_removed",
                    socket,
                    ok: true,
                    target: url });

                server.disconnectAllSocketClients(undefined, socket.id);
                manager.sendAgentList();

                callbackResult({
                    ok: true,
                    msg: "agentRemovedSuccessfully",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // updateAgent
        socket.on("updateAgent", async (name : string, updatedName : string, callback : unknown) => {
            try {
                log.debug("manage-agent-socket-handler", "updateAgent");
                checkLogin(socket);

                let manager = socket.instanceManager;
                await manager.update(name, updatedName);
                recordAudit({ action: "agent_updated",
                    socket,
                    ok: true,
                    target: String(name),
                    detail: { name: updatedName } });

                server.disconnectAllSocketClients(undefined, socket.id);
                manager.sendAgentList();

                callbackResult({
                    ok: true,
                    msg: "agentUpdatedSuccessfully",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}

/**
 * The row of a headless agent
 * @param endpoint Its endpoint
 * @returns Row
 */
async function headlessAgent(endpoint: unknown) {
    const row = typeof endpoint === "string" && endpoint
        ? await R.knex("agent").where({ url: "agent://" + endpoint,
            kind: "agent" }).first()
        : undefined;
    if (!row) {
        throw new Error("Agent not found");
    }
    return row;
}

/**
 * Answer an error, translated when it is one of ours
 * @param e Error
 * @param callback Callback
 */
function agentError(e: unknown, callback: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if ([ "agentLinkOffline", "agentNoAnswer" ].includes(msg)) {
        callbackResult({ ok: false,
            msg,
            msgi18n: true }, callback);
    } else {
        callbackError(e, callback);
    }
}
