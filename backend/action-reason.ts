/**
 * The reason a user gives for a destructive action ("Why?", optional), carried
 * with the action into the audit and activity logs.
 *
 * The client adds a marker object `{ actionReason: "..." }` among an event's
 * arguments. The socket middleware (kontama-server.ts) takes it out before any
 * handler sees the arguments and runs the event inside this context, so
 * recordAudit and recordActivity add "Reason: ..." to what they write. When the
 * event is passed on to another host, the marker goes along (agent-manager.ts).
 */
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<{ reason: string }>();

/** Longest reason kept */
const MAX_REASON = 500;

/**
 * Whether an argument is the reason marker
 * @param arg An event argument
 * @returns Is the marker
 */
function isMarker(arg: unknown): arg is { actionReason: unknown } {
    return typeof arg === "object" && arg !== null && !Array.isArray(arg)
        && Object.keys(arg).length === 1 && "actionReason" in arg;
}

/**
 * Take the reason marker out of a packet's arguments
 * @param packet [ event, ...args ], changed in place
 * @returns The reason, trimmed and cut, or "" when there is none
 */
export function takeReason(packet: unknown[]): string {
    const index = packet.findIndex((arg, i) => i > 0 && isMarker(arg));
    if (index < 0) {
        return "";
    }
    const [ marker ] = packet.splice(index, 1) as { actionReason: unknown }[];
    return typeof marker.actionReason === "string" ? marker.actionReason.trim().slice(0, MAX_REASON) : "";
}

/**
 * Run an event's handling with its reason
 * @param reason The reason, "" for none
 * @param fn What to run
 * @returns What fn returns
 */
export function withReason<T>(reason: string, fn: () => T): T {
    return reason ? store.run({ reason }, fn) : fn();
}

/**
 * The reason of the action being handled
 * @returns The reason, or ""
 */
export function currentReason(): string {
    return store.getStore()?.reason ?? "";
}

/**
 * Arguments to pass an event on to another host, with the reason marker
 * put back before the callback
 * @param args The event's arguments
 * @returns Arguments
 */
export function argsWithReason(args: unknown[]): unknown[] {
    const reason = currentReason();
    if (!reason) {
        return args;
    }
    const marker = { actionReason: reason };
    const last = args[args.length - 1];
    return typeof last === "function" ? [ ...args.slice(0, -1), marker, last ] : [ ...args, marker ];
}

/**
 * A log line's detail with the reason added
 * @param detail The detail, may be empty
 * @returns Detail
 */
export function detailWithReason(detail: string | undefined): string | undefined {
    const reason = currentReason();
    if (!reason) {
        return detail;
    }
    return detail ? `${detail} · Reason: ${reason}` : `Reason: ${reason}`;
}
