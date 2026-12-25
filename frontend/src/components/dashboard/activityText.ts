/**
 * An activity entry in words (backend/activity.ts), shared by the dashboard
 * card and the activity log page.
 */

/** Actions with their own words; others show as they are */
const ACTIONS = [ "deploy", "save", "delete", "start", "stop", "restart", "update", "down", "exited", "start_service", "stop_service", "restart_service", "start_container", "stop_container", "restart_container", "git_sync", "git_import", "git_auto_deployed", "git_auto_synced", "git_auto_waiting", "git_auto_failed", "git_auto_on", "git_auto_off", "enforce_blocked", "enforce_override" ];

type Translate = (key: string, args?: unknown[]) => string;

/**
 * What happened, without the stack, the detail, the user or the host:
 * "restarted", "started service web"
 * @param t Translate
 * @param entry Entry
 * @param entry.action Action
 * @param entry.service Service, for service actions
 * @returns Words
 */
export function actionWords(t: Translate, entry: { action: string; service?: string }): string {
    const known = ACTIONS.includes(entry.action) || /^job_(backup|image_cleanup|stack_update)_(ok|skipped|failed|blocked)$/.test(entry.action);
    return known ? t(`activity_${entry.action}`, [ entry.service ?? "" ]) : entry.action;
}

/**
 * Whether the entry's detail is worth showing (an exit code, an error, a reason)
 * @param entry Entry
 * @param entry.action Action
 * @param entry.detail Detail
 * @returns Shown
 */
export function showsDetail(entry: { action: string; detail?: string }): boolean {
    return !!entry.detail && (entry.action === "exited" || /^(git_sync|git_auto_|job_|enforce_)/.test(entry.action));
}

export type ActivityKind = "stack" | "exited" | "git" | "jobs" | "enforcement";
export type ActivityTone = "success" | "warning" | "danger" | "neutral";

/**
 * Which kind of entry, as the filters on the activity page have them
 * @param action Action
 * @returns Kind
 */
export function kindOf(action: string): ActivityKind {
    if (action === "exited") {
        return "exited";
    }
    if (action.startsWith("git_")) {
        return "git";
    }
    if (action.startsWith("job_")) {
        return "jobs";
    }
    if (action.startsWith("enforce_")) {
        return "enforcement";
    }
    return "stack";
}

/**
 * How it went: failed and blocked are danger, going ahead anyway and waiting a warning
 * @param action Action
 * @returns Tone
 */
export function toneOf(action: string): ActivityTone {
    if (action === "exited" || action === "delete" || /(_failed|_blocked)$/.test(action) || action === "enforce_blocked") {
        return "danger";
    }
    if (action === "enforce_override" || action === "git_auto_waiting" || action.endsWith("_skipped")) {
        return "warning";
    }
    if ([ "deploy", "start", "start_service", "start_container", "git_auto_deployed" ].includes(action) || action.endsWith("_ok")) {
        return "success";
    }
    return "neutral";
}

/**
 * An icon for the entry
 * @param action Action
 * @returns Font Awesome icon name
 */
export function iconOf(action: string): string {
    const icons: Record<string, string> = {
        deploy: "rocket",
        save: "floppy-disk",
        delete: "trash",
        start: "play",
        start_service: "play",
        start_container: "play",
        stop: "stop",
        stop_service: "stop",
        stop_container: "stop",
        down: "stop",
        restart: "rotate",
        restart_service: "rotate",
        restart_container: "rotate",
        update: "arrow-up",
        exited: "circle-exclamation",
    };
    if (icons[action]) {
        return icons[action];
    }
    switch (kindOf(action)) {
        case "git":
            return "code-branch";
        case "jobs":
            return "clock-rotate-left";
        case "enforcement":
            return "shield-halved";
        default:
            return "circle-info";
    }
}
