# Git sync

Kontama can load stacks from a Git repository. Git holds the compose files and anything beside them. The host keeps its own `.env` and data.

## Add a repository

![Git repositories](../img/settings-git.png)

Settings → Git repositories → *Add repository*:

| Field | |
|---|---|
| Repository URL | HTTPS address of the repository |
| Branch | The branch to follow |
| Access token | Only for private repositories. On GitHub, use a fine-grained token with read access to the repository's contents. The token stays on this host |
| Check for new commits | How often Kontama fetches the branch (every 5 minutes by default) |

Repositories belong to a host: each host fetches its own copy.

## Import stacks

After adding a repository, Kontama lists its folders with a compose file. Each folder you pick becomes a stack with the files of that folder. `.env` files from Git are left out, so secrets stay on the host. Put them in the stack's `.env` in the editor.

## Status and sync

Stacks from Git have a Git badge in the stack list and a Git card on their page:

| State | Meaning |
|---|---|
| synced | The files match Git |
| new in Git | Git has commits the host doesn't have yet |
| changed locally | Files of the stack were changed on the host |
| new in Git · changed locally | Both |
| Git error | Fetching failed; the card says why |

Kontama never changes files by itself unless auto-deploy is on. *Show changed files* shows what a sync would change, the file on the host (−) against Git (+). *Sync files* takes Git's version and replaces local changes; *Sync & deploy* also deploys the stack.

## Auto-deploy

With auto-deploy on for a stack, new commits are synced after each check and the stack is redeployed if it is running. It waits while the stack has local changes or while its `.env` misses variables the compose file uses; the Git card says so. *Back up the stack's volumes before each deploy* saves its volumes first.

When [enforcement](security.md#enforcement) blocks an image, auto-deploy stops and reports it in the activity log instead of asking.

## Unlink

*Unlink from Git* on the Git card turns a Git stack into an ordinary stack. The files stay.
