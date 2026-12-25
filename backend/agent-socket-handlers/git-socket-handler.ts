import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket, ValidationError } from "../util-server";
import { AgentSocket } from "../../common/agent-socket";
import { isStackName } from "../../common/stack-name";
import { GitSync } from "../git-sync";
import { Stack } from "../stack";
import { recordUserActivity } from "../activity";
import { enforceStack } from "../enforcement";
import { optionsAndCallback, overrideOf } from "./docker-socket-handler";

/**
 * Stacks loaded from Git, per host (each agent keeps its own repositories).
 * Handlers take an optional argument before the callback; a client may
 * leave it out, so the callback can arrive in its place.
 */
export class GitSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {
        const sync = () => GitSync.instance;
        const stackName = (name: unknown): string => {
            if (!isStackName(name)) {
                throw new ValidationError("Invalid stack name");
            }
            return name;
        };

        agentSocket.on("gitRepoList", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    repos: await sync().listRepos() }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitAddRepo", async (input : unknown, callback) => {
            try {
                checkLogin(socket);
                if (!input || typeof input !== "object") {
                    throw new ValidationError("Invalid repository");
                }
                const repo = await sync().addRepo(input as Record<string, unknown>);
                callbackResult({ ok: true,
                    repo,
                    msg: "gitRepoAdded",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitUpdateRepo", async (id : unknown, input : unknown, callback) => {
            try {
                checkLogin(socket);
                await sync().updateRepo(id, (input && typeof input === "object" ? input : {}) as Record<string, unknown>);
                callbackResult({ ok: true,
                    msg: "Saved",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitRemoveRepo", async (id : unknown, callback) => {
            try {
                checkLogin(socket);
                await sync().removeRepo(id);
                server.sendStackList();
                callbackResult({ ok: true,
                    msg: "gitRepoRemoved",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Fetch one repository (id) or all of them now
        agentSocket.on("gitRefresh", async (id : unknown, callback) => {
            if (typeof id === "function") {
                callback = id;
                id = undefined;
            }
            try {
                checkLogin(socket);
                if (typeof id === "number") {
                    await sync().fetchRepo(id);
                } else {
                    await sync().fetchAll();
                }
                server.sendStackList();
                callbackResult({ ok: true,
                    repos: await sync().listRepos() }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitScanRepo", async (id : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    folders: await sync().scanRepo(id) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Create stacks from folders of a repository: [{ path, name }]
        agentSocket.on("gitImportStacks", async (id : unknown, items : unknown, callback) => {
            try {
                checkLogin(socket);
                if (!Array.isArray(items) || items.length === 0) {
                    throw new ValidationError("Choose at least one folder");
                }
                const created: string[] = [];
                const failed: { name: string; msg: string }[] = [];
                for (const item of items) {
                    const name = String(item?.name ?? "");
                    try {
                        await sync().linkStack(stackName(name), id, item?.path, true);
                        created.push(name);
                        await recordUserActivity(socket, name, "git_import");
                    } catch (e) {
                        failed.push({ name,
                            msg: e instanceof Error ? e.message : String(e) });
                    }
                }
                server.sendStackList();
                callbackResult({ ok: failed.length === 0,
                    created,
                    failed,
                    msg: failed.length ? failed.map(f => `${f.name}: ${f.msg}`).join("; ") : undefined }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Link an existing stack to a folder; nothing is written until a sync
        agentSocket.on("gitLinkStack", async (name : unknown, id : unknown, folder : unknown, callback) => {
            try {
                checkLogin(socket);
                await sync().linkStack(stackName(name), id, folder, false);
                server.sendStackList();
                callbackResult({ ok: true,
                    status: await sync().stackStatus(stackName(name)),
                    msg: "gitStackLinked",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitUnlinkStack", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                await sync().unlinkStack(stackName(name));
                server.sendStackList();
                callbackResult({ ok: true,
                    msg: "gitStackUnlinked",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitStackStatus", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    status: await sync().stackStatus(stackName(name)) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Auto-deploy on or off, with or without a backup first
        agentSocket.on("gitSetAutoDeploy", async (name : unknown, options : unknown, callback) => {
            try {
                checkLogin(socket);
                const stack = stackName(name);
                const { autoDeploy, backupFirst } = (typeof options === "object" && options !== null ? options : {}) as { autoDeploy?: unknown; backupFirst?: unknown };
                await sync().setAutoDeploy(stack, autoDeploy === true, backupFirst === true);
                await recordUserActivity(socket, stack, autoDeploy === true ? "git_auto_on" : "git_auto_off");
                server.sendStackList();
                callbackResult({ ok: true,
                    status: await sync().stackStatus(stack) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("gitStackDiff", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    files: await sync().stackDiff(stackName(name)) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Write Git's files into the stack folder; with deploy, `compose up` afterwards
        agentSocket.on("gitSyncStack", async (name : unknown, deploy : unknown, ...rest : unknown[]) => {
            // (name, callback), (name, deploy, callback) or (name, deploy, { force }, callback)
            if (typeof deploy === "function") {
                rest = [ deploy ];
                deploy = false;
            }
            const { options, callback } = optionsAndCallback(rest);
            try {
                checkLogin(socket);
                const stack = stackName(name);
                const commit = await sync().syncStack(stack);
                await recordUserActivity(socket, stack, "git_sync", undefined, commit.slice(0, 7));
                if (deploy === true) {
                    const s = await Stack.getStack(server, stack);
                    await enforceStack(server, s, "git_deploy", { socket,
                        ...overrideOf(options) });
                    await s.deploy(socket);
                    await recordUserActivity(socket, stack, "deploy");
                    s.joinCombinedTerminal(socket);
                }
                server.sendStackList();
                callbackResult({ ok: true,
                    commit,
                    msg: deploy === true ? "gitSyncedDeployed" : "gitSynced",
                    msgi18n: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
