import { GitSync } from "./git-sync";
import { KontamaServer } from "./kontama-server";
import fs, { promises as fsAsync } from "fs";
import { log } from "./log";
import yaml from "yaml";
import { KontamaSocket, fileExists, ValidationError } from "./util-server";
import path from "path";
import {
    acceptedComposeFileNames,
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    CREATED_FILE,
    CREATED_STACK,
    EXITED, getCombinedTerminalName,
    getComposeTerminalName, getContainerExecTerminalName,
    RUNNING, TERMINAL_ROWS,
    UNKNOWN
} from "../common/util-common";
import { InteractiveTerminal, Terminal } from "./terminal";
import { volumesOfStack } from "./volumes";
import { backupVolume } from "./volume-backups";
import childProcessAsync from "promisify-child-process";
import { Settings } from "./settings";
import { projectFolderExists, stackNamer } from "./stack-names";
import { composeProjectName, isNewStackName, isStackName } from "../common/stack-name";
import { buildImages, EnforcedAction, enforcementActive, enforcePulled, enforceStack, enforceUnchanged, imageIdsOf, StartGate } from "./enforcement";
import { listContainers } from "./host-overview";
import { startImages } from "./stack-images";
import { projectOfStack } from "./stack-files";

export class Stack {

    name: string;
    protected _status: number = UNKNOWN;
    protected _composeYAML?: string;
    protected _composeENV?: string;
    protected _configFilePath?: string;
    protected _composeFileName: string = "compose.yaml";
    protected server: KontamaServer;
    /** What enforcement let this stack start with, set by enforcement.ts; null when it wasn't asked */
    gate: StartGate | null = null;

    protected combinedTerminal? : Terminal;

    protected static managedStackList: Map<string, Stack> = new Map();

    constructor(server : KontamaServer, name : string, composeYAML? : string, composeENV? : string, skipFSOperations = false) {
        this.name = name;
        this.server = server;
        this._composeYAML = composeYAML;
        this._composeENV = composeENV;

        if (!skipFSOperations) {
            // Check if compose file name is different from compose.yaml
            for (const filename of acceptedComposeFileNames) {
                if (fs.existsSync(path.join(this.path, filename))) {
                    this._composeFileName = filename;
                    break;
                }
            }
        }
    }

    async toJSON(endpoint : string) : Promise<object> {

        // Since we have multiple agents now, embed primary hostname in the stack object too.
        let primaryHostname = await Settings.get("primaryHostname");
        if (!primaryHostname) {
            if (!endpoint) {
                primaryHostname = "localhost";
            } else {
                // Use the endpoint as the primary hostname
                try {
                    primaryHostname = (new URL("https://" + endpoint).hostname);
                } catch (e) {
                    // Just in case if the endpoint is in a incorrect format
                    primaryHostname = "localhost";
                }
            }
        }

        let obj = this.toSimpleJSON(endpoint);
        return {
            ...obj,
            composeYAML: this.composeYAML,
            composeENV: this.composeENV,
            primaryHostname,
        };
    }

    toSimpleJSON(endpoint : string) : object {
        return {
            name: this.name,
            status: this._status,
            tags: [],
            isManagedByKontama: this.isManagedByKontama,
            // For Dockge instances this one is an agent of
            isManagedByDockge: this.isManagedByKontama,
            composeFileName: this._composeFileName,
            endpoint,
            git: GitSync.instance?.summaryOf(this.name),
            filesVersion: this.filesVersion,
        };
    }

    /**
     * When the compose file or .env last changed on the host: the stack page
     * loads them again when this moves (a Git sync, a save in another browser)
     */
    get filesVersion() : number {
        let version = 0;
        for (const file of [ this._composeFileName, ".env" ]) {
            try {
                version = Math.max(version, fs.statSync(path.join(this.path, file)).mtimeMs);
            } catch (e) {
                // Not there
            }
        }
        return Math.round(version);
    }

