/**
 * Stacks loaded from a Git repository, the way Argo CD does it: Git holds
 * the compose file (and any config files beside it), the host keeps its
 * own .env and data.
 *
 * Each repository is cloned once into data/git/<id> without a working
 * copy, and fetched every 5 minutes or on request. A linked stack names a
 * folder of the repository; syncing copies the files of that folder at the
 * branch's tip into the stack folder. Nothing is ever written back to Git.
 *
 * A stack is
 *   behind: the folder changed in Git since the last sync
 *   drift:  a synced file was changed (or deleted) on the host
 * and both can be true at once.
 *
 * With auto-deploy on (off by default), a stack that is behind is synced
 * after each fetch and, if it is running, deployed (optionally with a volume
 * backup first). It waits instead while the stack has local changes or its
 * .env lacks variables that the folder's .env.example lists. A sync overwrites local changes to synced
 * files, deletes files Git deleted, and never touches .env or any file
 * Git doesn't have (data folders, for instance).
 */
import fs from "fs";
import fsAsync from "fs/promises";
import path from "path";
import git from "isomorphic-git";
import http from "isomorphic-git/http/node";
import { R } from "redbean-node";
import { log } from "./log";
import { KontamaServer } from "./kontama-server";
import { ValidationError } from "./util-server";
import { acceptedComposeFileNames } from "../common/util-common";
import { Stack } from "./stack";
import { projectFolderExists } from "./stack-names";
import { isNewStackName, isStackName } from "../common/stack-name";
import { markUserAction, recordActivity } from "./activity";

/** How often a repository can be checked, in minutes; 5 unless the user picks another */
export const FETCH_CHOICES = [ 1, 5, 15, 60 ];
const DEFAULT_FETCH_MINUTES = 5;
/** The scheduler looks this often which repositories are due (a database read, no network) */
const TICK = 15 * 1000;
const FIRST_FETCH_DELAY = 30 * 1000;

/**
 * A valid check interval, or throw
 * @param value Minutes from the browser
 * @returns Minutes
 */
function checkFetchMinutes(value: unknown): number {
    if (typeof value !== "number" || !FETCH_CHOICES.includes(value)) {
        throw new ValidationError("Check every 1, 5, 15 or 60 minutes");
    }
    return value;
}
/** Biggest file the diff shows as text */
const MAX_DIFF_BYTES = 256 * 1024;
/** Commits looked at for the "new commits" list */
const LOG_DEPTH = 200;

export interface GitRepo {
    id: number;
    url: string;
    branch: string;
    hasToken: boolean;
    headCommit: string | null;
    fetchedAt: string | null;
    error: string | null;
    /** Checked for new commits every so many minutes */
    fetchMinutes: number;
    /** Stacks linked to it */
    stacks: string[];
}

export interface GitCommit {
    oid: string;
    message: string;
    author: string;
    date: string;
}

export interface StackGitStatus {
    repoId: number;
    url: string;
    branch: string;
    path: string;
    syncedCommit: string | null;
    syncedAt: string | null;
    headCommit: string | null;
    fetchedAt: string | null;
    /** The repository couldn't be fetched, or the folder is gone */
    error: string | null;
    behind: boolean;
    drift: boolean;
    /** Commits since the last sync that changed the folder, newest first */
    newCommits: GitCommit[];
    /** Files that differ between the stack folder and Git */
    changedFiles: string[];
    autoDeploy: boolean;
    backupFirst: boolean;
    lastAuto: AutoResult | null;
    /** Git's folder has a .env.example */
    envExample: boolean;
    /** Variables .env.example lists that neither .env nor global.env sets */
    envMissing: string[];
}

/** What the last auto-deploy did, or why it waits */
export interface AutoResult {
    at: string;
    commit: string;
    /** deployed; synced (stack not running, files only); waiting; failed */
    result: "deployed" | "synced" | "waiting" | "failed";
    /** waiting: drift or env; failed: the error */
    reason?: string;
    /** env: the missing variables */
    missing?: string[];
}

export interface GitFileDiff {
    path: string;
    /** On the host, null when missing */
    local: string | null;
    /** In Git at the branch's tip, null when Git deleted it */
    git: string | null;
    binary: boolean;
}

interface RepoRow {
    id: number;
    url: string;
    branch: string;
    token: string | null;
    head_commit: string | null;
    fetched_at: string | null;
    error: string | null;
    fetch_minutes?: number;
}

interface LinkRow {
    stack_name: string;
    repo_id: number;
    path: string;
    synced_commit: string | null;
    synced_at: string | null;
    auto_deploy?: number | boolean;
    backup_first?: number | boolean;
    last_auto?: string | null;
}

/** path in the folder → blob id and mode */
type FileMap = Map<string, { oid: string; mode: string }>;

/**
 * A repository URL Kontama accepts: http(s) only, no credentials in it
 * @param url As typed
 * @returns Cleaned URL
 */
