import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket, ValidationError } from "../util-server";
import { Stack } from "../stack";
import { AgentSocket } from "../../common/agent-socket";
import { markUserAction, recordUserActivity } from "../activity";
import { log } from "../log";
import { VulnScanner } from "../scans";
import { SignatureChecker } from "../signatures";
import { ImageUpdateChecker } from "../image-updates";
import { enforceStack } from "../enforcement";
import { forgetHints, hiddenHints, setHintHidden } from "../compose-hints";
import { imageUsers } from "../stack-hardening";

/**
 * "Go ahead anyway" from the options: force and the admin's reason
 * @param options An event's options
 * @param options.force Go ahead anyway
 * @param options.reason Why
 * @returns { force, reason } for the enforcement check
 */
export function overrideOf(options: { force?: unknown; reason?: unknown }): { force: boolean; reason?: string } {
    return {
        force: options.force === true,
        reason: typeof options.reason === "string" ? options.reason.slice(0, 500) : undefined,
    };
}

/**
 * The last arguments of an event: an optional options object, then the callback
 * @param rest Arguments after the fixed ones
 * @returns Options and callback
 */
export function optionsAndCallback(rest: unknown[]): { options: { force?: unknown; backup?: unknown; reason?: unknown }; callback: unknown } {
    const callback = rest[rest.length - 1];
    const options = rest.length > 1 && typeof rest[0] === "object" && rest[0] !== null ? rest[0] as { force?: unknown; backup?: unknown; reason?: unknown } : {};
    return {
        options,
        callback,
    };
}

export class DockerSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {
        // Do not call super.create()

