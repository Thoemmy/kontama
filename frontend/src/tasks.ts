/*
 * Notification centre: long tasks started in this browser (deploy, pull,
 * backup, scan, ...) with their progress, result and a link.
 *
 * emitAgent() hands every event listed in TRACKED to track(): the task
 * starts when the event is sent and ends with its answer. Scans, signature
 * checks and jobs only queue work on the server; their task stays running
 * and asks the server for its state until the work is done.
 *
 * While a tracked answer is handled, a success toast goes to the task as
 * its result instead of popping up: toasts stay for instant confirmations.
 */
import { reactive, computed } from "vue";

export type TaskState = "running" | "done" | "failed";

export interface Task {
    id: number;
    /** i18n key of the title, task_<kind> */
    kind: string;
    /** Stack, volume, image, ... the task is about */
    subject: string;
    /** For titles that count: "Restart 3 stacks" */
    count?: number;
    /** Host, "" for this one */
    endpoint: string;
    state: TaskState;
    /** Translated progress, e.g. "2 of 5" */
    progress?: string;
    /** Translated result message */
    result?: string;
    /** Route to open */
    link?: string | { path: string; query?: Record<string, string> };
    startedAt: number;
    endedAt?: number;
}

type Answer = { ok?: boolean; msg?: unknown; msgi18n?: boolean; blocked?: unknown; [key: string]: unknown };
type Root = {
    emitAgent(endpoint: string, event: string, ...args: unknown[]): void;
    $t(key: string, values?: unknown): string;
};

const STORE_KEY = "kontama.tasks";
const KEEP = 30;
const POLL_MS = 2500;
/** Give up on a queued scan or job after this long: the panel should not spin forever */
const POLL_LIMIT_MS = 2 * 60 * 60 * 1000;

let nextId = 1;
let root: Root | null = null;

export const taskStore = reactive({
    tasks: loadFinished(),
    /** Finished since the panel was last opened */
    unread: 0,
    /** The panel is open: nothing new is unread */
    open: false,
});

export const runningCount = computed(() => taskStore.tasks.filter(task => task.state === "running").length);

/** The task whose answer is being handled, for the toast helpers */
let current: Task | null = null;

/**
 * Let the store talk to the server (polling queued work) and translate
 * @param app The root component
 */
export function installTasks(app: Root) {
    root = app;
}

/**
 * Tasks kept from earlier visits: finished ones only, a running one died with the page
 * @returns Tasks
 */
function loadFinished(): Task[] {
    try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "[]");
        if (Array.isArray(saved)) {
            const tasks = saved.filter(task => task && typeof task.id === "number" && task.state !== "running") as Task[];
            nextId = Math.max(0, ...tasks.map(task => task.id)) + 1;
            return tasks;
        }
    } catch (e) {
        // Unreadable: start empty
    }
    return [];
}

/** Keep the finished tasks for the next visit */
function save() {
    try {
        localStorage.setItem(STORE_KEY, JSON.stringify(taskStore.tasks.filter(task => task.state !== "running").slice(0, KEEP)));
    } catch (e) {
        // Storage full or off: the list only lives in this page
    }
}

/**
 * Start a task
 * @param kind Title key, task_<kind>
 * @param subject What it is about
 * @param endpoint Host
 * @param link Route to open
 * @returns The task (reactive)
 */
export function startTask(kind: string, subject: string, endpoint = "", link?: Task["link"]): Task {
    taskStore.tasks.unshift({ id: nextId++,
        kind,
        subject,
        endpoint,
        state: "running",
        link,
        startedAt: Date.now() });
    if (taskStore.tasks.length > KEEP) {
        taskStore.tasks.splice(KEEP);
    }
    // The reactive copy: changes to it show
    return taskStore.tasks[0];
}

/**
 * End a task
 * @param task Task
 * @param ok Succeeded
 * @param result Message to show
 */
export function finishTask(task: Task, ok: boolean, result?: string) {
    if (task.state !== "running") {
        return;
    }
    task.state = ok ? "done" : "failed";
    task.progress = undefined;
    if (result) {
        task.result = result;
    }
    task.endedAt = Date.now();
    if (!taskStore.open) {
        taskStore.unread++;
    }
    save();
}

/**
 * Drop a task, e.g. when enforcement's dialog takes over
 * @param task Task
 */
export function dropTask(task: Task) {
    const index = taskStore.tasks.indexOf(task);
    if (index >= 0) {
        taskStore.tasks.splice(index, 1);
    }
}

/** "Clear finished" in the panel */
export function clearFinished() {
    taskStore.tasks = taskStore.tasks.filter(task => task.state === "running");
    taskStore.unread = 0;
    save();
}

