# 8. Git sync

Files reviewed: `backend/git-sync.ts`, `backend/agent-socket-handlers/git-socket-handler.ts`,
migrations `2026-12-06-*`, `2026-12-07-*`.

## Summary

The Git sync code is careful about paths: `..` parts, symlinked folders
and symlinked targets are refused, only regular files are written, and
`.env` is never touched. The main risks are elsewhere: manual "sync and
deploy" skips enforcement, a hung Git server stalls all syncing, linking a
stack with local changes and turning on auto-deploy overwrites them, and
the Git repository (and its token) effectively has root on the host.

## Findings

### 8.1 "Sync and deploy" bypasses enforcement — High

**Status: ✅ Fixed.** `gitSyncStack` with deploy now calls `enforceStack(…, "git_deploy", { socket, force })` before `deploy()`, like every other deploy path, and takes the same `{ force }` option. A blocked image is logged as `enforce_blocked` and nothing starts; the stack page shows the enforcement dialog for "Sync & deploy" as for a deploy. Tested in the e2e suite `review` (Git stack with an image on the KEV list: blocked, logged, override logged, sync without deploy unchanged).

`gitSyncStack` with `deploy = true` (`git-socket-handler.ts:201`) calls
`s.deploy(socket)` directly. Every other deploy path calls `enforceStack`
first: `deployStack`, `startStack`, `restartStack` and the Git
auto-deploy (`Stack.deployUnattended`). So an editor can deploy images
that fail trust rules or have known-exploited critical CVEs — something
the README says only an admin can do ("An admin can deploy anyway, and it
is logged") — and nothing is logged as a forced deploy.

**Fix:** call `enforceStack(server, s, "git_deploy" | "deploy", { socket,
force })` before `s.deploy`, and pass `force` through like the other
handlers.

### 8.2 A Git server that never answers stops all Git syncing — Medium

isomorphic-git's HTTP client has no timeout. `fetchDue` (`git-sync.ts:399`)
fetches repositories one after another with `await`, and the scheduler
only plans the next tick after `fetchDue` returns (`git-sync.ts:227`). A
server that accepts the connection and stalls (or a very slow, huge
repository) blocks fetching — and auto-deploy — of *every* repository
until Kontama restarts. `fetching` also keeps the hung promise, so manual
"Refresh" calls wait on it too.

**Fix:** wrap fetch/clone in a timeout (`AbortController` via a custom
`http` with `signal`, or `Promise.race`), and fetch repositories
independently (`Promise.allSettled`).

### 8.3 Linking an existing stack + auto-deploy overwrites local changes without warning — Medium

The "wait while there are local changes" logic only looks at drift of
files from the *last synced commit* (`stackStatus`, `git-sync.ts:743`).
A freshly linked stack has no synced commit, so `drift` is always false.
If its `compose.yaml` (or other files) differ from Git, `behind` is true,
and turning auto-deploy on immediately syncs and deploys
(`setAutoDeploy` → `autoDeploy`), overwriting the host's version. The
module comment promises "It waits instead while the stack has local
changes".

**Fix:** for a link without `synced_commit`, treat `changedFiles` as drift
(wait for a manual sync).

### 8.4 The repository and its token are root on the host — Medium (design risk)

With auto-deploy, whoever can push to the linked branch (or obtains the
stored token, or compromises the Git host) decides what runs on the host,
including privileged containers and host mounts (see 5.2). There is no
check of commit signatures, of who pushed, or of a protected ref.
Enforcement only checks images.

**Fix:** document the trust implication next to the auto-deploy switch;
optionally require signed commits (GPG/SSH signature check against
allowed keys) before auto-deploying.

### 8.5 Tokens stored in plain text and allowed over plain HTTP — Low/Medium

`git_repo.token` is stored as-is in SQLite, and `checkRepoURL`
(`git-sync.ts:157`) accepts `http://` URLs, so the token is sent in
clear text on every fetch (every 1–60 minutes). Refuse `http://` when a
token is set (or warn), and consider encrypting tokens at rest.

Update: the storage is documented in the security model; tokens are still in plain text, and `http://` is still accepted.

### 8.6 Sync is not atomic and enforcement runs after files are written — Low

`autoDeploy` calls `syncStack` and then `deployUnattended`, which runs
`enforceStack` (`git-sync.ts:1028-1034`). If enforcement blocks or the
deploy fails, the new compose file is already on disk and the stack is no
longer "behind". The next start, restart or scheduled update uses the
blocked version (start/restart do run enforcement again, but a job's
update with "force" doesn't). Also, a sync that fails half-way leaves a
mix of old and new files. Check enforcement against the Git version
*before* writing, or write into a temporary folder and swap.

### 8.7 `stackStatus` writes to the database on reads — Low

`stackStatus` (`git-sync.ts:689`) updates `synced_commit` as a side effect
(lines 738 and 768). It is called by `gitStackStatus` and `gitStackDiff`,
which viewers may call, and by `refreshSummary` after every fetch. A read
by a viewer changing the sync state is surprising and makes the logic hard
to reason about (e.g. "linked to a folder that holds exactly what the
stack has" is marked synced the first time *anyone* looks).

### 8.8 `refreshSummary` re-hashes every linked stack after every fetch — Low (performance)

Each fetch (as often as every minute per repository) calls
`refreshSummary`, which runs `stackStatus` for *every* linked stack of
*every* repository: walk the Git trees, read and hash every synced file on
disk, and for stacks that are behind walk up to 200 commits with two tree
reads each. With many stacks this is significant CPU and disk I/O on the
event loop. Refresh only the stacks of the fetched repository, and only
when its head changed.

### 8.9 Full history is cloned and kept — Low

`git.clone` uses `singleBranch` but no `depth`, and isomorphic-git keeps
pack files in memory while indexing. A large repository can use a lot of
disk under `data/git` and memory in the Kontama process. Consider
`depth: LOG_DEPTH` (the code only looks at 200 commits anyway).

### 8.10 Only the top-level `.env` is protected — Low

`isProtected` (`git-sync.ts:1162`) only matches `.env` at the top of the
folder. Other host-only files are overwritten if the repository contains
them, e.g. an `env_file: ./secrets.env` or a `config/.env`. Consider a
`.kontamaignore` or honouring `.gitignore`-style patterns for files that
must stay local.
