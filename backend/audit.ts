/**
 * Audit log: who changed what in Kontama itself, from where. Sign-ins
 * (also failed ones), the password, settings, hosts, registry logins, trust
 * rules, scans, enforcement, jobs, Git repositories, template catalogs,
 * opening a shell, downloading a backup, and data removed or restored.
 * What happens to stacks is in the activity log (activity.ts).
 *
 * Kept on the host the user signs in to, also for what they do on other
 * hosts: those calls pass through this host's agent proxy, which records
 * them with the real user and address. Entries older than the retention
 * setting (30, 90 or 365 days, or unlimited) are removed once a day.
 * Secrets are never stored: values under keys like password or token are
 * masked.
 */
import { R } from "redbean-node";
import type { Knex } from "knex";
import { log } from "./log";
import { Settings } from "./settings";
import { usernameOf } from "./activity";
import { maskSecrets } from "./mask";
import { currentReason, detailWithReason } from "./action-reason";
import type { KontamaSocket } from "./util-server";
import type { KontamaServer } from "./kontama-server";

export const AUDIT_CATEGORIES = [ "auth", "settings", "hosts", "security", "jobs", "git", "access", "data" ] as const;
export type AuditCategory = typeof AUDIT_CATEGORIES[number];

/** Retention choices in days; 0 keeps everything */
export const AUDIT_RETENTION_DAYS = [ 30, 90, 365, 0 ];
export const AUDIT_RETENTION_DEFAULT = 90;

/** Actions by category, for the filter */
const CATEGORY_ACTIONS: Record<AuditCategory, string[]> = {
    auth: [ "login", "login_failed", "login_2fa_failed", "login_blocked", "sso_login", "sso_login_failed", "sso_user_created", "sso_settings", "password_changed", "setup", "sessions_signed_out", "logout", "user_added", "user_updated", "user_password_reset", "user_removed", "permission_denied" ],
    settings: [ "setting_changed", "settings_saved", "template_catalog_added", "template_catalog_removed", "template_catalog_selected" ],
    hosts: [ "agent_added", "agent_removed", "agent_updated", "agent_join_token_created", "agent_joined", "agent_join_refused", "agent_update_started", "agent_key_rotated" ],
    security: [ "registry_login", "registry_logout", "scan_setting", "signature_setting", "signature_rule_saved", "signature_rule_deleted", "enforcement_setting", "enforce_override" ],
    jobs: [ "job_saved", "job_enabled", "job_deleted", "job_run", "image_pinned" ],
    git: [ "git_repo_added", "git_repo_updated", "git_repo_removed", "git_stack_linked", "git_stack_unlinked", "git_auto_deploy" ],
    access: [ "console_opened", "shell_opened", "backup_downloaded" ],
    data: [ "volume_created", "volume_removed", "volumes_removed", "volume_restored", "backup_created", "backup_tested", "backup_deleted", "image_pulled", "image_removed", "images_pruned", "network_created", "network_removed", "networks_pruned", "stack_path_deleted", "stack_deleted", "container_removed", "volume_path_deleted" ],
};

/** An entry as the audit page shows it */
export interface AuditEntry {
    id: number;
    time: string;
    action: string;
    result?: string;
    username?: string;
    ip?: string;
    userAgent?: string;
    endpoint: string;
    target?: string;
    detail?: string;
}

/** What to record */
export interface AuditInput {
    action: string;
    /** The user's socket: username, address and browser come from it */
    socket?: KontamaSocket;
    /** When there is no logged-in socket yet (a failed sign-in) */
    username?: string;
    ok?: boolean;
    endpoint?: string;
    target?: string;
    detail?: unknown;
    /** Address and browser of an HTTP request (single sign-on), without a socket */
    ip?: string;
    userAgent?: string;
    /** Why (a destructive action); defaults to the reason of the event being handled */
    reason?: string;
}

let server: KontamaServer | undefined;

/** Keys whose values are never stored */
const SECRET_KEY = /pass|token|secret|auth|credential|private|apikey|api_key/i;

/**
 * A copy of a value with secrets masked, as short text
 * @param value Value sent
 * @returns Text, at most 2000 characters
 */