export function checkRepoURL(url: unknown): string {
    if (typeof url !== "string" || url.trim() === "") {
        throw new ValidationError("Repository URL is required");
    }
    let parsed: URL;
    try {
        parsed = new URL(url.trim());
    } catch (e) {
        throw new ValidationError("Invalid repository URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new ValidationError("Only http(s) repository URLs are supported");
    }
    if (parsed.username || parsed.password) {
        throw new ValidationError("Put the token in the token field, not in the URL");
    }
    return parsed.toString().replace(/\/$/, "");
}

/**
 * A folder of a repository: relative, forward slashes, no "..", no leading or trailing slash
 * @param folder As typed
 * @returns Cleaned folder, "" for the top
 */
export function checkRepoPath(folder: unknown): string {
    if (folder === undefined || folder === null) {
        return "";
    }
    if (typeof folder !== "string") {
        throw new ValidationError("Folder must be a string");
    }
    const parts = folder.replace(/\\/g, "/").split("/").filter(part => part !== "" && part !== ".");
    if (parts.some(part => part === "..")) {
        throw new ValidationError("Folder must be inside the repository");
    }
    return parts.join("/");
}

/**
 * Stack name for a folder: its last part, lowercase, other characters as "-"
 * @param folder Folder in the repository
 * @param url Repository URL, for the top folder
 * @returns Suggested name
 */
export function stackNameFor(folder: string, url: string): string {
    const last = folder ? folder.split("/").pop() as string : (url.split("/").pop() ?? "stack").replace(/\.git$/, "");
    return last.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "stack";
}

export class GitSync {
    static instance: GitSync;

    protected server: KontamaServer;
    protected timer?: NodeJS.Timeout;
    /** Repositories being fetched, so two fetches of one don't overlap */
    protected fetching = new Map<number, Promise<void>>();
    /** behind/drift per stack, for the stack list */
    protected summary = new Map<string, { behind: boolean; drift: boolean; error: boolean; auto: boolean }>();
    /** Stacks being auto-deployed */
    protected deploying = new Set<string>();
    /** When each repository was last fetched (or tried), for the schedule */
    protected lastFetch = new Map<number, number>();

    constructor(server: KontamaServer) {
        this.server = server;
        GitSync.instance = this;
    }

    /** Fetch each repository as often as it is set to */
    start() {
        const run = async () => {
            try {
                await this.fetchDue();
            } catch (e) {
                log.warn("git", "Fetch failed: " + (e instanceof Error ? e.message : e));
            }
            this.timer = setTimeout(run, TICK);
        };
        this.timer = setTimeout(run, FIRST_FETCH_DELAY);
        // The stack list shows the state from the start
        this.refreshSummary().catch(() => {});
    }

    protected repoDir(id: number): string {
        return path.join(this.server.config.dataDir, "git", String(id));
    }

    protected auth(row: RepoRow) {
        return row.token ? () => ({ username: "x-access-token",
            password: row.token as string }) : undefined;
    }

    // ---- Repositories

    /**
     * All repositories, without tokens
     * @returns List
     */
    async listRepos(): Promise<GitRepo[]> {
        const rows: RepoRow[] = await R.knex("git_repo").orderBy("id");
        const links: LinkRow[] = await R.knex("stack_git");
        return rows.map(row => this.repoJSON(row, links));
    }

    protected repoJSON(row: RepoRow, links: LinkRow[]): GitRepo {
        return {
            id: row.id,
            url: row.url,
            branch: row.branch,
            hasToken: !!row.token,
            headCommit: row.head_commit,
            fetchedAt: row.fetched_at,
            error: row.error,
            fetchMinutes: row.fetch_minutes ?? DEFAULT_FETCH_MINUTES,
            stacks: links.filter(link => link.repo_id === row.id).map(link => link.stack_name).sort(),
        };
    }

    protected async getRepoRow(id: unknown): Promise<RepoRow> {
        const row = typeof id === "number" ? await R.knex("git_repo").where("id", id).first() : undefined;
        if (!row) {
            throw new ValidationError("Repository not found");
        }
        return row;
    }

    /**
     * Add a repository and fetch it once, so a wrong URL or token shows at once
     * @param input url, branch, token, fetchMinutes
     * @returns The repository
     */
    async addRepo(input: { url?: unknown; branch?: unknown; token?: unknown; fetchMinutes?: unknown }): Promise<GitRepo> {
        const url = checkRepoURL(input.url);
        const branch = typeof input.branch === "string" && input.branch.trim() ? input.branch.trim() : "main";
        if (!/^[\w./-]+$/.test(branch) || branch.includes("..")) {
            throw new ValidationError("Invalid branch name");
        }
        const token = typeof input.token === "string" && input.token.trim() ? input.token.trim() : null;
        const fetchMinutes = input.fetchMinutes === undefined ? DEFAULT_FETCH_MINUTES : checkFetchMinutes(input.fetchMinutes);
        const existing = await R.knex("git_repo").where({ url,
            branch }).first();
        if (existing) {
            throw new ValidationError("This repository and branch are already added");
        }

        // Try before saving
        const probe: RepoRow = { id: 0,
            url,
            branch,
            token,
            head_commit: null,
            fetched_at: null,
            error: null };
        await this.checkRemote(probe);

        const [ id ] = await R.knex("git_repo").insert({ url,
            branch,
            token,
            fetch_minutes: fetchMinutes });
        await this.fetchRepo(id);
        const row = await this.getRepoRow(id);
        return this.repoJSON(row, []);
    }

    /**
     * Change a repository's token or branch
     * @param id Repository
     * @param input branch, and token: a string to set, "" to remove, undefined to keep
     */
    async updateRepo(id: unknown, input: { branch?: unknown; token?: unknown; fetchMinutes?: unknown }) {
        const row = await this.getRepoRow(id);
        const changes: Partial<RepoRow> = {};
        if (input.fetchMinutes !== undefined) {
            const minutes = checkFetchMinutes(input.fetchMinutes);
            if (minutes !== (row.fetch_minutes ?? DEFAULT_FETCH_MINUTES)) {
                changes.fetch_minutes = minutes;
            }
        }
        if (typeof input.token === "string") {
            changes.token = input.token.trim() || null;
        }
        if (typeof input.branch === "string" && input.branch.trim() && input.branch.trim() !== row.branch) {
            const branch = input.branch.trim();
            if (!/^[\w./-]+$/.test(branch) || branch.includes("..")) {
                throw new ValidationError("Invalid branch name");
            }
            changes.branch = branch;
        }
        if (Object.keys(changes).length === 0) {
            return;
        }
        const next = { ...row,
            ...changes };
        // Only the interval changed: nothing to try or fetch
        if (Object.keys(changes).length === 1 && changes.fetch_minutes !== undefined) {
            await R.knex("git_repo").where("id", row.id).update(changes);
            return;
        }
        await this.checkRemote(next);
        await R.knex("git_repo").where("id", row.id).update(changes);
        if (changes.branch) {
            // Another branch: start the clone afresh
            await fsAsync.rm(this.repoDir(row.id), { recursive: true,
                force: true });
        }
        await this.fetchRepo(row.id);
    }

    /**
     * Remove a repository; its stacks stay as they are, unlinked
     * @param id Repository
     */
    async removeRepo(id: unknown) {
        const row = await this.getRepoRow(id);
        await R.knex("stack_git").where("repo_id", row.id).delete();
        await R.knex("git_repo").where("id", row.id).delete();
        await fsAsync.rm(this.repoDir(row.id), { recursive: true,
            force: true });
        await this.refreshSummary();
    }

    /**
     * Ask the remote whether the branch exists, with the token
     * @param row Repository
     */
    protected async checkRemote(row: RepoRow) {
        let refs;
        try {
            refs = await git.listServerRefs({ http,
                url: row.url,
                prefix: "refs/heads/",
                onAuth: this.auth(row),
                onAuthFailure: () => ({ cancel: true }) });
        } catch (e) {
            throw new ValidationError(gitErrorText(e, !!row.token));
        }
        if (!refs.some(ref => ref.ref === `refs/heads/${row.branch}`)) {
            throw new ValidationError(`Branch "${row.branch}" not found in the repository`);
        }
    }

    /** Fetch the repositories whose interval has passed since their last fetch (failed ones too) */
    async fetchDue() {
        const rows: RepoRow[] = await R.knex("git_repo");
        const now = Date.now();
        for (const row of rows) {
            const minutes = row.fetch_minutes ?? DEFAULT_FETCH_MINUTES;
            const last = this.lastFetch.get(row.id) ?? 0;
            // A little slack: a tick that runs a moment early doesn't wait a whole extra minute
            if (now - last >= minutes * 60 * 1000 - 5000) {
                await this.fetchRepo(row.id);
            }
        }
    }

    /** Fetch every repository */
    async fetchAll() {
        const rows: RepoRow[] = await R.knex("git_repo");
        for (const row of rows) {
            await this.fetchRepo(row.id);
        }
    }

    /**
     * Clone or fetch a repository; records the tip of the branch or the error. Never throws.
     * @param id Repository
     */
    async fetchRepo(id: number): Promise<void> {
        const running = this.fetching.get(id);
        if (running) {
            return running;
        }
        const job = this.doFetch(id).finally(() => this.fetching.delete(id));
        this.fetching.set(id, job);
        return job;
    }

    protected async doFetch(id: number) {
        const row: RepoRow | undefined = await R.knex("git_repo").where("id", id).first();
        if (!row) {
            return;
        }
        this.lastFetch.set(id, Date.now());
        const dir = this.repoDir(id);
        const options = {
            fs,
            http,
            dir,
            url: row.url,
            ref: row.branch,
            singleBranch: true,
            onAuth: this.auth(row),
            onAuthFailure: () => ({ cancel: true }),
        };
        try {
            if (!fs.existsSync(path.join(dir, ".git"))) {
                await fsAsync.rm(dir, { recursive: true,
                    force: true });
                await fsAsync.mkdir(dir, { recursive: true });
                await git.clone({ ...options,
                    noCheckout: true });
            } else {
                // The token may have changed
                await git.setConfig({ fs,
                    dir,
                    path: "remote.origin.url",
                    value: row.url });
                await git.fetch({ ...options,
                    prune: true });
            }
            const head = await git.resolveRef({ fs,
                dir,
                ref: `refs/remotes/origin/${row.branch}` });
            await R.knex("git_repo").where("id", id).update({
                head_commit: head,
                fetched_at: new Date().toISOString(),
                error: null,
            });
            if (head !== row.head_commit) {
                log.info("git", `${row.url} (${row.branch}) is at ${head.slice(0, 7)}`);
            }
        } catch (e) {
            const text = gitErrorText(e, !!row.token);
            log.warn("git", `Fetching ${row.url} failed: ${text}`);
            await R.knex("git_repo").where("id", id).update({
                fetched_at: new Date().toISOString(),
                error: text,
            });
        }
        await this.refreshSummary();
        await this.autoDeployRepo(id);
    }

    // ---- Reading the repository

    /**
     * Files of a folder at a commit, recursively; symlinks, submodules and .env are left out
     * @param repoId Repository
     * @param commit Commit
     * @param folder Folder, "" for the top
     * @returns Files, or null when the folder doesn't exist at that commit
     */
    protected async listFiles(repoId: number, commit: string, folder: string): Promise<FileMap | null> {
        const dir = this.repoDir(repoId);
        const files: FileMap = new Map();
        const walk = async (sub: string): Promise<boolean> => {
            let tree;
            try {
                tree = await git.readTree({ fs,
                    dir,
                    oid: commit,
                    filepath: [ folder, sub ].filter(Boolean).join("/") || undefined });
            } catch (e) {
                return false;
            }
            for (const entry of tree.tree) {
                const rel = sub ? `${sub}/${entry.path}` : entry.path;
                if (entry.type === "tree") {
                    await walk(rel);
                } else if (entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755") && !isProtected(rel)) {
                    files.set(rel, { oid: entry.oid,
                        mode: entry.mode });
                }
            }
            return true;
        };
        return await walk("") ? files : null;
    }

    protected async readBlob(repoId: number, oid: string): Promise<Uint8Array> {
        const { blob } = await git.readBlob({ fs,
            dir: this.repoDir(repoId),
            oid });
        return blob;
    }

    /**
     * Tree id of a folder at a commit, to see whether a commit changed it
     * @returns Tree id, or "" when the folder doesn't exist
     */
    protected async folderTree(repoId: number, commit: string, folder: string): Promise<string> {
        try {
            if (!folder) {
                const { commit: c } = await git.readCommit({ fs,
                    dir: this.repoDir(repoId),
                    oid: commit });
                return c.tree;
            }
            const { oid } = await git.readTree({ fs,
                dir: this.repoDir(repoId),
                oid: commit,
                filepath: folder });
            return oid;
        } catch (e) {
            return "";
        }
    }

    /**
     * Folders of the repository at the branch's tip that hold a compose file
     * @param id Repository
     * @returns Folders with a suggested stack name, and whether that stack exists
     */
    async scanRepo(id: unknown) {
        const row = await this.getRepoRow(id);
        if (!row.head_commit) {
            throw new ValidationError(row.error ?? "The repository hasn't been fetched yet");
        }
        const files = await this.listFiles(row.id, row.head_commit, "") ?? new Map();
        const links: LinkRow[] = await R.knex("stack_git");
        const folders = new Set<string>();
        for (const file of files.keys()) {
            const name = file.split("/").pop() as string;
            if (acceptedComposeFileNames.includes(name)) {
                folders.add(file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
            }
        }
        return [ ...folders ].sort().map(folder => {
            const name = stackNameFor(folder, row.url);
            const link = links.find(l => l.repo_id === row.id && l.path === folder);
            return {
                path: folder,
                name,
                exists: projectFolderExists(name),
                linkedAs: link?.stack_name ?? null,
            };
        });
    }

    // ---- Stacks

    /**
     * Whether a stack is loaded from Git
     * @param stackName Stack name
     * @returns Linked or not
     */
    async isLinked(stackName: string): Promise<boolean> {
        return Boolean(await this.getLink(stackName));
    }

    protected async getLink(stackName: string): Promise<LinkRow | undefined> {
        return R.knex("stack_git").where("stack_name", stackName).first();
    }

    protected stackDir(stackName: string): string {
        if (!isStackName(stackName)) {
            throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
        }
        return path.join(this.server.stacksDir, stackName);
    }

    /**
     * Link a stack to a folder; with create, make the stack folder first (import)
     * @param stackName Stack
     * @param repoId Repository
     * @param folder Folder in the repository
     * @param create The stack is new: its folder must not exist yet
     */
    async linkStack(stackName: unknown, repoId: unknown, folder: unknown, create = false) {
        if (typeof stackName !== "string") {
            throw new ValidationError("Stack name must be a string");
        }
        const dir = this.stackDir(stackName);
        const row = await this.getRepoRow(repoId);
        const cleanFolder = checkRepoPath(folder);
        if (!row.head_commit) {
            throw new ValidationError(row.error ?? "The repository hasn't been fetched yet");
        }
        const files = await this.listFiles(row.id, row.head_commit, cleanFolder);
        if (!files || ![ ...files.keys() ].some(file => acceptedComposeFileNames.includes(file))) {
            throw new ValidationError("No compose file in that folder of the repository");
        }
        if (create) {
            if (!isNewStackName(stackName)) {
                throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
            }
            if (projectFolderExists(stackName)) {
                throw new ValidationError("Stack name already exists");
            }
            await fsAsync.mkdir(dir, { recursive: true });
            this.chown(dir);
        } else if (!fs.existsSync(dir)) {
            throw new ValidationError("Stack not found");
        }
        await R.knex("stack_git").where("stack_name", stackName).delete();
        await R.knex("stack_git").insert({
            stack_name: stackName,
            repo_id: row.id,
            path: cleanFolder,
            synced_commit: null,
            synced_at: null,
        });
        if (create) {
            await this.syncStack(stackName);
        } else {
            await this.refreshSummary();
        }
    }

    /**
     * Unlink a stack; its files stay
     * @param stackName Stack
     */
    async unlinkStack(stackName: string) {
        await R.knex("stack_git").where("stack_name", stackName).delete();
        this.summary.delete(stackName);
    }

    /** A stack folder was deleted */
    async forgetStack(stackName: string) {
        await this.unlinkStack(stackName);
    }

    /**
     * Hash of a file in the stack folder as Git would store it
     * @returns Blob id, or null when missing
     */
    protected async localOid(file: string): Promise<string | null> {
        try {
            const stat = await fsAsync.lstat(file);
            if (!stat.isFile()) {
                return null;
            }
            const { oid } = await git.hashBlob({ object: await fsAsync.readFile(file) });
            return oid;
        } catch (e) {
            return null;
        }
    }

    /**
     * Where a linked stack stands against Git
     * @param stackName Stack
     * @returns Status, or null when the stack isn't linked
     */
    async stackStatus(stackName: string): Promise<StackGitStatus | null> {
        const link = await this.getLink(stackName);
        if (!link) {
            return null;
        }
        const row: RepoRow | undefined = await R.knex("git_repo").where("id", link.repo_id).first();
        if (!row) {
            return null;
        }
        const status: StackGitStatus = {
            repoId: row.id,
            url: row.url,
            branch: row.branch,
            path: link.path,
            syncedCommit: link.synced_commit,
            syncedAt: link.synced_at,
            headCommit: row.head_commit,
            fetchedAt: row.fetched_at,
            error: row.error,
            behind: false,
            drift: false,
            newCommits: [],
            changedFiles: [],
            autoDeploy: !!link.auto_deploy,
            backupFirst: !!link.backup_first,
            lastAuto: parseAuto(link.last_auto),
            envExample: false,
            envMissing: [],
        };
        if (!row.head_commit) {
            return status;
        }

        const head = await this.listFiles(row.id, row.head_commit, link.path);
        if (!head) {
            status.error = status.error ?? `Folder "${link.path}" not found in the repository`;
            return status;
        }
        const synced = link.synced_commit ? await this.listFiles(row.id, link.synced_commit, link.path) ?? new Map() : null;
        const dir = this.stackDir(stackName);
        const changed = new Set<string>();

        // Behind: Git's files moved on since the sync
        if (!synced) {
            status.behind = true;
        } else if (!sameFiles(head, synced)) {
            status.behind = true;
        } else if (link.synced_commit !== row.head_commit) {
            // Commits that didn't touch this folder: nothing to do
            await R.knex("stack_git").where("stack_name", stackName).update({ synced_commit: row.head_commit });
            status.syncedCommit = row.head_commit;
        }

        // Drift: synced files changed on the host
        for (const [ file, entry ] of (synced ?? new Map()).entries()) {
            if (await this.localOid(path.join(dir, file)) !== entry.oid) {
                status.drift = true;
            }
        }

        // Files the host and Git disagree on
        for (const file of new Set([ ...head.keys(), ...(synced ?? new Map()).keys() ])) {
            if (isProtected(file)) {
                continue;
            }
            const local = await this.localOid(path.join(dir, file));
            const want = head.get(file)?.oid ?? null;
            if (local !== want && !(want === null && local === null)) {
                // A file Git deleted counts only if it's still here
                if (want === null && !synced?.has(file)) {
                    continue;
                }
                changed.add(file);
            }
        }
        status.changedFiles = [ ...changed ].sort();
        if (!synced && changed.size === 0) {
            // Linked to a folder that holds exactly what the stack has
            status.behind = false;
            await R.knex("stack_git").where("stack_name", stackName).update({ synced_commit: row.head_commit,
                synced_at: new Date().toISOString() });
            status.syncedCommit = row.head_commit;
        }

        if (status.behind) {
            status.newCommits = await this.commitsSince(row.id, row.head_commit, link.synced_commit, link.path);
        }

        // Variables the next deploy needs: .env.example as in Git
        const example = head.get(".env.example");
        if (example) {
            status.envExample = true;
            const wanted = envKeys(new TextDecoder().decode(await this.readBlob(row.id, example.oid)));
            const have = new Set([
                ...envKeys(await fsAsync.readFile(path.join(dir, ".env"), "utf8").catch(() => "")),
                ...envKeys(await fsAsync.readFile(path.join(this.server.stacksDir, "global.env"), "utf8").catch(() => "")),
            ]);
            status.envMissing = wanted.filter(key => !have.has(key));
        }
        return status;
    }

    /**
     * Commits from the tip back to the synced one that changed the folder
     * @returns Newest first
     */
    protected async commitsSince(repoId: number, head: string, synced: string | null, folder: string): Promise<GitCommit[]> {
        let entries;
        try {
            entries = await git.log({ fs,
                dir: this.repoDir(repoId),
                ref: head,
                depth: LOG_DEPTH });
        } catch (e) {
            return [];
        }
        const out: GitCommit[] = [];
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry.oid === synced) {
                break;
            }
            const parent = entry.commit.parent[0];
            const mine = await this.folderTree(repoId, entry.oid, folder);
            const before = parent ? await this.folderTree(repoId, parent, folder) : "";
            if (mine !== before) {
                out.push({
                    oid: entry.oid,
                    message: entry.commit.message.trim(),
                    author: entry.commit.author.name,
                    date: new Date(entry.commit.author.timestamp * 1000).toISOString(),
                });
            }
            if (!synced && out.length >= 20) {
                break;
            }
        }
        return out;
    }

    /**
     * The files the host and Git disagree on, with both contents
     * @param stackName Stack
     * @returns Files
     */
    async stackDiff(stackName: string): Promise<GitFileDiff[]> {
        const status = await this.stackStatus(stackName);
        if (!status || !status.headCommit) {
            throw new ValidationError("Stack is not linked to a repository");
        }
        const head = await this.listFiles(status.repoId, status.headCommit, status.path) ?? new Map();
        const dir = this.stackDir(stackName);
        const out: GitFileDiff[] = [];
        for (const file of status.changedFiles) {
            const entry = head.get(file);
            const gitBytes = entry ? await this.readBlob(status.repoId, entry.oid) : null;
            let localBytes: Buffer | null = null;
            try {
                localBytes = await fsAsync.readFile(path.join(dir, file));
            } catch (e) {
                localBytes = null;
            }
            const binary = [ gitBytes, localBytes ].some(bytes => bytes && (bytes.length > MAX_DIFF_BYTES || isBinary(bytes)));
            out.push({
                path: file,
                local: binary || !localBytes ? null : localBytes.toString("utf8"),
                git: binary || !gitBytes ? null : Buffer.from(gitBytes).toString("utf8"),
                binary,
            });
        }
        return out;
    }

    /**
     * Copy the folder at the branch's tip into the stack folder
     * @param stackName Stack
     * @returns The commit synced to
     */
    async syncStack(stackName: string): Promise<string> {
        const link = await this.getLink(stackName);
        if (!link) {
            throw new ValidationError("Stack is not linked to a repository");
        }
        const row = await this.getRepoRow(link.repo_id);
        if (!row.head_commit) {
            throw new ValidationError(row.error ?? "The repository hasn't been fetched yet");
        }
        const head = await this.listFiles(row.id, row.head_commit, link.path);
        if (!head) {
            throw new ValidationError(`Folder "${link.path}" not found in the repository`);
        }
        const synced = link.synced_commit ? await this.listFiles(row.id, link.synced_commit, link.path) ?? new Map() : new Map();
        const dir = this.stackDir(stackName);
        const root = await fsAsync.realpath(dir);

        // Files Git deleted since the last sync
        for (const file of synced.keys()) {
            if (!head.has(file) && !isProtected(file)) {
                const target = await insideStack(root, file);
                if (target) {
                    await fsAsync.rm(target, { force: true });
                }
            }
        }

        // Git's files
        for (const [ file, entry ] of head.entries()) {
            if (isProtected(file)) {
                continue;
            }
            const target = await insideStack(root, file);
            if (!target) {
                log.warn("git", `Skipped ${file} of ${stackName}: outside the stack folder`);
                continue;
            }
            await this.mkdirs(root, path.dirname(target));
            // Replace a symlink rather than write through it
            const stat = await fsAsync.lstat(target).catch(() => null);
            if (stat && !stat.isFile()) {
                if (stat.isDirectory()) {
                    log.warn("git", `Skipped ${file} of ${stackName}: a folder is in the way`);
                    continue;
                }
                await fsAsync.rm(target, { force: true });
            }
            await fsAsync.writeFile(target, await this.readBlob(row.id, entry.oid));
            await fsAsync.chmod(target, entry.mode === "100755" ? 0o755 : 0o644);
            this.chown(target);
        }

        await R.knex("stack_git").where("stack_name", stackName).update({
            synced_commit: row.head_commit,
            synced_at: new Date().toISOString(),
        });
        log.info("git", `Synced ${stackName} to ${row.head_commit.slice(0, 7)}`);
        await this.refreshSummary();
        return row.head_commit;
    }

    /** Make folders inside the stack folder, owned like the stack */
    protected async mkdirs(root: string, target: string) {
        const rel = path.relative(root, target);
        let current = root;
        for (const part of rel.split(path.sep).filter(Boolean)) {
            current = path.join(current, part);
            if (!fs.existsSync(current)) {
                await fsAsync.mkdir(current);
                this.chown(current);
            }
        }
    }

    protected chown(target: string) {
        if (process.env.PUID && process.env.PGID) {
            try {
                fs.lchownSync(target, Number(process.env.PUID), Number(process.env.PGID));
            } catch (e) {
                // Not fatal
            }
        }
    }

    // ---- Auto-deploy

    /**
     * Turn auto-deploy of a stack on or off
     * @param stackName Stack
     * @param autoDeploy Deploy new commits without a click
     * @param backupFirst Back up the stack's volumes before each auto-deploy
     */
    async setAutoDeploy(stackName: string, autoDeploy: boolean, backupFirst: boolean) {
        const link = await this.getLink(stackName);
        if (!link) {
            throw new ValidationError("Stack is not linked to a repository");
        }
        await R.knex("stack_git").where("stack_name", stackName).update({
            auto_deploy: autoDeploy,
            backup_first: backupFirst,
            // Start afresh: a commit that failed before is tried again
            last_auto: null,
        });
        await this.refreshSummary();
        if (autoDeploy) {
            // Catch up now rather than after the next fetch
            this.autoDeploy(stackName).catch(() => {});
        }
    }

    /**
     * Auto-deploy the stacks of a repository that are behind
     * @param repoId Repository
     */
    protected async autoDeployRepo(repoId: number) {
        const links: LinkRow[] = await R.knex("stack_git").where({ repo_id: repoId,
            auto_deploy: true });
        for (const link of links) {
            await this.autoDeploy(link.stack_name);
        }
    }

    /**
     * Sync a stack that is behind and deploy it if it runs; or note why it waits.
     * Never throws.
     * @param stackName Stack
     */
    async autoDeploy(stackName: string) {
        if (this.deploying.has(stackName)) {
            return;
        }
        this.deploying.add(stackName);
        try {
            const link = await this.getLink(stackName);
            const status = await this.stackStatus(stackName);
            if (!link || !link.auto_deploy || !status || !status.behind || status.error || !status.headCommit) {
                return;
            }
            const commit = status.headCommit;
            const last = status.lastAuto;
            // A commit that failed is not tried again by itself
            if (last?.result === "failed" && last.commit === commit) {
                return;
            }
            if (status.drift) {
                await this.noteAuto(stackName, last, { result: "waiting",
                    commit,
                    reason: "drift" });
                return;
            }
            if (status.envMissing.length > 0) {
                await this.noteAuto(stackName, last, { result: "waiting",
                    commit,
                    reason: "env",
                    missing: status.envMissing });
                return;
            }

            const stack = await Stack.getStack(this.server, stackName);
            const running = await stack.anyRunning();
            await this.syncStack(stackName);
            try {
                if (running) {
                    log.info("git", `Auto-deploying ${stackName} at ${commit.slice(0, 7)}`);
                    // The stack stops for a backup: not an "exited" for the activity log
                    markUserAction(stackName);
                    await stack.deployUnattended(undefined, !!link.backup_first);
                }
                await this.noteAuto(stackName, last, { result: running ? "deployed" : "synced",
                    commit });
            } catch (e) {
                const reason = e instanceof Error ? e.message : String(e);
                log.warn("git", `Auto-deploy of ${stackName} failed: ${reason}`);
                await this.noteAuto(stackName, last, { result: "failed",
                    commit,
                    reason });
            }
        } catch (e) {
            log.warn("git", `Auto-deploy of ${stackName}: ${e instanceof Error ? e.message : e}`);
        } finally {
            this.deploying.delete(stackName);
            this.server.sendStackList();
        }
    }

    /**
     * Keep what an auto-deploy did; log it once (a stack waiting for the same reason isn't logged every 5 minutes)
     */
    protected async noteAuto(stackName: string, last: AutoResult | null, next: Omit<AutoResult, "at">) {
        const same = last && last.result === next.result && last.commit === next.commit && last.reason === next.reason &&
            (last.missing ?? []).join() === (next.missing ?? []).join();
        if (same && next.result === "waiting") {
            return;
        }
        const entry: AutoResult = { at: new Date().toISOString(),
            ...next };
        await R.knex("stack_git").where("stack_name", stackName).update({ last_auto: JSON.stringify(entry) });
        const short = next.commit.slice(0, 7);
        const detail = next.result === "waiting" ? `${short} · ${next.reason === "env" ? (next.missing ?? []).join(", ") : "drift"}` :
            next.result === "failed" ? `${short} · ${next.reason}` : short;
        await recordActivity({ stack: stackName,
            action: `git_auto_${next.result}`,
            detail });
    }

    // ---- Summary for the stack list

    /** Work out behind/drift of every linked stack again */
    async refreshSummary() {
        const links: LinkRow[] = await R.knex("stack_git");
        const next = new Map<string, { behind: boolean; drift: boolean; error: boolean; auto: boolean }>();
        for (const link of links) {
            try {
                const status = await this.stackStatus(link.stack_name);
                if (status) {
                    next.set(link.stack_name, { behind: status.behind,
                        drift: status.drift,
                        error: !!status.error,
                        auto: status.autoDeploy });
                }
            } catch (e) {
                next.set(link.stack_name, { behind: false,
                    drift: false,
                    error: true,
                    auto: !!link.auto_deploy });
            }
        }
        this.summary = next;
    }

    /**
     * After the stack's files changed on the host (saved in the editor)
     * @param stackName Stack
     */
    async stackChanged(stackName: string) {
        if (!this.summary.has(stackName)) {
            return;
        }
        const status = await this.stackStatus(stackName).catch(() => null);
        if (status) {
            this.summary.set(stackName, { behind: status.behind,
                drift: status.drift,
                error: !!status.error,
                auto: status.autoDeploy });
            // E.g. the missing variable is now in .env
            if (status.autoDeploy && status.behind) {
                this.autoDeploy(stackName).catch(() => {});
            }
        }
    }

    /**
     * Git state of a stack for the stack list
     * @param stackName Stack
     * @returns behind/drift/error, or undefined when not linked
     */
    summaryOf(stackName: string) {
        return this.summary.get(stackName);
    }
}

