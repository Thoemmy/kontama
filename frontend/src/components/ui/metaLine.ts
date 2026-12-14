/*
 * Texts of the metadata line (DkMetaLine.vue): the last change of an object
 */
import { watch } from "vue";
import { i18n } from "../../i18n";
import { taskStore } from "../../tasks";
import { shortDuration, localDateTime } from "../stack/stackDetails";
import type { MetaItem } from "./DkMetaLine.vue";

/** A change as the backend sends it (activity or audit log) */
export interface LastChange {
    action: string;
    time: string;
    username?: string;
}

/**
 * "just now", "3 h 20 min ago", "12 d ago": days alone once it is two days or more
 * @param ms How long ago
 * @returns Text, to stand inside a sentence
 */
export function agoText(ms: number): string {
    const t = i18n.global.t;
    if (ms < 60 * 1000) {
        return t("metaJustNow");
    }
    const days = Math.floor(ms / (24 * 60 * 60 * 1000));
    return t("taskAgo", [ days >= 2 ? t("unitDays", [ days ]) : shortDuration(ms) ]);
}

/** Actions with a text; others show nothing */
const KNOWN = [ "deploy", "update", "git_sync", "git_import", "git_auto_deployed", "job_stack_update_ok", "job_stack_update_warning",
    "image_pulled", "backup_created", "volume_restored", "volume_created" ];

/**
 * "Deployed by anna 2 h ago", "Auto-deployed from Git 5 min ago"
 * @param change The change, null for none
 * @param now Now, in ms (ticks the time on)
 * @returns The item, or null
 */
export function lastChangeItem(change: LastChange | null | undefined, now = Date.now()): MetaItem | null {
    if (!change || !KNOWN.includes(change.action)) {
        return null;
    }
    const t = i18n.global.t;
    const when = new Date(change.time);
    if (Number.isNaN(when.getTime())) {
        return null;
    }
    const ago = agoText(now - when.getTime());
    const action = change.action.startsWith("job_stack_update") ? "job_update" : change.action;
    const text = change.username ? t(`metaBy_${action}`, [ change.username, ago ]) : t(`metaNoUser_${action}`, [ ago ]);
    return { key: "changed",
        icon: "clock-rotate-left",
        text,
        title: localDateTime(when) };
}

/**
 * Call back whenever a task of the notification centre ends (a backup, a pull, ...),
 * so a metadata line can ask again
 * @param callback Called after a task ended
 */
export function onTaskFinished(callback: () => void) {
    watch(() => taskStore.tasks.filter(task => task.state !== "running").map(task => task.id).join(), (now, before) => {
        if (now !== before) {
            callback();
        }
    });
}
