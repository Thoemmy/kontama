# Getting started

## Requirements

- Docker 20 or newer, or Podman with `podman-docker` (Debian: `apt install podman-docker`)
- A Linux system that runs Docker, on amd64 or arm64 (64-bit)

## Install

Kontama runs as one container with access to the Docker socket. By default it keeps stacks in `/opt/stacks` and listens on port 5001.

```bash
mkdir -p /opt/stacks /opt/kontama
cd /opt/kontama
curl https://raw.githubusercontent.com/Thoemmy/kontama/master/compose.yaml --output compose.yaml
docker compose up -d
```

Open `http://<your host>:5001`.

The `compose.yaml` looks like this:

```yaml
name: kontama
services:
  kontama:
    image: ghcr.io/thoemmy/kontama:1
    restart: unless-stopped
    ports:
      - 5001:5001
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./data:/app/data
      # The stacks folder: the same path inside and outside the container
      - /opt/stacks:/opt/stacks
    environment:
      - KONTAMA_STACKS_DIR=/opt/stacks
```

> **The stacks folder must have the same path inside and outside the container.** `- /my-stacks:/my-stacks` is right, `- /docker:/my-stacks` is wrong. Compose resolves relative paths in your files against the host, so a different path would write data to the wrong place.

To keep stacks elsewhere, change both the volume and `KONTAMA_STACKS_DIR`. [Configuration](configuration.md) lists all settings.

## First sign-in

On the first visit Kontama asks for a username and password. This account is an admin. More accounts, roles and single sign-on are described in [Users and sign-in](users-and-sso.md).

![Sign-in page](../img/sign-in.png)

## The layout

![The overview page](../img/dashboard.png)

- **Sidebar:** Overview, Stacks and Console; then Images, Volumes, Networks and Backups; then Security and Logs; then Settings. *Collapse sidebar* at the bottom turns it into a narrow rail.
- **Overview:** what needs attention across all hosts, such as unhealthy or stopped containers and containers that keep restarting. It also shows the CPU and memory of all online hosts together, with the busiest one named, each host's own under *Hosts and agents*, and recent activity.
- **Search or jump to… (Ctrl K / ⌘ K):** the command palette. Type part of a stack, image, volume, page or action and press Enter.
- **Bell:** tasks that are running or have just finished, such as deploys, pulls, scans and backups.
- **User menu:** your role, profile, theme and sign-out.

![Command palette](../img/palette.png)

Kontama follows the light or dark setting of your system; *My profile* can fix it to one of them.

![Overview in the dark theme](../img/dashboard-dark.png)

On a phone, the sidebar becomes a bar at the bottom and stack actions stay pinned at the bottom of the stack page.

![Kontama on a phone](../img/phone.png)

## Existing stacks

Kontama manages the stacks in its stacks folder: one subfolder per stack, each with a `compose.yaml` (`compose.yml`, `docker-compose.yaml` and `docker-compose.yml` work too).

1. Stop the stack.
2. Move its folder to `/opt/stacks/<name>/`.
3. In the stack list's menu, choose *Scan stacks folder*.
4. Start it from Kontama.

Stacks that run on the host but whose files are elsewhere still show in the list, greyed out and marked *not managed by Kontama*.

## Next steps

- [Create and deploy a stack](stacks.md)
- [Add more hosts](hosts.md)
- [Turn on vulnerability scans](security.md)