        agentSocket.on("deployStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown, ...rest : unknown[]) => {
            // (…, callback) or (…, { force }, callback)
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);
                markUserAction(String(name));
                const stack = await this.saveStack(server, name, composeYAML, composeENV, isAdd);
                await enforceStack(server, stack, "deploy", { socket,
                    ...overrideOf(options) });
                await stack.deploy(socket);
                server.sendStackList();
                await recordUserActivity(socket, String(name), "deploy");
                callbackResult({
                    ok: true,
                    msg: "Deployed",
                    msgi18n: true,
                }, callback);
                stack.joinCombinedTerminal(socket);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("saveStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown, callback) => {
            try {
                checkLogin(socket);
                markUserAction(String(name));
                await this.saveStack(server, name, composeYAML, composeENV, isAdd);
                await recordUserActivity(socket, String(name), "save");
                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Compose hints hidden for a stack (compose-hints.ts)
        agentSocket.on("composeHintsHidden", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    hidden: await hiddenHints(name),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The user each image runs as, for the root check (stack-hardening.ts)
        agentSocket.on("imageUsers", async (refs : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    users: await imageUsers(refs),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("setComposeHintHidden", async (name : unknown, id : unknown, hidden : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    hidden: await setHintHidden(name, id, hidden),
                }, callback);
                // The grade in the stack list leaves hidden hints out
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("deleteStack", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(name) !== "string") {
                    throw new ValidationError("Name must be a string");
                }
                markUserAction(name);
                const stack = await Stack.getStack(server, name);

                try {
                    await stack.delete(socket);
                } catch (e) {
                    server.sendStackList();
                    throw e;
                }

                server.sendStackList();
                await forgetHints(name).catch(() => {});
                await recordUserActivity(socket, name, "delete");
                callbackResult({
                    ok: true,
                    msg: "Deleted",
                    msgi18n: true,
                }, callback);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("getStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);

                if (stack.isManagedByKontama) {
                    stack.joinCombinedTerminal(socket);
                }

                callbackResult({
                    ok: true,
                    stack: await stack.toJSON(socket.endpoint),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // requestStackList
        agentSocket.on("requestStackList", async (callback) => {
            try {
                checkLogin(socket);
                server.sendStackList();
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // startStack
        agentSocket.on("startStack", async (stackName : unknown, ...rest : unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await enforceStack(server, stack, "start", { socket,
                    ...overrideOf(options) });
                await stack.start(socket);
                await recordUserActivity(socket, stackName, "start");
                callbackResult({
                    ok: true,
                    msg: "Started",
                    msgi18n: true,
                }, callback);
                server.sendStackList();

                stack.joinCombinedTerminal(socket);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        // stopStack
        agentSocket.on("stopStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await stack.stop(socket);
                await recordUserActivity(socket, stackName, "stop");
                callbackResult({
                    ok: true,
                    msg: "Stopped",
                    msgi18n: true,
                }, callback);
                server.sendStackList();

                stack.leaveCombinedTerminal(socket);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // restartStack
        agentSocket.on("restartStack", async (stackName : unknown, ...rest : unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await enforceStack(server, stack, "restart", { socket,
                    ...overrideOf(options) });
                await stack.restart(socket);
                await recordUserActivity(socket, stackName, "restart");
                callbackResult({
                    ok: true,
                    msg: "Restarted",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // updateStack
        agentSocket.on("updateStack", async (stackName : unknown, ...rest : unknown[]) => {
            // (stackName, callback) or (stackName, { backup, force }, callback)
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await stack.update(socket, options.backup === true, overrideOf(options));
                await recordUserActivity(socket, stackName, "update");
                ImageUpdateChecker.instance?.recheckStack(stackName).catch(() => {});
                VulnScanner.instance?.afterUpdate(stackName).catch(e => log.warn("scans", e));
                SignatureChecker.instance?.afterUpdate(stackName).catch(e => log.warn("signatures", e));
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // down stack
        agentSocket.on("downStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await stack.down(socket);
                await recordUserActivity(socket, stackName, "down");
                callbackResult({
                    ok: true,
                    msg: "Downed",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Services status
        agentSocket.on("serviceStatusList", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName, true);
                const serviceStatusList = Object.fromEntries(await stack.getServiceStatusList());
                callbackResult({
                    ok: true,
                    serviceStatusList,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Docker stats
        agentSocket.on("dockerStats", async (callback) => {
            try {
                checkLogin(socket);

                const dockerStats = Object.fromEntries(await server.getDockerStats());
                callbackResult({
                    ok: true,
                    dockerStats,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Start a service
        agentSocket.on("startService", async (stackName: unknown, serviceName: unknown, ...rest: unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);

                if (typeof (stackName) !== "string" || typeof (serviceName) !== "string") {
                    throw new ValidationError("Stack name and service name must be strings");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await enforceStack(server, stack, "start_service", { socket,
                    ...overrideOf(options) }, [ serviceName ]);
                await stack.startService(socket, serviceName);
                stack.joinCombinedTerminal(socket); // Ensure the combined terminal is joined
                await recordUserActivity(socket, stackName, "start_service", serviceName);
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " started"
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Stop a service
        agentSocket.on("stopService", async (stackName: unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof (stackName) !== "string" || typeof (serviceName) !== "string") {
                    throw new ValidationError("Stack name and service name must be strings");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName);
                await stack.stopService(socket, serviceName);
                await recordUserActivity(socket, stackName, "stop_service", serviceName);
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " stopped"
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("restartService", async (stackName: unknown, serviceName: unknown, ...rest: unknown[]) => {
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);

                if (typeof stackName !== "string" || typeof serviceName !== "string") {
                    throw new Error("Invalid stackName or serviceName");
                }

                markUserAction(stackName);
                const stack = await Stack.getStack(server, stackName, true);
                await enforceStack(server, stack, "restart_service", { socket,
                    ...overrideOf(options) }, [ serviceName ]);
                await stack.restartService(socket, serviceName);
                await recordUserActivity(socket, stackName, "restart_service", serviceName);
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " restarted"
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // getExternalNetworkList
        agentSocket.on("getDockerNetworkList", async (callback) => {
            try {
                checkLogin(socket);
                const dockerNetworkList = await server.getDockerNetworkList();
                callbackResult({
                    ok: true,
                    dockerNetworkList,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }

    async saveStack(server : KontamaServer, name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown) : Promise<Stack> {
        // Check types
        if (typeof(name) !== "string") {
            throw new ValidationError("Name must be a string");
        }
        if (typeof(composeYAML) !== "string") {
            throw new ValidationError("Compose YAML must be a string");
        }
        if (typeof(composeENV) !== "string") {
            throw new ValidationError("Compose ENV must be a string");
        }
        if (typeof(isAdd) !== "boolean") {
            throw new ValidationError("isAdd must be a boolean");
        }

        const stack = new Stack(server, name, composeYAML, composeENV, false);
        await stack.save(isAdd);
        return stack;
    }

}