/**
 * The panel opened or closed
 * @param open Open
 */
export function setPanelOpen(open: boolean) {
    taskStore.open = open;
    if (open) {
        taskStore.unread = 0;
    }
}

/**
 * A success toast while a tracked answer is handled goes to the task
 * @param msg Translated message
 * @returns Whether the task took it (no toast then)
 */
export function takeSuccessToast(msg: string): boolean {
    if (!current) {
        return false;
    }
    current.result = msg;
    return true;
}

/**
 * An error toast while a tracked answer is handled: the task keeps it too
 * @param msg Translated message
 */
export function noteErrorToast(msg: string) {
    if (current) {
        current.result = msg;
    }
}

// ---- Which events are tasks

type Spec = {
    kind: (args: unknown[]) => string;
    subject: (args: unknown[], t: Root["$t"]) => string;
    link?: (endpoint: string, args: unknown[]) => Task["link"];
    /** The answer only says the work is queued: follow it until it is done */
    follow?: (task: Task, endpoint: string, args: unknown[], res: Answer) => void;
};

const str = (value: unknown) => typeof value === "string" ? value : "";
const stackLink = (endpoint: string, args: unknown[]) => endpoint ? `/compose/${encodeURIComponent(str(args[0]))}/${encodeURIComponent(endpoint)}` : `/compose/${encodeURIComponent(str(args[0]))}`;
const hostQuery = (endpoint: string) => endpoint ? { host: endpoint } : undefined;
const volumeLink = (endpoint: string, args: unknown[], tab?: string) => ({ path: `/volumes/${encodeURIComponent(str(args[0]))}`,
    query: { ...(endpoint ? { host: endpoint } : {}),
        ...(tab ? { tab } : {}) } });
const imagesLink = (endpoint: string) => ({ path: "/images",
    query: hostQuery(endpoint) });
/** "nginx" for one image, "3 images" for more, "all images" for all */
const imagesSubject = (args: unknown[], t: Root["$t"]) => args[0] === "all" ? t("taskAllImages") : Array.isArray(args[0]) && args[0].length !== 1 ? t("taskImages", [ args[0].length ]) : t("taskOneImage");

const stackSpec = (kind: string): Spec => ({ kind: () => kind,
    subject: args => str(args[0]),
    link: stackLink });

const containerSpec = (kind: string): Spec => ({ kind: () => kind,
    subject: args => str(args[0]),
    link: () => "/stacks" });

const TRACKED: Record<string, Spec> = {
    deployStack: stackSpec("deploy"),
    startStack: stackSpec("start"),
    stopStack: stackSpec("stop"),
    restartStack: stackSpec("restart"),
    downStack: stackSpec("down"),
    updateStack: stackSpec("update"),
    startContainer: containerSpec("start"),
    stopContainer: containerSpec("stop"),
    restartContainer: containerSpec("restart"),
    gitSyncStack: { kind: args => args[1] === true ? "gitDeploy" : "gitSync",
        subject: args => str(args[0]),
        link: stackLink },
    pullImage: { kind: () => "pull",
        subject: args => str(args[0]),
        link: imagesLink },
    pruneImages: { kind: () => "prune",
        subject: () => "",
        link: imagesLink },
    checkImageUpdates: { kind: () => "checkUpdates",
        subject: () => "",
        link: imagesLink },
    backupVolume: { kind: () => "backup",
        subject: args => str(args[0]),
        link: (endpoint, args) => volumeLink(endpoint, args, "backups") },
    restoreVolume: { kind: () => "restore",
        subject: args => str(args[0]),
        link: (endpoint, args) => volumeLink(endpoint, args, "backups") },
    scanImages: { kind: () => "scan",
        subject: imagesSubject,
        link: imagesLink,
        follow: (task, endpoint, args) => followQueue(task, endpoint, "scanStatus", args, status => {
            const s = status as { queued?: string[]; scanning?: string | null; errors?: Record<string, string> };
            return { waiting: [ ...(s.queued ?? []), ...(s.scanning ? [ s.scanning ] : []) ],
                errors: s.errors ?? {} };
        }) },
    checkSignatures: { kind: () => "signatures",
        subject: imagesSubject,
        link: imagesLink,
        follow: (task, endpoint, args) => followQueue(task, endpoint, "signatureStatus", args, status => {
            const s = status as { queued?: string[]; checking?: string | null };
            return { waiting: [ ...(s.queued ?? []), ...(s.checking ? [ s.checking ] : []) ],
                errors: {} };
        }) },
    runJob: { kind: () => "job",
        subject: () => "",
        link: endpoint => ({ path: "/settings/jobs",
            query: hostQuery(endpoint) }),
        follow: (task, endpoint, args, res) => followJob(task, endpoint, args[0], res) },
};