export function auditText(value: unknown): string {
    const mask = (v: unknown, depth: number): unknown => {
        if (depth > 4) {
            return "…";
        }
        if (Array.isArray(v)) {
            return v.slice(0, 50).map(item => mask(item, depth + 1));
        }
        if (v && typeof v === "object") {
            const out: Record<string, unknown> = {};
            for (const [ key, item ] of Object.entries(v)) {
                out[key] = SECRET_KEY.test(key) && item !== "" && item !== null && item !== undefined ? "***" : mask(item, depth + 1);
            }
            return out;
        }
        if (typeof v === "string") {
            return maskSecrets(v);
        }
        return v;
    };
    const text = typeof value === "string" ? maskSecrets(value) : JSON.stringify(mask(value, 0)) ?? "";
    return text.length > 2000 ? text.slice(0, 1999) + "…" : text;
}

/**
 * Add an entry. Never throws: the log must not break what it records.
 * @param entry What happened
 */
/**
 * An entry's detail as stored, with the reason for the action
 * @param entry What to record
 * @returns Text or null
 */
function auditDetail(entry: AuditInput): string | null {
    const detail = entry.detail === undefined || entry.detail === "" ? undefined : auditText(entry.detail);
    const withReason = entry.reason !== undefined
        ? (entry.reason ? (detail ? `${detail} · Reason: ${entry.reason}` : `Reason: ${entry.reason}`) : detail)
        : detailWithReason(detail);
    return withReason === undefined ? null : auditText(withReason);
}

export async function recordAudit(entry: AuditInput): Promise<void> {
    try {
        let ip = entry.ip;
        let userAgent = entry.userAgent?.slice(0, 255);
        if (entry.socket) {
            ip = server ? await server.getClientIP(entry.socket) : undefined;
            const ua = entry.socket.client?.conn?.request?.headers?.["user-agent"];
            userAgent = typeof ua === "string" ? ua.slice(0, 255) : undefined;
        }
        const username = entry.username ?? (entry.socket ? await usernameOf(entry.socket) : undefined);
        await R.knex("audit").insert({
            created_date: new Date().toISOString(),
            action: entry.action,
            result: entry.ok === undefined ? null : entry.ok ? "ok" : "failed",
            username: username ? String(username).slice(0, 255) : null,
            ip: ip ? ip.slice(0, 64) : null,
            user_agent: userAgent ?? null,
            endpoint: (entry.endpoint ?? "").slice(0, 255),
            target: entry.target ? maskSecrets(String(entry.target)).slice(0, 255) : null,
            detail: auditDetail(entry),
        });
    } catch (e) {
        log.warn("audit", "Could not record audit entry: " + (e instanceof Error ? e.message : e));
    }
}

/** How a host event is recorded: its action, and what it was done to */
interface AgentAudit {
    action: string;
    target?: (args: unknown[]) => unknown;
    detail?: (args: unknown[]) => unknown;
}

const str = (v: unknown) => typeof v === "string" || typeof v === "number" ? String(v) : "";
const field = (v: unknown, key: string) => v && typeof v === "object" ? str((v as Record<string, unknown>)[key]) : "";

