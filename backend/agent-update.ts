/**
 * A headless agent updates itself, when the main Kontama asks
 * (agent-home.ts). It finds its own container, pulls the image it was
 * started from, and if that brought a new image, starts a short-lived
 * helper container from the new image that recreates the agent's compose
 * service. A process can't replace its own container, so the helper does
 * it after the agent has answered.
 */
import os from "os";
import childProcessAsync from "promisify-child-process";
import { log } from "./log";
import { envSetting } from "./env";
import { TOOL_LABEL } from "./tool-container";

/** Compose's labels on a container it made */
const PROJECT = "com.docker.compose.project";
const SERVICE = "com.docker.compose.service";
const WORKING_DIR = "com.docker.compose.project.working_dir";
const CONFIG_FILES = "com.docker.compose.project.config_files";

export interface SelfUpdateResult {
    ok: boolean;
    /** started: the helper recreates the agent; upToDate: the pull brought nothing new */
    status?: "started" | "upToDate";
    msg?: string;
    msgi18n?: boolean;
    image?: string;
}

/**
 * Run docker and return its output
 * @param args Arguments
 * @returns stdout
 */
async function docker(args: string[]): Promise<string> {
    const res = await childProcessAsync.spawn("docker", args, {
        encoding: "utf-8",
        maxBuffer: 8 * 1024 * 1024,
    });
    return res.stdout?.toString() ?? "";
}

/**
 * Pull the agent's image and, if it changed, recreate the agent with it
 * @returns What happened
 */
export async function selfUpdate(): Promise<SelfUpdateResult> {
    // In a container, the host name is the container's short id
    const container = envSetting("AGENT_CONTAINER") || os.hostname();
    let info: { Image?: string; Config?: { Image?: string; Labels?: Record<string, string> } };
    try {
        info = JSON.parse(await docker([ "inspect", container ]))[0] ?? {};
    } catch {
        return { ok: false,
            msg: "agentUpdateNoContainer",
            msgi18n: true };
    }
    const image = info.Config?.Image ?? "";
    const labels = info.Config?.Labels ?? {};
    const project = labels[PROJECT];
    const service = labels[SERVICE];
    const workingDir = labels[WORKING_DIR];
    const files = (labels[CONFIG_FILES] ?? "").split(",").filter(Boolean);
    if (!image || !project || !service || !workingDir || files.length === 0) {
        return { ok: false,
            msg: "agentUpdateNotCompose",
            msgi18n: true };
    }

    log.info("agent", `Update: pulling ${image}`);
    await docker([ "pull", image ]);
    const newId = (await docker([ "image", "inspect", "--format", "{{.Id}}", image ])).trim();
    if (!newId || newId === info.Image) {
        log.info("agent", `Update: ${image} is already the newest image for its tag`);
        return { ok: true,
            status: "upToDate",
            image };
    }

    // The helper waits a moment, so this answer reaches the main Kontama first
    const helper = `kontama-agent-update-${Date.now()}`;
    await docker([
        "run", "-d", "--rm", "--label", TOOL_LABEL, "--name", helper,
        "-v", "/var/run/docker.sock:/var/run/docker.sock",
        "-v", `${workingDir}:${workingDir}`,
        "-w", workingDir,
        "--entrypoint", "sh",
        image,
        "-c", "sleep 3 && exec docker \"$@\"", "sh",
        "compose", "-p", project, ...files.flatMap(f => [ "-f", f ]),
        "up", "-d", "--no-deps", "--force-recreate", service,
    ]);
    log.info("agent", `Update: ${helper} recreates ${project}/${service} with the new image`);
    return { ok: true,
        status: "started",
        image };
}
