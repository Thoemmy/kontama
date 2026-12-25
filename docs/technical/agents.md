# Agents and hosts

A Kontama can manage stacks on further hosts. There are two kinds:

| | Headless agent | Full instance |
|---|---|---|
| What runs there | The `kontama-agent` image: the same server in agent mode, with no pages and no open port | A complete Kontama with its own web interface |
| Who connects | The agent dials the main Kontama | The main Kontama dials the instance |
| How it proves itself | A one-time join token, then an id and a secret | An account on the instance, stored on the main Kontama |
| Network | Only the agent needs to reach the main Kontama | The main Kontama needs to reach the instance's port |
| Stored as | A row in `agent` with `kind = 'agent'` and `url = 'agent://<endpoint>'` | A row in `agent` with `kind = 'instance'` and the instance's URL |

The `agent` table and the word "agent" in the code date from before headless agents: they mean any further host. The user guide's [Hosts](../user/hosts.md) page explains how to add each kind.

## Endpoints

Every host has an **endpoint**, the name the browser uses in `emitAgent(endpoint, ...)`:

- `""` is the host the browser is signed in to;
- a full instance's endpoint is the `host:port` of its URL;
- a headless agent's endpoint is made from the name typed in "Install agent": lower case letters, digits and dashes, at most 32 characters (`endpointFromName()` in `backend/agent-links.ts`).

## How a browser reaches another host

Each signed-in browser socket has an `AgentManager` (`backend/agent-manager.ts`). When the browser signs in, the manager opens one connection per stored host **for that browser session**:

- for a full instance, a socket.io client to the instance's URL, which signs in with the stored account;
- for a headless agent, a `LinkClient` (`backend/agent-links.ts`), which opens a session over the agent's own connection.

`LinkClient` has the same small surface as a socket.io client (`connected`, `on`, `emit`, `disconnect`), so the rest of the manager treats both kinds alike. When the browser sends `agent(endpoint, event, ...args)` for another host, the agent proxy calls `emitToEndpoint()`, which sends the same `agent` event to that host. The host runs its own handler, because the endpoint now matches its own, and its answers travel back the same way.