/**
 * Start a task for a tracked event and wrap its callback
 * @param endpoint Host
 * @param event Socket event
 * @param args Arguments, the callback last
 * @returns The arguments to send
 */
export function track(endpoint: string, event: string, args: unknown[]): unknown[] {
    const spec = TRACKED[event];
    const callback = args[args.length - 1];
    if (!spec || !root || typeof callback !== "function") {
        return args;
    }
    const t = root.$t.bind(root);
    const params = args.slice(0, -1);
    const task = startTask(spec.kind(params), spec.subject(params, t), endpoint, spec.link?.(endpoint, params));
    const wrapped = (res: Answer, ...rest: unknown[]) => {
        // Enforcement blocked images: its dialog asks; going ahead starts a new task
        if (res && !res.ok && Array.isArray(res.blocked)) {
            dropTask(task);
            return callback(res, ...rest);
        }
        const before = current;
        current = task;
        try {
            return callback(res, ...rest);
        } finally {
            current = before;
            if (!res?.ok) {
                finishTask(task, false, task.result ?? messageOf(res, t));
            } else if (spec.follow) {
                // Queued on the server: the result so far is only "queued"
                task.result = undefined;
                spec.follow(task, endpoint, params, res);
            } else {
                finishTask(task, true, task.result);
            }
        }
    };
    return [ ...params, wrapped ];
}

/**
 * The message of an answer, translated
 * @param res Answer
 * @param t Translate
 * @returns Message
 */
function messageOf(res: Answer | undefined, t: Root["$t"]): string {
    const msg = res?.msg;
    if (msg && typeof msg === "object" && res?.msgi18n) {
        const { key, values } = msg as { key: string; values?: unknown };
        return t(key, values);
    }
    if (typeof msg === "string" && msg) {
        return res?.msgi18n ? t(msg) : msg;
    }
    return t("actionFailed");
}

/**
 * Ask the server for a status now and then
 * @param endpoint Host
 * @param event Status event
 * @param task Task, polling stops when it ends
 * @param step Called with each answer; returns true when done
 */
function poll(endpoint: string, event: string, task: Task, step: (res: Answer) => boolean) {
    const tick = () => {
        if (task.state !== "running" || !root) {
            return;
        }
        if (Date.now() - task.startedAt > POLL_LIMIT_MS) {
            finishTask(task, false, root.$t("taskLost"));
            return;
        }
        root.emitAgent(endpoint, event, (res: Answer) => {
            if (!res?.ok || !step(res)) {
                setTimeout(tick, POLL_MS);
            }
        });
    };
    setTimeout(tick, 300);
}

/**
 * Follow queued images (scans, signature checks) until none of them waits
 * @param task Task
 * @param endpoint Host
 * @param event Status event
 * @param args The event's arguments: "all" or image IDs
 * @param read Waiting image IDs and errors from a status
 */
function followQueue(task: Task, endpoint: string, event: string, args: unknown[], read: (status: unknown) => { waiting: string[]; errors: Record<string, string> }) {
    const ids = Array.isArray(args[0]) ? args[0].map(String) : null;
    poll(endpoint, event, task, res => {
        const { waiting, errors } = read(res.status ?? {});
        const mine = ids ? waiting.filter(id => ids.includes(id)) : waiting;
        if (mine.length > 0) {
            task.progress = root?.$t("taskLeft", [ mine.length ]);
            return false;
        }
        const failed = ids ? ids.filter(id => errors[id]).length : Object.keys(errors).length;
        finishTask(task, failed === 0, failed > 0 ? root?.$t("taskFailedCount", [ failed ]) : undefined);
        return true;
    });
}

/**
 * Follow a job started now until it ran
 * @param task Task
 * @param endpoint Host
 * @param id Job ID
 * @param res The answer to runJob, with the job
 */
function followJob(task: Task, endpoint: string, id: unknown, res: Answer) {
    const job = res.job as { kind?: string; target?: string } | undefined;
    if (job?.kind) {
        task.kind = `job_${job.kind}`;
        task.subject = job.target ?? "";
    }
    poll(endpoint, "listJobs", task, answer => {
        const found = (answer.jobs as { id: unknown; running: boolean; lastResult: string | null }[] | undefined)?.find(item => item.id === id);
        if (!found) {
            finishTask(task, false, root?.$t("taskLost"));
            return true;
        }
        if (found.running) {
            return false;
        }
        const ok = found.lastResult !== "failed" && found.lastResult !== "blocked";
        finishTask(task, ok, found.lastResult && found.lastResult !== "ok" ? root?.$t(`jobResult_${found.lastResult}`, [ "" ]).trim() : undefined);
        return true;
    });
}
