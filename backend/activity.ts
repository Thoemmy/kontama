/**
 * Activity log of this host: what users did (deploy, restart, ...), stacks
 * that stopped by themselves, Git syncs, scheduled jobs and enforcement.
 * Shown on the home dashboard and the activity page; the newest MAX_ENTRIES
 * are kept.
 */
import { R } from "redbean-node";
import type { Knex } from "knex";
import { log } from "./log";
import { detailWithReason } from "./action-reason";
import { KontamaSocket } from "./util-server";
import { Stack } from "./stack";
import { EXITED, RUNNING } from "../common/util-common";
import { listContainers } from "./host-overview";
import { composeProjectName } from "../common/stack-name";

const MAX_ENTRIES = 2000;

/** Kinds of entries, for the activity page's filter */
export const ACTIVITY_CATEGORIES = [ "stack", "exited", "git", "jobs", "enforcement" ] as const;
export type ActivityCategory = typeof ACTIVITY_CATEGORIES[number];
const STACK_ACTIONS = [ "deploy", "save", "delete", "start", "stop", "restart", "update", "down", "start_service", "stop_service", "restart_service", "start_container", "stop_container", "restart_container" ];

export interface ActivityEntry {
    id: number;
    /** ISO time, UTC */
    time: string;
    stack: string;
    action: string;
    service?: string;
    username?: string;
    detail?: string;
}

interface ActivityInput {
    stack: string;
    action: string;
    service?: string;
    username?: string;
    detail?: string;
}

/** When a user last acted on each stack, so the watcher doesn't log their Stop as "exited" too */
const lastUserAction = new Map<string, number>();
const USER_ACTION_GRACE = 90_000;

/** Usernames by user id */
const usernames = new Map<number, string>();

/**
 * Forget a removed account's name, so its ID is never shown under it again
 * @param id User ID
 */
export function forgetUsername(id: number) {
    usernames.delete(id);
}

/**
 * The username of the user a socket is logged in as
 * @param socket Socket
 * @returns Username, or undefined
 */
export async function usernameOf(socket: KontamaSocket): Promise<string | undefined> {
    if (!socket.userID) {
        return undefined;
    }
    if (!usernames.has(socket.userID)) {
        const user = await R.findOne("user", " id = ? ", [ socket.userID ]);
        if (user) {
            usernames.set(socket.userID, user.username);
        }
    }
    return usernames.get(socket.userID);
}

/**
 * Add an entry and drop the oldest beyond MAX_ENTRIES. Never throws: the
 * log must not break the action it records.
 * @param entry What happened
 */
export async function recordActivity(entry: ActivityInput): Promise<void> {
    try {
        const [ id ] = await R.knex("activity").insert({
            created_date: new Date().toISOString(),
            stack_name: entry.stack,
            action: entry.action,
            service: entry.service ?? null,
            username: entry.username ?? null,
            detail: detailWithReason(entry.detail) ?? null,
        });
        if (typeof id === "number" && id > MAX_ENTRIES) {
            await R.knex("activity").where("id", "<=", id - MAX_ENTRIES).delete();
        }
    } catch (e) {
        log.warn("activity", "Could not record activity: " + (e instanceof Error ? e.message : e));
    }
}

/**
 * A user is about to act on a stack: the watcher leaves it alone for a while
 * @param stack Stack name
 */
export function markUserAction(stack: string): void {
    lastUserAction.set(stack, Date.now());
}

/**
 * Record something a user did through this socket
 * @param socket The user's socket
 * @param stack Stack name
 * @param action Action, e.g. deploy
 * @param service Service, for service actions
 * @param detail Extra words, e.g. the commit a Git sync went to
 */
export async function recordUserActivity(socket: KontamaSocket, stack: string, action: string, service?: string, detail?: string): Promise<void> {
    lastUserAction.set(stack, Date.now());
    await recordActivity({
        stack,
        action,
        service,
        detail,
        username: await usernameOf(socket),
    });
}

/**
 * When stacks were last deleted in Kontama, as far back as the log goes
 * @returns Time in milliseconds by compose project
 */
export async function stackDeletions(): Promise<Map<string, number>> {
    const rows = await R.knex("activity").where("action", "delete").orderBy("id").select("stack_name", "created_date");
    return new Map(rows.map((row: { stack_name: string; created_date: string }) => [ composeProjectName(row.stack_name), new Date(row.created_date).getTime() ]));
}

/**
 * The newest entries
 * @param limit How many
 * @returns Entries, newest first
 */
export async function getActivity(limit = 20): Promise<ActivityEntry[]> {
    const rows = await R.knex("activity").orderBy("id", "desc").limit(Math.max(1, Math.min(limit, 100)));
    return rows.map(entryOf);
}

/** A query of the activity page */
export interface ActivityQuery {
    /** Entries older than this ID (the last one shown), for "load more" */
    before?: number;
    limit?: number;
    stack?: string;
    category?: ActivityCategory;
    /** Text in the stack, service, user, action or detail */
    search?: string;
}

