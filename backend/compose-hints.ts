/**
 * Compose hints that a user hid for a stack. The rules are in
 * common/compose-hints.ts, used by the editor and by stack-hardening.ts for
 * the grade in the stack list; this module remembers which hints were
 * hidden, per stack, so compose.yaml stays as it is.
 */
import { Settings } from "./settings";
import { ValidationError } from "./util-server";

const KEY = "composeHintsHidden";
const STACK_NAME = /^[a-z0-9_-]+$/;
/** e.g. latest:web, ports:web:8080 */
const HINT_ID = /^[a-z_]+:[^\s]{1,200}$/;
const MAX_PER_STACK = 200;

/**
 * Throw unless the name is a valid stack name
 * @param stack Stack name
 */
function checkStack(stack: unknown): asserts stack is string {
    if (typeof stack !== "string" || !STACK_NAME.test(stack)) {
        throw new ValidationError("Invalid stack name");
    }
}

/**
 * All hidden hints of this host
 * @returns Stack → hint IDs
 */
async function allHidden(): Promise<Record<string, string[]>> {
    const value = await Settings.get(KEY);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string[]> : {};
}

/**
 * The hints hidden for a stack
 * @param stack Stack name
 * @returns Hint IDs
 */
export async function hiddenHints(stack: unknown): Promise<string[]> {
    checkStack(stack);
    const list = (await allHidden())[stack];
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
}

/**
 * Hide a hint for a stack, or show it again
 * @param stack Stack name
 * @param id Hint ID
 * @param hidden Hide or show
 * @returns The stack's hidden hints
 */
export async function setHintHidden(stack: unknown, id: unknown, hidden: unknown): Promise<string[]> {
    checkStack(stack);
    if (typeof id !== "string" || !HINT_ID.test(id)) {
        throw new ValidationError("Invalid hint");
    }
    const all = await allHidden();
    const list = new Set(Array.isArray(all[stack]) ? all[stack] : []);
    if (hidden === true) {
        list.add(id);
    } else {
        list.delete(id);
    }
    if (list.size > MAX_PER_STACK) {
        throw new ValidationError("Too many hidden hints");
    }
    if (list.size === 0) {
        delete all[stack];
    } else {
        all[stack] = [ ...list ].sort();
    }
    await Settings.set(KEY, all);
    return all[stack] ?? [];
}

/**
 * Forget a stack's hidden hints, e.g. when it is deleted
 * @param stack Stack name
 */
export async function forgetHints(stack: string): Promise<void> {
    const all = await allHidden();
    if (stack in all) {
        delete all[stack];
        await Settings.set(KEY, all);
    }
}