    /**
     * Get the status of the stack from `docker compose ps --format json`
     */
    async ps() : Promise<object> {
        let res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--format", "json"), {
            cwd: this.path,
            encoding: "utf-8",
        });
        if (!res.stdout) {
            return {};
        }
        return JSON.parse(res.stdout.toString());
    }

    get isManagedByKontama() : boolean {
        return fs.existsSync(this.path) && fs.statSync(this.path).isDirectory();
    }

    get status() : number {
        return this._status;
    }

    /**
     * Check the name, the compose file and .env before saving
     * @param isAdd A new stack: lower case names only
     */
    validate(isAdd : boolean) {
        if (isAdd ? !isNewStackName(this.name) : !isStackName(this.name)) {
            throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
        }

        // Check YAML format
        yaml.parse(this.composeYAML);

        let lines = this.composeENV.split("\n");

        // Check if the .env is able to pass docker-compose
        // Prevent "setenv: The parameter is incorrect"
        // It only happens when there is one line and it doesn't contain "="
        if (lines.length === 1 && !lines[0].includes("=") && lines[0].length > 0) {
            throw new ValidationError("Invalid .env format");
        }
    }

    get composeYAML() : string {
        if (this._composeYAML === undefined) {
            try {
                this._composeYAML = fs.readFileSync(path.join(this.path, this._composeFileName), "utf-8");
            } catch (e) {
                this._composeYAML = "";
            }
        }
        return this._composeYAML;
    }

    get composeENV() : string {
        if (this._composeENV === undefined) {
            try {
                this._composeENV = fs.readFileSync(path.join(this.path, ".env"), "utf-8");
            } catch (e) {
                this._composeENV = "";
            }
        }
        return this._composeENV;
    }

    /** compose.yaml, or the other accepted name the stack uses */
    get composeFileName() : string {
        return this._composeFileName;
    }

    get path() : string {
        return path.join(this.server.stacksDir, this.name);
    }

    get fullPath() : string {
        let dir = this.path;

        // Compose up via node-pty
        let fullPathDir;

        // if dir is relative, make it absolute
        if (!path.isAbsolute(dir)) {
            fullPathDir = path.join(process.cwd(), dir);
        } else {
            fullPathDir = dir;
        }
        return fullPathDir;
    }

    /**
     * Save the stack to the disk
     * @param isAdd
     */
    async save(isAdd : boolean) {
        this.validate(isAdd);

        let dir = this.path;

        // Check if the name is used if isAdd
        if (isAdd) {
            // "Keycloak" and "keycloak" would be one compose project
            if (projectFolderExists(this.name)) {
                throw new ValidationError("Stack name already exists");
            }

            // Create the stack folder
            await fsAsync.mkdir(dir);
        } else {
            if (!await fileExists(dir)) {
                throw new ValidationError("Stack not found");
            }
        }

        // Write or overwrite the compose.yaml
        fs.writeFileSync(path.join(dir, this._composeFileName), this.composeYAML);

        // Write or overwrite the .env; no need to create an empty one
        const envPath = path.join(dir, ".env");
        const writeEnv = fs.existsSync(envPath) || this.composeENV.trim() !== "";
        if (writeEnv) {
            fs.writeFileSync(envPath, this.composeENV);
        }

        if (process.env.PUID && process.env.PGID) {
            const uid = Number(process.env.PUID);
            const gid = Number(process.env.PGID);
            fs.lchownSync(dir, uid, gid);
            fs.chownSync(path.join(dir, this._composeFileName), uid, gid);
            if (writeEnv) {
                fs.chownSync(envPath, uid, gid);
            }
        }

        // A stack loaded from Git may now differ from it
        await GitSync.instance?.stackChanged(this.name);
    }

    /**
     * Start the stack with `docker compose up`: the only way to do that, so
     * that enforcement can't be passed by. With enforcement on, compose starts
     * the images that were checked and neither pulls nor builds others.
     * @param socket Socket whose terminal shows the output
     * @param services Only these services, and what they depend on
     * @returns Exit code
     */
    private async up(socket: KontamaSocket | undefined, services: string[] = []): Promise<number> {
        const args = services.length > 0 ? [ "-d" ] : [ "-d", "--remove-orphans" ];
        if (await enforcementActive()) {
            const only = services.length > 0 ? services : undefined;
            if (this.gate) {
                await enforceUnchanged(this.server, this, only);
            } else {
                // Turned on since the action began
                await enforceStack(this.server, this, "start", { socket }, only);
            }
            args.push("--pull", "never", "--no-build");
        }
        return Terminal.exec(this.server, socket, getComposeTerminalName(socket?.endpoint ?? "", this.name), "docker", this.getComposeOptions("up", ...args, ...services), this.path);
    }

    async deploy(socket : KontamaSocket) : Promise<number> {
        let exitCode = await this.up(socket);
        if (exitCode !== 0) {
            throw new Error("Failed to deploy, please check the terminal output for more information.");
        }
        return exitCode;
    }

    /**
     * Deploy without a user, e.g. a Git auto-deploy: the output goes to the
     * stack's compose terminal for anyone watching it
     * @param socket A socket to show the output to, if any
     * @param backup Stop the stack and back up its volumes first; if the
     * backup fails, the stack is started again as it was and nothing is deployed
     * @returns Exit code
     */
    async deployUnattended(socket : KontamaSocket | undefined, backup = false) : Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        // Nobody to ask whether to deploy anyway: a blocked image stops it
        await enforceStack(this.server, this, "git_deploy", {});
        if (backup) {
            const volumes = await volumesOfStack(this.server, this.name);
            if (volumes.length > 0) {
                const startAgain = await this.startAgainOptions();
                const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop"), this.path);
                if (exitCode !== 0) {
                    throw new Error("Failed to stop for the backup");
                }
                try {
                    for (const volume of volumes) {
                        await backupVolume(this.server, socket, terminalName, volume.name, "before-deploy", this.name);
                    }
                    // The backup may take long: a block now must not leave the stack stopped
                    await enforceUnchanged(this.server, this);
                } catch (e) {
                    await Terminal.exec(this.server, socket, terminalName, "docker", startAgain, this.path);
                    throw e;
                }
            }
        }
        const exitCode = await this.up(socket);
        if (exitCode !== 0) {
            throw new Error("Failed to deploy");
        }
        return exitCode;
    }

    async delete(socket: KontamaSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down", "--remove-orphans"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to delete, please check the terminal output for more information.");
        }

        // Remove the stack folder: only ever a folder directly in the stacks folder
        if (!isStackName(this.name) || path.dirname(path.resolve(this.path)) !== path.resolve(this.server.stacksDir)) {
            throw new ValidationError("Stack not found");
        }
        await fsAsync.rm(this.path, {
            recursive: true,
            force: true
        });
        await GitSync.instance?.forgetStack(this.name);

        return exitCode;
    }

    /**
     * Whether any container of the stack runs, as Docker says now. Not the
     * same as the status: that is "exited" as soon as one container has
     * finished, a migration or an init job for example.
     * @returns True when at least one container runs
     */
    async anyRunning(): Promise<boolean> {
        // Docker lists the compose project, which can differ from the folder's name
        const [ res, project ] = await Promise.all([
            childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
                encoding: "utf-8",
            }),
            projectOfStack(this.server.stacksDir, this.name),
        ]);
        const list = JSON.parse(res.stdout?.toString() || "[]") as { Name: string; Status: string }[];
        return list.some(item => item.Name === project && /\b(running|restarting)\(/.test(item.Status));
    }

    /**
     * The arguments to start the stack again after it was stopped for a
     * backup: only the services that ran, so finished one-off containers
     * don't run a second time. Ask before stopping.
     * @returns Arguments for docker
     */
    async startAgainOptions(): Promise<string[]> {
        const project = await projectOfStack(this.server.stacksDir, this.name);
        const running = (await listContainers()).filter(c => composeProjectName(c.project) === project && [ "running", "restarting" ].includes(c.state) && c.service);
        return this.getComposeOptions("start", ...new Set(running.map(c => c.service)));
    }

    async updateStatus() {
        let statusList = await Stack.getStatusList();
        let status = statusList.get(this.name);

        if (status) {
            this._status = status;
        } else {
            this._status = UNKNOWN;
        }
    }

    /**
     * Checks if a compose file exists in the specified directory.
     * @async
     * @static
     * @param {string} stacksDir - The directory of the stack.
     * @param {string} filename - The name of the directory to check for the compose file.
     * @returns {Promise<boolean>} A promise that resolves to a boolean indicating whether any compose file exists.
     */
    static async composeFileExists(stacksDir : string, filename : string) : Promise<boolean> {
        let filenamePath = path.join(stacksDir, filename);
        // Check if any compose file exists
        for (const filename of acceptedComposeFileNames) {
            let composeFile = path.join(filenamePath, filename);
            if (await fileExists(composeFile)) {
                return true;
            }
        }
        return false;
    }

    static async getStackList(server : KontamaServer, useCacheForManaged = false) : Promise<Map<string, Stack>> {
        let stacksDir = server.stacksDir;
        let stackList : Map<string, Stack>;

        // Use cached stack list?
        if (useCacheForManaged && this.managedStackList.size > 0) {
            stackList = this.managedStackList;
        } else {
            stackList = new Map<string, Stack>();

            // Scan the stacks directory, and get the stack list
            let filenameList = await fsAsync.readdir(stacksDir);

            for (let filename of filenameList) {
                try {
                    // Check if it is a directory
                    let stat = await fsAsync.stat(path.join(stacksDir, filename));
                    if (!stat.isDirectory()) {
                        continue;
                    }
                    // If no compose file exists, skip it
                    if (!await Stack.composeFileExists(stacksDir, filename)) {
                        continue;
                    }
                    let stack = await this.getStack(server, filename);
                    stack._status = CREATED_FILE;
                    stackList.set(filename, stack);
                } catch (e) {
                    if (e instanceof Error) {
                        log.warn("getStackList", `Failed to get stack ${filename}, error: ${e.message}`);
                    }
                }
            }

            // Cache by copying
            this.managedStackList = new Map(stackList);
        }

        // Get status from docker compose ls
        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return stackList;
        }

        let composeList = JSON.parse(res.stdout.toString());

        const stackNameOf = stackNamer();
        for (let composeStack of composeList) {
            const name = stackNameOf(composeStack.Name);
            let stack = stackList.get(name);

            // This stack probably is not managed by Kontama, but we still want to show it
            if (!stack) {
                // Skip Kontama's own stack if it is not managed by Kontama
                if (name === "kontama") {
                    continue;
                }
                stack = new Stack(server, name);
                stackList.set(name, stack);
            }

            stack._status = this.statusConvert(composeStack.Status);
            stack._configFilePath = composeStack.ConfigFiles;
        }

        return stackList;
    }

    /**
     * Get the status list, it will be used to update the status of the stacks
     * Not all status will be returned, only the stack that is deployed or created to `docker compose` will be returned
     */
    static async getStatusList() : Promise<Map<string, number>> {
        let statusList = new Map<string, number>();

        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return statusList;
        }

        let composeList = JSON.parse(res.stdout.toString());

        const stackNameOf = stackNamer();
        for (let composeStack of composeList) {
            statusList.set(stackNameOf(composeStack.Name), this.statusConvert(composeStack.Status));
        }

        return statusList;
    }

    /**
     * Convert the status string from `docker compose ls` to the status number
     * Input Example: "exited(1), running(1)"
     * @param status
     */
    static statusConvert(status : string) : number {
        if (status.startsWith("created")) {
            return CREATED_STACK;
        } else if (status.includes("exited")) {
            // If one of the service is exited, we consider the stack is exited
            return EXITED;
        } else if (status.startsWith("running")) {
            // If there is no exited services, there should be only running services
            return RUNNING;
        } else {
            return UNKNOWN;
        }
    }

    static async getStack(server: KontamaServer, stackName: string, skipFSOperations = false) : Promise<Stack> {
        // Names come from the browser: only a folder name directly in the
        // stacks folder, never "..", "a/b" or "" (that would reach folders
        // outside it, up to deleting them)
        if (!isStackName(stackName)) {
            throw new ValidationError("Stack not found");
        }
        let dir = path.join(server.stacksDir, stackName);

        if (!skipFSOperations) {
            if (!await fileExists(dir) || !(await fsAsync.stat(dir)).isDirectory()) {
                // Maybe it is a stack managed by docker compose directly
                let stackList = await this.getStackList(server, true);
                let stack = stackList.get(stackName);

                if (stack) {
                    return stack;
                } else {
                    // Really not found
                    throw new ValidationError("Stack not found");
                }
            }
        } else {
            //log.debug("getStack", "Skip FS operations");
        }

        let stack : Stack;

        if (!skipFSOperations) {
            stack = new Stack(server, stackName);
        } else {
            stack = new Stack(server, stackName, undefined, undefined, true);
        }

        stack._status = UNKNOWN;
        stack._configFilePath = path.resolve(dir);
        return stack;
    }

    getComposeOptions(command : string, ...extraOptions : string[]) {
        //--env-file ./../global.env --env-file .env
        let options = [ "compose", command, ...extraOptions ];
        if (fs.existsSync(path.join(this.server.stacksDir, "global.env"))) {
            if (fs.existsSync(path.join(this.path, ".env"))) {
                options.splice(1, 0, "--env-file", "./.env");
            }
            options.splice(1, 0, "--env-file", "../global.env");
        }
        // console.log(options);
        return options;
    }

    async start(socket: KontamaSocket) {
        let exitCode = await this.up(socket);
        if (exitCode !== 0) {
            throw new Error("Failed to start, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async stop(socket: KontamaSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to stop, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async restart(socket: KontamaSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("restart"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async down(socket: KontamaSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to down, please check the terminal output for more information.");
        }
        return exitCode;
    }

    /**
     * Pull newer images and recreate the containers if the stack runs
     * @param socket Socket whose terminal shows the output
     * @param backup Back up the stack's volumes after the pull: the stack
     * stops for the backup (consistent files, e.g. of databases) and starts
     * with the new images right after
     * @param gate Enforcement: deploy anyway, don't log (a job logs), and
     * what to log the action as
     * @returns Exit code
     */
    async update(socket: KontamaSocket | undefined, backup = false, gate: { force?: boolean; reason?: string; quiet?: boolean; action?: EnforcedAction } = {}) {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const images = await startImages(this) ?? [];
        const refs = images.map(item => item.image);
        const before = await imageIdsOf(refs).catch(() => new Map<string, string>());
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("pull"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to pull, please check the terminal output for more information.");
        }

        // New images that fail enforcement are not used: their tags go back
        const action = gate.action ?? "update";
        const actor = {
            socket,
            force: gate.force,
            reason: gate.reason,
            quiet: gate.quiet,
        };
        if (await enforcementActive()) {
            await buildImages(this.server, this, terminalName, actor, images);
        }
        await enforcePulled(this.name, action, before, refs, actor);
        this.gate = {
            action,
            actor,
            ids: await imageIdsOf(refs),
        };

        const running = await this.anyRunning();
        log.debug("update", "Running: " + running);

        if (backup) {
            const volumes = await volumesOfStack(this.server, this.name);
            if (volumes.length > 0) {
                const startAgain = await this.startAgainOptions();
                if (running) {
                    exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop"), this.path);
                    if (exitCode !== 0) {
                        throw new Error("Failed to stop for the backup, please check the terminal output for more information.");
                    }
                }
                try {
                    for (const volume of volumes) {
                        await backupVolume(this.server, socket, terminalName, volume.name, "before-update", this.name);
                    }
                    // The backup may take long: a block now must not leave the stack stopped
                    await enforceUnchanged(this.server, this);
                } catch (e) {
                    // Don't leave the stack stopped: start it as it was, without the update
                    if (running) {
                        await Terminal.exec(this.server, socket, terminalName, "docker", startAgain, this.path);
                    }
                    throw e;
                }
            }
        }

        // If the stack is not running, we don't need to restart it
        if (!running) {
            return exitCode;
        }

        exitCode = await this.up(socket);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async joinCombinedTerminal(socket: KontamaSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        // Plain text with timestamps: the Logs tab splits it into lines per service
        const terminal = Terminal.getOrCreateTerminal(this.server, terminalName, "docker", this.getComposeOptions("logs", "-f", "--tail", "500", "--timestamps", "--no-color"), this.path);
        terminal.enableKeepAlive = true;
        terminal.bufferLimit = 2000;
        terminal.keepBufferAfterExit = true;
        terminal.rows = COMBINED_TERMINAL_ROWS;
        terminal.cols = COMBINED_TERMINAL_COLS;
        terminal.join(socket);
        terminal.start();
    }

    async leaveCombinedTerminal(socket: KontamaSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getTerminal(terminalName);
        if (terminal) {
            terminal.leave(socket);
        }
    }

    async joinContainerTerminal(socket: KontamaSocket, serviceName: string, shell : string = "sh", index: number = 0) {
        const terminalName = getContainerExecTerminalName(socket.endpoint, this.name, serviceName, index);
        let terminal = Terminal.getTerminal(terminalName);

        if (!terminal) {
            terminal = new InteractiveTerminal(this.server, terminalName, "docker", this.getComposeOptions("exec", serviceName, shell), this.path);
            terminal.rows = TERMINAL_ROWS;
            log.debug("joinContainerTerminal", "Terminal created");
        }

        terminal.join(socket);
        terminal.start();
    }

    async getServiceStatusList() {
        let statusList = new Map<string, Array<object>>();

        try {
            let res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--format", "json"), {
                cwd: this.path,
                encoding: "utf-8",
            });

            if (!res.stdout) {
                return statusList;
            }

            let lines = res.stdout?.toString().split("\n");

            const addLine = (obj: { Service: string, State: string, Name: string, Health: string }) => {
                if (!statusList.has(obj.Service)) {
                    statusList.set(obj.Service, []);
                }
                statusList.get(obj.Service)?.push({
                    status: obj.Health || obj.State,
                    name: obj.Name
                });
            };

            for (let line of lines) {
                try {
                    let obj = JSON.parse(line);
                    if (obj instanceof Array) {
                        obj.forEach(addLine);
                    } else {
                        addLine(obj);
                    }
                } catch (e) {
                }
            }

            return statusList;
        } catch (e) {
            // compose refuses an invalid compose file: ask Docker for the containers by their labels
            log.warn("getServiceStatusList", "docker compose ps failed, reading containers by label: " + (e instanceof Error ? e.message : e));
            return this.getServiceStatusListByLabel();
        }
    }

    /**
     * Status of the stack's containers from their compose labels, without
     * reading the compose file
     * @returns Status list by service
     */
    async getServiceStatusListByLabel() {
        const statusList = new Map<string, Array<object>>();
        try {
            const res = await childProcessAsync.spawn("docker", [ "ps", "-a", "--filter", `label=com.docker.compose.project=${composeProjectName(this.name)}`, "--format", "json" ], {
                encoding: "utf-8",
            });
            for (const line of (res.stdout?.toString() ?? "").split("\n")) {
                if (!line.trim()) {
                    continue;
                }
                try {
                    const obj = JSON.parse(line);
                    const labels = String(obj.Labels ?? "");
                    const service = /(?:^|,)com\.docker\.compose\.service=([^,]*)/.exec(labels)?.[1];
                    if (!service) {
                        continue;
                    }
                    const health = /\((healthy|unhealthy|health: starting)\)/.exec(String(obj.Status ?? ""))?.[1];
                    if (!statusList.has(service)) {
                        statusList.set(service, []);
                    }
                    statusList.get(service)?.push({
                        status: health === "health: starting" ? "starting" : health || obj.State,
                        name: obj.Names,
                    });
                } catch (e) {
                    // Not JSON
                }
            }
        } catch (e) {
            log.error("getServiceStatusList", e);
        }
        return statusList;
    }

    async startService(socket: KontamaSocket, serviceName: string) {
        const exitCode = await this.up(socket, [ serviceName ]);
        if (exitCode !== 0) {
            throw new Error(`Failed to start service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }

    async stopService(socket: KontamaSocket, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop", serviceName), this.path);
        if (exitCode !== 0) {
            throw new Error(`Failed to stop service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }

    async restartService(socket: KontamaSocket, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("restart", serviceName), this.path);
        if (exitCode !== 0) {
            throw new Error(`Failed to restart service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }
}