/**
 * Check a query from the client
 * @param input As sent
 * @returns Query, with unknown values dropped
 */
export function activityQuery(input: unknown): ActivityQuery {
    const q = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    return {
        before: typeof q.before === "number" && Number.isInteger(q.before) && q.before > 0 ? q.before : undefined,
        limit: typeof q.limit === "number" ? Math.max(1, Math.min(Math.floor(q.limit), 200)) : 50,
        stack: typeof q.stack === "string" && q.stack !== "" ? q.stack.slice(0, 200) : undefined,
        category: (ACTIVITY_CATEGORIES as readonly string[]).includes(String(q.category)) ? q.category as ActivityCategory : undefined,
        search: typeof q.search === "string" && q.search.trim() !== "" ? q.search.trim().slice(0, 100) : undefined,
    };
}

/**
 * A page of entries, newest first, with filters
 * @param query Filters and where to start
 * @returns Entries, whether older ones exist, and the stack names in the log
 */
export async function activityPage(query: ActivityQuery): Promise<{ entries: ActivityEntry[]; hasMore: boolean; stacks: string[] }> {
    const limit = query.limit ?? 50;
    const q = R.knex("activity").orderBy("id", "desc").limit(limit + 1);
    if (query.before) {
        q.where("id", "<", query.before);
    }
    if (query.stack) {
        q.where("stack_name", query.stack);
    }
    switch (query.category) {
        case "stack":
            q.whereIn("action", STACK_ACTIONS);
            break;
        case "exited":
            q.where("action", "exited");
            break;
        case "git":
            q.where("action", "like", "git_%");
            break;
        case "jobs":
            q.where("action", "like", "job_%");
            break;
        case "enforcement":
            q.where("action", "like", "enforce_%");
            break;
    }
    if (query.search) {
        // "!" escapes, the same in SQLite and MySQL
        const like = "%" + query.search.replace(/[!%_]/g, c => "!" + c) + "%";
        q.where((w: Knex.QueryBuilder) => {
            for (const column of [ "stack_name", "service", "username", "action", "detail" ]) {
                w.orWhereRaw(`${column} LIKE ? ESCAPE '!'`, [ like ]);
            }
        });
    }
    const rows = await q;
    const stacks = await R.knex("activity").distinct("stack_name").whereNot("stack_name", "").orderBy("stack_name");
    return {
        entries: rows.slice(0, limit).map(entryOf),
        hasMore: rows.length > limit,
        stacks: stacks.map((row: { stack_name: string }) => String(row.stack_name)),
    };
}

/**
 * A row as an entry
 * @param row Row of activity
 * @returns Entry
 */
function entryOf(row: Record<string, unknown>): ActivityEntry {
    return {
        id: row.id as number,
        time: String(row.created_date),
        stack: String(row.stack_name ?? ""),
        action: String(row.action),
        service: (row.service as string | null) ?? undefined,
        username: (row.username as string | null) ?? undefined,
        detail: (row.detail as string | null) ?? undefined,
    };
}

/** Actions that put a new version of a stack in place: deploys, updates, Git syncs, update jobs */
const CHANGE_ACTIONS = [ "deploy", "update", "git_sync", "git_import", "git_auto_deployed", "job_stack_update_ok", "job_stack_update_warning" ];

/**
 * The last time a stack was deployed, updated or synced, for the metadata line of its page
 * @param stack Stack name
 * @returns The entry, or null when the log has none
 */
export async function lastStackChange(stack: string): Promise<ActivityEntry | null> {
    const row = await R.knex("activity").where("stack_name", stack).whereIn("action", CHANGE_ACTIONS).orderBy("id", "desc").first();
    return row ? entryOf(row) : null;
}

/** Stack statuses at the last check of the watcher */
let lastStatuses: Map<string, number> | undefined;

/**
 * Record stacks that went from running to exited since the last call, with
 * the exit codes of their stopped containers. Called every 30 seconds.
 */
export async function watchStackStatuses(): Promise<void> {
    let statuses: Map<string, number>;
    try {
        statuses = await Stack.getStatusList();
    } catch (e) {
        return;
    }
    const previous = lastStatuses;
    lastStatuses = statuses;
    if (!previous) {
        return;
    }

    const now = Date.now();
    const exited = [ ...statuses ]
        .filter(([ name, status ]) => status === EXITED && previous.get(name) === RUNNING)
        .map(([ name ]) => name)
        .filter(name => now - (lastUserAction.get(name) ?? 0) > USER_ACTION_GRACE);
    if (exited.length === 0) {
        return;
    }
    const containers = await listContainers();
    for (const name of exited) {
        const codes = [ ...new Set(containers.filter(c => c.project === name && c.exitCode !== undefined).map(c => c.exitCode)) ];
        await recordActivity({
            stack: name,
            action: "exited",
            detail: codes.length > 0 ? codes.join(", ") : undefined,
        });
    }
}
