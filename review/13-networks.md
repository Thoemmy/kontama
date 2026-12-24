# 13 — Networks

**Files reviewed:** `backend/networks.ts`, `backend/agent-socket-handlers/network-socket-handler.ts`,
the network entries in `backend/permissions.ts`.

This is a small, tidy module: names are checked with a strict regex before reaching the docker
CLI, Docker's own networks (`bridge`, `host`, `none`) are protected from removal, and create,
remove and prune are editor-only. The findings are mostly about safety for the user.

---

## 13.1 "Prune networks" removes shared `external` networks while their stacks are down — Medium

**Status: ✅ Fixed.** "Remove unused networks" only removes networks compose made for a stack (project label) with nothing attached that no stack in the stacks folder declares as external; hand-made networks and other tools' networks stay and can be removed one by one. No more docker network prune.

`pruneNetworks()` runs `docker network prune -f`, which removes **every** network with no
*running* container attached. Networks that compose created for a stack do no harm when removed
(compose creates them again on the next `up`). The networks that get hurt are the ones users
create by hand, often with Kontama's own "Create network" dialog, to share between stacks:
the classic `proxy`/`traefik` network declared as `external: true`.

If the reverse-proxy stack is stopped or being updated when someone clicks Prune, the shared
network disappears. Then every stack that declares it as external fails to start with
`network proxy declared as external, but could not be found` until someone recreates it by hand.
The prune also takes networks that belong to other tools on the host (kind, minikube, CI
runners).

**Fix:** prune only networks with a `com.docker.compose.project` label whose stack is not
running, and skip networks that any stack in the stacks folder declares as `external`. Or
list what will be removed and let the user confirm per network.

## 13.2 Removing an "idle" network breaks stopped containers — Low

The page marks networks attached only to stopped containers as `idle`, and `removeNetwork()`
allows removing them. Docker refuses only for networks with *running* endpoints. A stopped
container that still points to the removed network can no longer start
(`network … not found`). Compose stacks recover on the next deploy (the container is
recreated). Containers started outside compose, or with `docker compose start` (which doesn't
recreate), stay broken.

**Fix:** warn when removing an idle network, listing its stopped containers (the data is
already in `users`).

Update: the Networks page only offers "Remove" for unused networks now. The server still accepts idle ones.

## 13.3 One disappearing container breaks the Networks page — Low (bug)

`attachments()` runs `docker ps -a -q` and then `docker inspect <all ids>` with no error
handling. A container removed between the two calls (a redeploy, Kontama's own `--rm` helper
containers for scans, signatures and volume files) makes `docker inspect` exit non-zero, and
`listNetworks()` rejects. The whole page shows an error. This is the same pattern as 6.1, 10.2
and 12 (`mountsOfContainers`).

**Fix:** a shared helper that inspects all containers and accepts partial output (parse
`stdout` even on a non-zero exit), used by images, volumes, networks and stack details.

## 13.4 A subnet can shadow the host's LAN — Low

`createNetwork()` accepts any CIDR (`/^[0-9a-fA-F:.]+\/\d{1,3}$/`, plus Docker's own checks).
Docker refuses overlaps with other Docker networks, but with an explicit `--subnet` it does not
reliably check the host's own routes. A network created as `192.168.1.0/24` on a host whose LAN
is `192.168.1.0/24` sends LAN traffic into the bridge, so the host, and Kontama's UI, becomes
unreachable from the LAN until someone removes the network on the console. Editors can do far
worse anyway (5.2), but this one is easy to do *by accident*.

**Fix:** compare the subnet with the host's interface addresses (`os.networkInterfaces()` when
Kontama runs on the host; with the container on `host` network mode it sees them too) and warn
or refuse on overlap.

## 13.5 Only IPv4 addresses are shown — Low (cosmetic)

`attachments()` takes `settings.IPAddress` only. Containers on IPv6-only or dual-stack networks
show an empty or IPv4-only address (`GlobalIPv6Address` is ignored). And `ipv6` can be read but
not set when creating a network.

**Fix:** also show `GlobalIPv6Address`. Optionally offer `--ipv6` in the create dialog.

## 13.6 External networks named outside `compose.yaml` are not protected — Low

"Remove unused networks" keeps the networks that a stack declares as `external` (13.1). `externalNetworkNames`
(`stack-files.ts:616`) reads only `compose.yaml` and `.env`. A name that comes from `global.env`, or an external
network in an override or included file, is not found. If compose made that network for another stack, it can be
removed while both are down, and the stack that needs it no longer starts.

**Fix:** use the output of `docker compose config`, as the Files tab does since 5.3.