/** Host events worth recording; the rest (lists, status, stack actions) are not */
const AGENT_EVENTS: Record<string, AgentAudit> = {
    setEnforcementSetting: { action: "enforcement_setting",
        target: a => a[0],
        detail: a => a[1] },
    setScanSetting: { action: "scan_setting",
        target: a => a[0],
        detail: a => a[1] },
    setSignatureSetting: { action: "signature_setting",
        target: a => a[0],
        detail: a => a[1] },
    saveSignatureRule: { action: "signature_rule_saved",
        target: a => field(a[0], "pattern") || field(a[0], "id"),
        detail: a => a[0] },
    deleteSignatureRule: { action: "signature_rule_deleted",
        target: a => a[0] },
    registryLogin: { action: "registry_login",
        target: a => field(a[0], "server"),
        detail: a => ({ username: field(a[0], "username") }) },
    registryLogout: { action: "registry_logout",
        target: a => a[0] },
    saveJob: { action: "job_saved",
        target: a => [ field(a[1], "kind"), field(a[1], "target") ].filter(Boolean).join(" ") || a[0],
        detail: a => a[1] },
    setJobEnabled: { action: "job_enabled",
        target: a => a[0],
        detail: a => a[1] },
    deleteJob: { action: "job_deleted",
        target: a => a[0] },
    runJob: { action: "job_run",
        target: a => a[0] },
    setImagePin: { action: "image_pinned",
        target: a => a[0],
        detail: a => a[1] },
    gitAddRepo: { action: "git_repo_added",
        target: a => field(a[0], "url") || field(a[0], "name"),
        detail: a => a[0] },
    gitUpdateRepo: { action: "git_repo_updated",
        target: a => field(a[1], "url") || a[0],
        detail: a => a[1] },
    gitRemoveRepo: { action: "git_repo_removed",
        target: a => a[0] },
    gitLinkStack: { action: "git_stack_linked",
        target: a => a[0],
        detail: a => ({ repo: a[1],
            folder: a[2] }) },
    gitUnlinkStack: { action: "git_stack_unlinked",
        target: a => a[0] },
    gitSetAutoDeploy: { action: "git_auto_deploy",
        target: a => a[0],
        detail: a => a[1] },
    mainTerminal: { action: "console_opened",
        target: a => a[0] },
    interactiveTerminal: { action: "shell_opened",
        target: a => `${str(a[0])}/${str(a[1])}`,
        detail: a => a[2] },
    volumeBackupDownload: { action: "backup_downloaded",
        target: a => a[0],
        detail: a => a[1] },
    createVolume: { action: "volume_created",
        target: a => a[0] },
    removeVolume: { action: "volume_removed",
        target: a => a[0] },
    removeVolumes: { action: "volumes_removed",
        target: a => Array.isArray(a[0]) ? a[0].join(", ") : a[0] },
    backupVolume: { action: "backup_created",
        target: a => a[0] },
    restoreVolume: { action: "volume_restored",
        target: a => a[0],
        detail: a => a[1] },
    testBackupRestore: { action: "backup_tested",
        target: a => a[0],
        detail: a => a[1] },
    deleteVolumeBackup: { action: "backup_deleted",
        target: a => a[0],
        detail: a => a[1] },
    pullImage: { action: "image_pulled",
        target: a => a[0] },
    removeImage: { action: "image_removed",
        target: a => a[0] },
    pruneImages: { action: "images_pruned",
        detail: a => a[0] === true ? "all unused" : "dangling" },
    createNetwork: { action: "network_created",
        target: a => field(a[0], "name"),
        detail: a => a[0] },
    removeNetwork: { action: "network_removed",
        target: a => a[0] },
    pruneNetworks: { action: "networks_pruned" },
    volumeDeletePath: { action: "volume_path_deleted",
        target: a => `${str(a[0])}/${str(a[1])}` },
    deleteStack: { action: "stack_deleted",
        target: a => a[0] },
    removeContainer: { action: "container_removed",
        target: a => a[0] },
    deleteStackPath: { action: "stack_path_deleted",
        target: a => `${str(a[0])}/${str(a[1])}` },
};

/**
 * A call to a host, as the agent proxy passes it on: worth recording ones
 * get a callback that records the result first
 * @param socket The user's socket
 * @param endpoint Host, "" for this one
 * @param event Event name
 * @param args Arguments, the callback last
 * @returns Arguments to pass on
 */
export function auditAgentCall(socket: KontamaSocket, endpoint: string, event: string, args: unknown[]): unknown[] {
    const spec = AGENT_EVENTS[event];
    if (!spec) {
        return args;
    }
    const callback = typeof args[args.length - 1] === "function" ? args[args.length - 1] as (res: unknown) => void : undefined;
    const values = callback ? args.slice(0, -1) : args;
    // Taken now: another host's answer arrives outside this event's context
    const reason = currentReason();
    const record = (ok: boolean | undefined, error?: string) => {
        let target: unknown;
        let detail: unknown;
        try {
            target = spec.target?.(values);
            detail = spec.detail?.(values);
        } catch {
            // Odd arguments: record the action alone
        }
        recordAudit({
            action: spec.action,
            socket,
            endpoint,
            ok,
            target: str(target) || undefined,
            detail: error ? { ...(detail !== undefined ? { sent: detail } : {}),
                error } : detail,
            reason,
        });
    };
    if (!callback) {
        record(undefined);
        return args;
    }
    return [ ...values, (res: unknown) => {
        const answer = res && typeof res === "object" ? res as Record<string, unknown> : {};
        record(answer.ok === true, answer.ok === true ? undefined : str(answer.msg) || undefined);
        callback(res);
    } ];
}