/**
 * The last auto-deploy, as stored
 * @param text JSON or null
 * @returns Result, or null
 */
function parseAuto(text: string | null | undefined): AutoResult | null {
    if (!text) {
        return null;
    }
    try {
        return JSON.parse(text) as AutoResult;
    } catch (e) {
        return null;
    }
}

/**
 * Variable names an env file sets: KEY=..., export KEY=...; comments and blank lines skipped
 * @param text File content
 * @returns Names, in order, once each
 */
export function envKeys(text: string): string[] {
    const keys: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
        if (match && !keys.includes(match[1])) {
            keys.push(match[1]);
        }
    }
    return keys;
}

/** .env stays on the host, whatever the repository holds */
function isProtected(file: string): boolean {
    return file === ".env";
}

function sameFiles(a: FileMap, b: FileMap): boolean {
    if (a.size !== b.size) {
        return false;
    }
    for (const [ file, entry ] of a.entries()) {
        const other = b.get(file);
        if (!other || other.oid !== entry.oid || other.mode !== entry.mode) {
            return false;
        }
    }
    return true;
}

/**
 * The full path of a file in the stack folder, unless it (or a folder on
 * the way) leads outside through a symlink
 * @param root Real path of the stack folder
 * @param file Relative path
 * @returns Full path, or null
 */
