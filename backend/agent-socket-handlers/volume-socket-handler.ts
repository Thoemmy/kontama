import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket, ValidationError } from "../util-server";
import { AgentSocket } from "../../common/agent-socket";
import { createVolume, listVolumes, removeVolume, removeVolumes, volumeDetail, volumesOfStack } from "../volumes";
import { deleteVolumePath, listVolumeFiles, makeVolumeFolder, readVolumeFile, renameVolumePath, volumePath, writeVolumeFile } from "../volume-files";
import { backupFileFor, backupVolume, checkVolumeName, deleteBackup, listBackups, restoreVolume } from "../volume-backups";
import { createTicket } from "../backup-transfer";
import { backupOverview, testRestore } from "../backup-overview";

/** The Volumes page and volume backups, per host (each agent answers for its own) */
export class VolumeSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {
        const terminalName = (volume : string) => `volume-${socket.endpoint}-${volume}`;

        // All volumes and bind mounts; fresh: measure sizes now
        agentSocket.on("volumeList", async (fresh : unknown, callback) => {
            if (typeof fresh === "function") {
                callback = fresh;
            }
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    ...(await listVolumes(server, fresh === true)),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Volumes of one stack, for the Update dialog
        agentSocket.on("stackVolumes", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof stackName !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }
                callbackResult({
                    ok: true,
                    volumes: await volumesOfStack(server, stackName),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("createVolume", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                await createVolume(name);
                callbackResult({
                    ok: true,
                    msg: "volumeCreated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("removeVolume", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                await removeVolume(name);
                callbackResult({
                    ok: true,
                    msg: "volumeRemoved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("volumeBackups", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                callbackResult({
                    ok: true,
                    backups: await listBackups(server, name),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Back up now; answers when done
        agentSocket.on("backupVolume", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                const backup = await backupVolume(server, undefined, terminalName(name), name, "manual");
                callbackResult({
                    ok: true,
                    backup,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Replace the volume's files with a backup's. Refused while a
        // running container uses the volume; the current files are backed
        // up first.
        agentSocket.on("restoreVolume", async (name : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                if (typeof id !== "string") {
                    throw new ValidationError("Invalid backup");
                }
                const { volumes } = await listVolumes(server);
                const volume = volumes.find(item => item.name === name);
                if (!volume) {
                    throw new ValidationError(`Volume ${name} not found`);
                }
                const running = [ ...new Set(volume.users.filter(user => user.running).map(user => user.project || user.container)) ];
                if (running.length > 0) {
                    throw new ValidationError(`Stop ${running.join(", ")} first: ${name} is in use`);
                }
                const safety = await backupVolume(server, undefined, terminalName(name), name, "before-restore");
                await restoreVolume(server, undefined, terminalName(name), name, id);
                callbackResult({
                    ok: true,
                    safety,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // A ticket to download a backup over HTTP (backup-transfer.ts)
        agentSocket.on("volumeBackupDownload", async (name : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                if (typeof id !== "string") {
                    throw new ValidationError("Invalid backup");
                }
                backupFileFor(server, name, id);
                callbackResult({
                    ok: true,
                    ticket: createTicket("download", name, id),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // A ticket to upload a .tar.gz as a backup of the volume
        agentSocket.on("volumeBackupUpload", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                callbackResult({
                    ok: true,
                    ticket: createTicket("upload", name),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("deleteVolumeBackup", async (name : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                checkVolumeName(name);
                if (typeof id !== "string") {
                    throw new ValidationError("Invalid backup");
                }
                await deleteBackup(server, name, id);
                callbackResult({
                    ok: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Every backup of this host, for the Backups page
        agentSocket.on("backupOverview", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    ...await backupOverview(server),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Unpack a backup into a throwaway volume and check it; answers when done
        agentSocket.on("testBackupRestore", async (name : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                const test = await testRestore(server, name, id);
                callbackResult({
                    ok: true,
                    test,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // One volume, for its page
        agentSocket.on("volumeDetail", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    volume: await volumeDetail(server, name),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Several volumes, or "unused" from older versions (see removeVolumes)
        agentSocket.on("removeVolumes", async (names : unknown, callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    ...await removeVolumes(server, names),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Files inside a volume (volume-files.ts)
        const fileEvent = (event : string, run : (...args : unknown[]) => Promise<object | void>) => {
            agentSocket.on(event, async (...args : unknown[]) => {
                const callback = args.pop();
                try {
                    checkLogin(socket);
                    callbackResult({
                        ok: true,
                        ...(await run(...args) ?? {}),
                    }, callback);
                } catch (e) {
                    callbackError(e, callback);
                }
            });
        };
        fileEvent("volumeFiles", async (name, path) => listVolumeFiles(name, path));
        fileEvent("volumeFileRead", async (name, path) => ({ file: await readVolumeFile(name, path) }));
        fileEvent("volumeFileWrite", async (name, path, content, create) => writeVolumeFile(name, path, content, create === true));
        fileEvent("volumeMakeFolder", async (name, path) => makeVolumeFolder(name, path));
        fileEvent("volumeRenamePath", async (name, from, to) => renameVolumePath(name, from, to));
        fileEvent("volumeDeletePath", async (name, path) => deleteVolumePath(name, path));
        // Tickets for downloading a file or folder and uploading files over HTTP
        fileEvent("volumeFileDownload", async (name, path) => {
            checkVolumeName(name);
            return { ticket: createTicket("fileDownload", name, undefined, { path: volumePath(path, true) }) };
        });
        fileEvent("volumeFileUpload", async (name, dir, overwrite) => {
            checkVolumeName(name);
            return { ticket: createTicket("fileUpload", name, undefined, { path: volumePath(dir, true),
                overwrite: overwrite === true }) };
        });
    }
}
