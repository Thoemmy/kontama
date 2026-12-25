# Hosts

One Kontama can manage the stacks of other Docker hosts. Their stacks, images, volumes, networks and backups show in the same lists, marked with the host's name. Settings → Hosts & agents adds them in one of two ways:

![Hosts & agents](../img/settings-hosts.png)

| | Agent | Instance |
|---|---|---|
| What runs on the other host | `ghcr.io/thoemmy/kontama-agent`, without a web UI of its own | A full Kontama |
| Who connects | The agent dials the main Kontama: the other host needs no open port | The main Kontama connects to the instance's address |
| Sign-in | A key the agent got when it joined | A local account on the instance |
| Users and roles | Those of the main Kontama | Those of the main Kontama, and on the instance those of the account used to connect |
| Update | From the main Kontama | On the instance |

Agents are the simpler choice for hosts you only manage from the main Kontama. Connect a full instance when that host should also be usable on its own.

## Switch between hosts

With more than one host, the host switcher sits in the top bar, on phones under the header. It shows which host the page is about and whether it is online. Pick another one there; with seven or more hosts the list has a search.

- **The choice stays** when you go to another page, in this browser tab. A second tab can show a second host.
- **One host at a time:** Images, Volumes, Networks, Security, App templates, Console, the server log, and the settings that belong to a host (Git repositories, scheduled jobs, registries, vulnerability scans, image signatures, enforcement).
- **All hosts, or one of them:** Backups and the activity log start with *All hosts*.
- **No switcher:** the overview and the stack list always show every host, and a stack belongs to its own.
- **Offline hosts** are in the list, but can't be picked. When the host you are on goes offline, the page says so and stays there, so nothing you do next hits another host by mistake.
- The host is part of the address (`?host=…`), so a bookmark or a shared link opens the same host.

## Install an agent

1. Click *Install agent*, give the host a name (such as `NAS` or `Edge Box`) and click *Create join token*.
2. Kontama shows a `compose.yaml` with this Kontama's address and the token. Copy it to the other host and start it with `docker compose up -d`.
3. The agent joins within seconds and shows up in the list, marked *Agent*.

![Install agent](../img/install-agent.png)

```yaml
services:
  kontama-agent:
    image: ghcr.io/thoemmy/kontama-agent:1
    restart: unless-stopped
    environment:
      KONTAMA_CONTROL_URL: https://kontama.example.com
      KONTAMA_JOIN_TOKEN: kj_…
      KONTAMA_STACKS_DIR: /opt/stacks
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./data:/app/data
      # Same path inside and outside, so compose finds relative paths
      - /opt/stacks:/opt/stacks
```

- The token works once and for 24 hours, and is shown only in this dialog. Creating a new token for the same name replaces an unused one.
- After joining, the agent keeps its own key in `./data/agent-credentials.json`. The token can stay in the file or be removed.
- The agent must reach the address you open the main Kontama at (`KONTAMA_CONTROL_URL`). With a reverse proxy in front, the proxy must pass WebSockets.
- If the connection drops, the agent reconnects by itself. While it is away, the list shows *Offline, seen …* with the time it was last connected.

People use an agent's stacks with their own account and role from the main Kontama: a viewer stays a viewer on the agent. Backups, file transfers and SBOM downloads travel over the agent's connection too.

## Keep agents up to date

- **Older version:** an agent older than the main Kontama is marked *Older version* in the list. Hover it to see both versions.
- **Update agent** (the cloud button) makes the agent pull its image again. If there is a newer one, a short-lived helper container restarts it with the new image after a few seconds; its stacks keep running. This works when the agent was started with Docker Compose, as in the file Kontama shows. Otherwise, update it on the host with `docker compose pull && docker compose up -d`. It pulls the tag in the agent's `compose.yaml`, so it never moves an agent to a new major version (`1` to `2`); change the tag on the host for that, see [Updating to 2.0](updating.md#updating-to-20).
- **New key** (the key button): if an agent's `data` folder may have been copied, this gives it a new key and the old one stops working.

Both need the agent to be online and are only for admins. If the agent finds its own container under another name than its host name, set `KONTAMA_AGENT_CONTAINER` to the container's name.

## Connect an instance

*Connect instance* asks for the address of the other Kontama (`http://…:5001`), a username and password of a local account there, and an optional name. Give that account the role it needs on the instance: an editor can deploy, a viewer can only look.

The main Kontama keeps the connection open while it runs and reconnects when the instance comes back.

## Rename and remove

The pen renames a host; the name only changes in this Kontama.

The bin removes a host: its stacks disappear from the lists, and nothing on the host itself is changed. An agent loses its access at once and stops. To add it again, create a new join token and put it in its `compose.yaml`, then restart it.
