/**
 * Docker knows the compose project (keycloak), Kontama the stack's folder
 * (Keycloak). What is read from Docker's labels is translated here, so that
 * the rest of Kontama and the browser only see stack names.
 */
import fs from "fs";
import path from "path";
import { log } from "./log";
import { composeProjectName, isStackName } from "../common/stack-name";
import { acceptedComposeFileNames } from "../common/util-common";

let stacksDir = "";

/**
 * Set the stacks folder, once at start
 * @param dir Stacks folder
 */
export function setStackNamesDir(dir: string) {
    stacksDir = dir;
}

/**
 * Read the stacks folder once and translate compose projects to stack names.
 * If two folders have the same project, the one named like it wins.
 * @returns Function from compose project to stack name; a project without a
 * folder here keeps its name
 */
export function stackNamer(): (project: string) => string {
    const names = new Map<string, string>();
    try {
        for (const folder of fs.readdirSync(stacksDir).sort()) {
            const project = composeProjectName(folder);
            if (folder === project || !isStackName(folder) || names.has(project)) {
                continue;
            }
            const hasComposeFile = (name: string) => acceptedComposeFileNames.some(file => fs.existsSync(path.join(stacksDir, name, file)));
            if (hasComposeFile(folder) && !hasComposeFile(project)) {
                names.set(project, folder);
            }
        }
    } catch (e) {
        log.warn("stackNames", `Can't read the stacks folder: ${e instanceof Error ? e.message : e}`);
    }
    return project => names.get(project) ?? project;
}

/**
 * Whether a folder in the stacks folder has this compose project, with or
 * without a compose file in it
 * @param project Compose project or stack name
 * @returns True when there is one
 */
export function projectFolderExists(project: string): boolean {
    const wanted = composeProjectName(project);
    return fs.readdirSync(stacksDir).some(folder => folder === project || (wanted !== "" && composeProjectName(folder) === wanted));
}