/** The retention setting in days, 0 for unlimited */
export async function auditRetention(): Promise<number> {
    const value = await Settings.get("auditRetentionDays");
    return typeof value === "number" && AUDIT_RETENTION_DAYS.includes(value) ? value : AUDIT_RETENTION_DEFAULT;
}

/** Remove entries older than the retention setting */
export async function pruneAudit(): Promise<void> {
    try {
        const days = await auditRetention();
        if (days > 0) {
            const removed = await R.knex("audit").where("created_date", "<", new Date(Date.now() - days * 864e5).toISOString()).delete();
            if (removed > 0) {
                log.info("audit", `Removed ${removed} audit entries older than ${days} days`);
            }
        }
    } catch (e) {
        log.warn("audit", "Could not prune the audit log: " + (e instanceof Error ? e.message : e));
    }
}

/**
 * Start: remember the server (for client addresses), prune now and daily
 * @param kontamaServer Server
 */
export function startAudit(kontamaServer: KontamaServer): void {
    server = kontamaServer;
    pruneAudit();
    setInterval(pruneAudit, 864e5).unref();
}

/** A query of the audit page */
export interface AuditQuery {
    before?: number;
    limit?: number;
    category?: AuditCategory;
    username?: string;
    failed?: boolean;
    search?: string;
}

/**
 * A query from the client, checked
 * @param input What the client sent
 * @returns Query
 */
export function auditQuery(input: unknown): AuditQuery {
    const q = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    return {
        before: typeof q.before === "number" && Number.isInteger(q.before) && q.before > 0 ? q.before : undefined,
        limit: typeof q.limit === "number" ? Math.max(1, Math.min(Math.floor(q.limit), 200)) : 50,
        category: (AUDIT_CATEGORIES as readonly string[]).includes(String(q.category)) ? q.category as AuditCategory : undefined,
        username: typeof q.username === "string" && q.username !== "" ? q.username.slice(0, 255) : undefined,
        failed: q.failed === true ? true : undefined,
        search: typeof q.search === "string" && q.search.trim() !== "" ? q.search.trim().slice(0, 100) : undefined,
    };
}

/**
 * A page of entries, newest first, with filters
 * @param query Filters and where to start
 * @returns Entries, whether older ones exist, the users in the log and the retention
 */
export async function auditPage(query: AuditQuery): Promise<{ entries: AuditEntry[]; hasMore: boolean; users: string[]; retentionDays: number }> {
    const limit = query.limit ?? 50;
    const q = R.knex("audit").orderBy("id", "desc").limit(limit + 1);
    if (query.before) {
        q.where("id", "<", query.before);
    }
    if (query.category) {
        q.whereIn("action", CATEGORY_ACTIONS[query.category]);
    }
    if (query.username) {
        q.where("username", query.username);
    }
    if (query.failed) {
        q.where("result", "failed");
    }
    if (query.search) {
        // "!" escapes, the same in SQLite and MySQL
        const like = "%" + query.search.replace(/[!%_]/g, c => "!" + c) + "%";
        q.where((w: Knex.QueryBuilder) => {
            for (const column of [ "action", "username", "ip", "target", "detail", "endpoint" ]) {
                w.orWhereRaw(`${column} LIKE ? ESCAPE '!'`, [ like ]);
            }
        });
    }
    const rows = await q;
    const users = await R.knex("audit").distinct("username").whereNotNull("username").orderBy("username");
    return {
        entries: rows.slice(0, limit).map((row: Record<string, unknown>) => ({
            id: row.id as number,
            time: String(row.created_date),
            action: String(row.action),
            result: row.result ? String(row.result) : undefined,
            username: row.username ? String(row.username) : undefined,
            ip: row.ip ? String(row.ip) : undefined,
            userAgent: row.user_agent ? String(row.user_agent) : undefined,
            endpoint: String(row.endpoint ?? ""),
            target: row.target ? String(row.target) : undefined,
            detail: row.detail ? String(row.detail) : undefined,
        })),
        hasMore: rows.length > limit,
        users: users.map((row: { username: string }) => String(row.username)),
        retentionDays: await auditRetention(),
    };
}

/** What the metadata line of an object page shows: who did the last change, and when */
export interface LastChange {
    action: string;
    time: string;
    username?: string;
}

/** The changes the metadata line of each kind of object shows */
const META_ACTIONS: Record<string, string[]> = {
    image: [ "image_pulled" ],
    volume: [ "backup_created", "volume_restored", "volume_created" ],
};

