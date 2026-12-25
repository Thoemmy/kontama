/**
 * Stack names. A stack's name is its folder in the stacks folder. New stacks
 * get a lower case name, but a folder made outside Kontama may have upper case
 * letters: compose accepts it and calls the project by a cleaned-up name.
 */

const NEW_STACK_NAME = /^[a-z0-9_-]+$/;
const STACK_FOLDER_NAME = /^[a-zA-Z0-9_-]+$/;

/**
 * Whether a new stack may have this name
 * @param name Name
 * @returns Allowed or not
 */
export function isNewStackName(name: unknown): name is string {
    return typeof name === "string" && NEW_STACK_NAME.test(name);
}

/**
 * Whether this can be the name of an existing stack: only a plain folder
 * name, never "..", "a/b" or "", so it can't lead out of the stacks folder
 * @param name Name
 * @returns Allowed or not
 */
export function isStackName(name: unknown): name is string {
    return typeof name === "string" && STACK_FOLDER_NAME.test(name);
}

/**
 * The project name compose makes from a folder name, when neither the compose
 * file nor COMPOSE_PROJECT_NAME sets another one
 * @param name Stack name
 * @returns Compose project
 */
export function composeProjectName(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[_-]+/, "");
}