Permissions are checked on the main Kontama, for the real user, before anything is passed on (see [Security model](security-model.md#roles)). A full instance then sees the stored account, not the user. A headless agent receives the user's name and role with each session and checks them again.

## Headless agents

### Processes

`backend/agent.ts` switches the process to agent mode (`backend/agent-mode.ts`) and starts the normal `KontamaServer`. In agent mode the server:

- listens only on `127.0.0.1`, on a free port;
- serves no pages and has no setup or accounts of its own;
- accepts socket connections and HTTP requests only with the **bridge secret**, a random value made at every start and never stored;
- runs the same background work as a full instance: status watching, update checks, scans, signatures, jobs, Git fetches.

`backend/agent-home.ts` then connects to the main Kontama.

### Joining

```
Admin              Main Kontama                          Agent
  │ Install agent       │                                  │
  ├────────────────────▶│ join token kj_…, valid 24 h      │
  │                     │ (only its SHA-256 is stored)     │
  │   compose file with KONTAMA_CONTROL_URL and KONTAMA_JOIN_TOKEN
  │                     │                                  │
  │                     │◀── /agent-link, auth { token } ──┤
  │                     │ check: known, unused, not expired│
  │                     │ new agent row, secret ks_…       │
  │                     │ (only its SHA-256 is stored)     │
  │                     ├── "joined" { id, endpoint, secret } ─▶│ saved to data/agent-credentials.json (mode 600)
  │                     │                                  │
  │                     │◀── later: auth { id, secret } ───┤
```

1. "Install agent" (`createJoinToken()`) makes a token for a name. An unused token for the same name is replaced.
2. The agent dials `KONTAMA_CONTROL_URL/agent-link` over WebSocket with `{ token, version, hostname }`.
3. The main Kontama checks the token, marks it used, creates the host with a new secret, and sends `joined` with the id, endpoint and secret.
4. The agent writes them to `agent-credentials.json` in its data folder. From then on it dials with `{ id, secret, version, hostname }`, and the join token is no longer needed.

The agent joins again with the join token when the saved file names a different `KONTAMA_CONTROL_URL`. If its saved key is refused and the compose file still has a join token, it tries that token once: that is how a host that was removed and added again with a new token reconnects without deleting its data folder.

### The link

One WebSocket per agent, the **link**, carries everything. The main Kontama keeps the open links by endpoint in `agentLinks`. If a second agent connects with the same key (a copied data folder), the newer one wins and the older one is told `replaced` and stops.

A message to the main Kontama can have up to 16 MB (`MAX_MESSAGE_BYTES` in `backend/kontama-server.ts`). A longer one ends the link, so lists that can grow need a limit, and files go in chunks (see below).

Messages from the main Kontama to the agent:

| Event | Arguments | What the agent does |
|---|---|---|
| `open` | session id, `{ username, role }`, ack | Opens a local socket to its own server with the bridge secret and signs in as that user with that role (`agentBridgeLogin`), then acks |
| `call` | session id, event, args… | Emits the event on that session's local socket |
| `close` | session id | Closes the local socket |
| `httpRequest`, `httpChunk`, `httpEnd`, `httpAbort` | request id, … | A file download or upload (below) |
| `selfUpdate` | ack | Pulls its image and restarts with it (below) |
| `rekey` | new secret, ack | Saves the new secret, then acks |
| `removed` | | The host was removed: stop trying |
| `replaced` | | Another process with the same key connected: stop |

Messages from the agent to the main Kontama:

| Event | Arguments | Meaning |
|---|---|---|
| `event` | session id, event, args… | Something the local server sent to that session: an answer, a stack list, terminal output |
| `httpResponse`, `httpData`, `httpDone`, `httpFailed` | request id, … | The answer to a file transfer |

The user an agent creates for a session has `auth_source = 'control'` and a random password nobody knows. Its role is set again each time a session opens, so a role changed on the main Kontama applies from the next session.

### Files over the link

Downloads and uploads (volume backups, files in volumes, SBOMs) are HTTP on the main Kontama, with a single-use ticket. For a headless agent, `relayOverLink()` turns the request into `httpRequest` on the link. The agent makes the same request to its own transfer routes on `127.0.0.1`, and the bytes travel in chunks of 512 KB (`backend/agent-stream.ts`). Each chunk is confirmed, and at most four are on the way at once, so a slow browser or disk slows the sender down instead of filling memory.

### Self-update

`backend/agent-update.ts`, started by the Update button on the Hosts page:

1. The agent finds its own container (`KONTAMA_AGENT_CONTAINER`, or else the hostname, which Docker sets to the container id) and reads the compose labels: project, service, working folder, compose files.
2. It runs `docker pull` on its image and compares image ids. If nothing changed, it answers "up to date".
3. Otherwise it starts a helper container from the new image, with the Docker socket and the compose folder mounted. The helper waits three seconds, so the agent's answer gets through, and then runs `docker compose -p <project> -f <files> up -d --no-deps --force-recreate <service>`.

An agent that wasn't started by compose answers with an error, and the user updates it by hand.

### New key

The New key button (`rotateAgentKey()`) sends a new secret with `rekey`. The main Kontama stores the new hash only after the agent has saved the secret and answered. If the agent can't save it, the old key stays valid.

### Removing

Removing a host deletes its row and sends `removed` on the link. The agent's secret no longer matches anything, so it can't reconnect.

### Versions

The agent reports its version each time it connects. The main Kontama stores it, shows it on the Hosts page, and marks agents older than itself. When it notices a new version, it sends every browser a new host list.

## Full instances

A full instance is a normal Kontama. The main Kontama stores its URL, a user name and a password, and signs in to it like a browser would (`login` event). The instance doesn't know which user is behind the connection, so it's best to give the main Kontama an account of its own there. The instance must be reachable from the main Kontama.

Old Dockge instances from version 1.4.0 on can still be added as hosts.
