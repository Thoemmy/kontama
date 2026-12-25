import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket } from "../util-server";
import { AgentSocket } from "../../common/agent-socket";
import { recordUserActivity } from "../activity";
import { joinContainerLogs, leaveContainerLogs, listStandaloneContainers, removeStandaloneContainer, startStandaloneContainer, stopStandaloneContainer } from "../containers";
import { optionsAndCallback, overrideOf } from "./docker-socket-handler";

/** Containers without a stack, per host (each agent answers for its own) */
export class ContainerSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {
        agentSocket.on("containerList", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    containers: await listStandaloneContainers(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // (name, callback) or (name, { force, reason }, callback)
        agentSocket.on("startContainer", async (name : unknown, ...rest : unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);
                const container = await startStandaloneContainer(name, "start", { socket,
                    ...overrideOf(options) });
                await recordUserActivity(socket, "", "start_container", container);
                callbackResult({
                    ok: true,
                    msg: "Started",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("stopContainer", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                const container = await stopStandaloneContainer(name);
                await recordUserActivity(socket, "", "stop_container", container);
                callbackResult({
                    ok: true,
                    msg: "Stopped",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // (name, callback) or (name, { force, reason }, callback)
        agentSocket.on("restartContainer", async (name : unknown, ...rest : unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);
                const container = await startStandaloneContainer(name, "restart", { socket,
                    ...overrideOf(options) });
                await recordUserActivity(socket, "", "restart_container", container);
                callbackResult({
                    ok: true,
                    msg: "Restarted",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Recorded in the audit log (audit.ts)
        agentSocket.on("removeContainer", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                await removeStandaloneContainer(name);
                callbackResult({
                    ok: true,
                    msg: "containerRemoved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Follow a container's log; the browser then joins the terminal
        agentSocket.on("containerLogs", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    terminal: await joinContainerLogs(server, socket, name),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("leaveContainerLogs", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                leaveContainerLogs(socket, name);
                callbackResult({ ok: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