async function insideStack(root: string, file: string): Promise<string | null> {
    if (file.split("/").some(part => part === ".." || part === "")) {
        return null;
    }
    const target = path.join(root, file);
    // The deepest folder on the way that exists must resolve inside the stack folder
    let parent = path.dirname(target);
    while (!fs.existsSync(parent)) {
        parent = path.dirname(parent);
    }
    const real = await fsAsync.realpath(parent);
    if (real !== root && !real.startsWith(root + path.sep)) {
        return null;
    }
    return target;
}

function isBinary(bytes: Uint8Array): boolean {
    const n = Math.min(bytes.length, 8000);
    for (let i = 0; i < n; i++) {
        if (bytes[i] === 0) {
            return true;
        }
    }
    return false;
}

/**
 * A readable reason from an isomorphic-git error
 * @param e Error
 * @param hasToken A token was sent
 * @returns Text
 */
function gitErrorText(e: unknown, hasToken: boolean): string {
    if (e && typeof e === "object") {
        const err = e as { code?: string; message?: string; data?: { statusCode?: number } };
        if (!hasToken && err.code === "HttpError" && (err.data?.statusCode === 401 || err.data?.statusCode === 403)) {
            return "Repository not found or private (for a private repository, add a token)";
        }
        if (err.code === "HttpError" && (err.data?.statusCode === 401 || err.data?.statusCode === 403)) {
            return "Access denied: check the token (it needs read access to the repository's contents)";
        }
        if (err.code === "HttpError" && err.data?.statusCode === 404) {
            return "Repository not found (for a private repository, add a token)";
        }
        if (err.code === "UserCanceledError") {
            return "Access denied: check the token (it needs read access to the repository's contents)";
        }
        if (err.message) {
            return err.message.length > 300 ? err.message.slice(0, 300) + "…" : err.message;
        }
    }
    return String(e);
}
