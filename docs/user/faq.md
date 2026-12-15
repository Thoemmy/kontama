# FAQ

## Can I manage existing stacks?

Yes. Move each stack's folder into the stacks folder (`/opt/stacks/<name>/compose.yaml`), then choose *Scan stacks folder* in the stack list's menu. See [Getting started](getting-started.md#existing-stacks).

## Can I still use `docker compose` on my stacks?

Yes. The stacks are ordinary folders. Kontama picks up changes made outside it.

## I forgot my password

```bash
docker compose exec kontama npm run reset-password
```

See [Users and sign-in](users-and-sso.md#forgot-the-password).

## The interface says the connection was lost

The browser talks to Kontama over a WebSocket. Behind a reverse proxy, make sure it passes WebSockets. If the proxy changes the `Host` header, set `KONTAMA_WS_ORIGIN_CHECK=bypass`. See [Configuration](configuration.md#behind-a-reverse-proxy).

## A stack wrote its data to the wrong place

The stacks folder must have the same path inside and outside the Kontama container (`/opt/stacks:/opt/stacks`), because compose resolves relative paths against the host. Fix the volume and `KONTAMA_STACKS_DIR` and redeploy.

## Scans or signature checks fail with certificate errors

You are probably behind a proxy that inspects HTTPS. Give Kontama the company's root certificate with `NODE_EXTRA_CA_CERTS`. See [Configuration](configuration.md#behind-a-proxy-that-inspects-https).

## An agent doesn't show up

- Check the agent's log: `docker compose logs kontama-agent` on its host.
- *Cannot reach …*: the agent can't reach `KONTAMA_CONTROL_URL`. Check the address, DNS, the firewall, and that a reverse proxy passes WebSockets.
- *The join token is unknown, used or expired*: create a new token under Settings → Hosts & agents → Install agent.
- *Removed on the main Kontama*: add it again with a new join token, then restart it.

## Can I install both Kontama and Portainer?

Yes.
