import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket } from "../util-server";
import { AgentSocket } from "../../common/agent-socket";
import { createNetwork, listNetworksForPage, NetworkOptions, pruneNetworks, removeNetwork } from "../networks";

/** The Networks page, per host (each agent answers for its own) */
export class NetworkSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {
        agentSocket.on("networkList", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    networks: await listNetworksForPage(server),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("createNetwork", async (options : unknown, callback) => {
            try {
                checkLogin(socket);
                await createNetwork((typeof options === "object" && options !== null ? options : {}) as NetworkOptions);
                callbackResult({
                    ok: true,
                    msg: "networkCreated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("removeNetwork", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                await removeNetwork(name);
                callbackResult({
                    ok: true,
                    msg: "networkRemoved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Remove the stacks' networks nothing is attached to (see prunable)
        agentSocket.on("pruneNetworks", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    removed: await pruneNetworks(server),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
