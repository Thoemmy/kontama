/** Scheduled jobs of a host (backend/jobs.ts) */
export type JobKind = "backup" | "image_cleanup" | "stack_update";

export interface Job {
    id: number;
    kind: JobKind;
    targetType: "" | "stack" | "volume";
    target: string;
    frequency: "daily" | "weekly";
    /** HH:MM, server time */
    time: string;
    /** 0 = Sunday … 6 = Saturday */
    weekday: number;
    keep: number;
    olderThanDays: number;
    backup: boolean;
    enabled: boolean;
    nextRunAt: string | null;
    lastRunAt: string | null;
    lastResult: "ok" | "warning" | "skipped" | "failed" | "blocked" | null;
    lastSummary: JobSummary | null;
    running: boolean;
}

/** What the last run did (backend/jobs.ts JobSummary) */
export interface JobSummary {
    key?: "backup" | "noVolumes" | "cleanup" | "nothingToRemove" | "updated" | "upToDate" | "gitLinked" | "blocked";
    n?: number;
    bytes?: number;
    dropped?: number;
    /** Volumes whose new backups are much smaller than an old one: old ones kept */
    keptOld?: string[];
    images?: string[];
    text?: string;
}

/** An image the cleanup never removes */
export interface ImagePin {
    repo: string;
    /** Kontama's own: always pinned */
    core: boolean;
}