/**
 * The last successful change of an image or volume in the audit log, for
 * its metadata line. Only the action, time and user: no address or browser,
 * so anyone who sees the page may see it.
 * @param input { kind: "image" | "volume", endpoint, targets: names it is known by }
 * @returns The change, or null when the log has none
 */
export async function lastChangeOf(input: unknown): Promise<LastChange | null> {
    const q = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const actions = META_ACTIONS[String(q.kind)];
    const targets = Array.isArray(q.targets) ? q.targets.filter((t): t is string => typeof t === "string" && t !== "").slice(0, 50).map(t => t.slice(0, 500)) : [];
    if (!actions || targets.length === 0) {
        return null;
    }
    const row = await R.knex("audit")
        .whereIn("action", actions)
        .whereIn("target", targets)
        .where("endpoint", typeof q.endpoint === "string" ? q.endpoint : "")
        .where((w: Knex.QueryBuilder) => w.whereNull("result").orWhereNot("result", "failed"))
        .orderBy("id", "desc")
        .first();
    if (!row) {
        return null;
    }
    return { action: String(row.action),
        time: String(row.created_date),
        username: row.username ? String(row.username) : undefined };
}

/** The audit actions the History tab of each kind of object shows */
const HISTORY_ACTIONS: Record<string, string[]> = {
    stack: [ "git_stack_linked", "git_stack_unlinked", "git_auto_deploy" ],
    image: [ "image_pulled", "image_removed", "image_pinned", "enforce_override" ],
    volume: [ "volume_created", "volume_removed", "backup_created", "volume_restored", "backup_tested", "backup_deleted", "backup_downloaded" ],
};

/** Stack actions whose target is "stack/service" or "stack/path" */
const HISTORY_STACK_PATH_ACTIONS = [ "shell_opened", "stack_path_deleted" ];

/**
 * The audit entries of one stack, image or volume, for its History tab.
 * Address, browser and detail only for admins: anyone who may see the
 * page may see who did what and when, as in the metadata line.
 * @param input { kind, endpoint, targets: names it is known by, before, limit }
 * @param full With address, browser and detail
 * @returns Entries, newest first, and whether older ones exist
 */
export async function objectHistory(input: unknown, full: boolean): Promise<{ entries: AuditEntry[]; hasMore: boolean }> {
    const q = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const kind = String(q.kind);
    const actions = HISTORY_ACTIONS[kind];
    const targets = Array.isArray(q.targets) ? q.targets.filter((t): t is string => typeof t === "string" && t !== "").slice(0, 50).map(t => t.slice(0, 500)) : [];
    if (!actions || targets.length === 0) {
        return { entries: [],
            hasMore: false };
    }
    const limit = typeof q.limit === "number" && Number.isInteger(q.limit) && q.limit > 0 ? Math.min(q.limit, 200) : 50;
    const query = R.knex("audit")
        .where("endpoint", typeof q.endpoint === "string" ? q.endpoint : "")
        .where((w: Knex.QueryBuilder) => {
            w.where((a: Knex.QueryBuilder) => a.whereIn("action", actions).whereIn("target", targets));
            if (kind === "stack") {
                // "!" escapes, the same in SQLite and MySQL
                const like = targets[0].replace(/[!%_]/g, c => "!" + c) + "/%";
                w.orWhere((a: Knex.QueryBuilder) => a.whereIn("action", HISTORY_STACK_PATH_ACTIONS).whereRaw("target LIKE ? ESCAPE '!'", [ like ]));
            }
        })
        .orderBy("id", "desc")
        .limit(limit + 1);
    if (typeof q.before === "number" && Number.isInteger(q.before) && q.before > 0) {
        query.where("id", "<", q.before);
    }
    const rows = await query;
    return {
        entries: rows.slice(0, limit).map((row: Record<string, unknown>) => ({
            id: row.id as number,
            time: String(row.created_date),
            action: String(row.action),
            result: row.result ? String(row.result) : undefined,
            username: row.username ? String(row.username) : undefined,
            endpoint: String(row.endpoint ?? ""),
            target: row.target ? String(row.target) : undefined,
            ...(full ? {
                ip: row.ip ? String(row.ip) : undefined,
                userAgent: row.user_agent ? String(row.user_agent) : undefined,
                detail: row.detail ? String(row.detail) : undefined,
            } : {}),
        })),
        hasMore: rows.length > limit,
    };
}
