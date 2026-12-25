# Configuration

Most settings live in the web interface under Settings. A few are environment variables of the container, set in Kontama's `compose.yaml`.

## Environment variables

| Variable | Default | |
|---|---|---|
| `KONTAMA_STACKS_DIR` | `/opt/stacks` | Where your stacks live. Must be the same path inside and outside the container |
| `KONTAMA_PORT` | `5001` | Port to listen on |
| `KONTAMA_HOSTNAME` | all addresses | Address to listen on |
| `KONTAMA_DATA_DIR` | `./data/` | Database, backups, registry logins and settings |
| `KONTAMA_ENABLE_CONSOLE` | `false` | Allow the console, a shell in the Kontama container. Anyone with it can run any Docker command on the host |
| `KONTAMA_SSL_KEY`, `KONTAMA_SSL_CERT`, `KONTAMA_SSL_KEY_PASSPHRASE` | | Serve HTTPS directly, without a reverse proxy |
| `KONTAMA_TRUST_PROXY` | `0` | Number of reverse proxies in front of Kontama (`1` for one). Only then is the browser's address read from `X-Forwarded-For`, for the audit log and the sign-in limits |
| `KONTAMA_WS_ORIGIN_CHECK` | on | Set to `bypass` only if your reverse proxy changes the `Host` header and the interface can't connect |
| `KONTAMA_FRAME_ANCESTORS` | none | Pages that may show Kontama in a frame, see [below](#showing-kontama-in-a-dashboard) |
| `NODE_EXTRA_CA_CERTS` | | PEM file with extra root certificates to trust, also given to Trivy and cosign, see [below](#behind-a-proxy-that-inspects-https) |
| `PUID`, `PGID` | | Owner of the stack files and folders Kontama writes. Both must be set |
| `TZ` | guessed | Time zone, for example for the times of scheduled jobs (`Europe/Berlin`) |

For agents only:

| Variable | |
|---|---|
| `KONTAMA_CONTROL_URL` | Address of the main Kontama the agent connects to |
| `KONTAMA_JOIN_TOKEN` | One-time token from *Install agent*; not needed once the agent has joined |
| `KONTAMA_AGENT_CONTAINER` | Optional. Name of the container Kontama or the agent runs in, if its host name is not the container's id. *Update agent* needs it, and Kontama uses it to protect that container from being stopped or removed |

## Behind a reverse proxy

Kontama works behind nginx, Traefik, Caddy and others. The proxy must pass WebSockets (`Upgrade` and `Connection` headers), since the interface talks to the server over one. Set `KONTAMA_TRUST_PROXY=1` so the audit log and the sign-in limits see the browser's address.

## Showing Kontama in a dashboard

Kontama sends a Content-Security-Policy that forbids showing it in a frame of another page, so no other site can lay Kontama under its own buttons (clickjacking). To embed it in a dashboard such as Homarr, Organizr or Home Assistant, list the dashboard's address, separated by spaces:

```yaml
    environment:
      - KONTAMA_FRAME_ANCESTORS=https://dash.example.com
```

Origins (`https://dash.example.com`, `http://192.168.1.10:7575`), host patterns (`*.example.com`) and `'self'` are accepted. An invalid value is logged, and framing stays forbidden. If your reverse proxy adds a Content-Security-Policy of its own, the browser applies both, so the stricter one wins.

## Behind a proxy that inspects HTTPS

Company networks often re-sign HTTPS traffic with their own root certificate. Kontama then can't check signatures or load threat data (`SELF_SIGNED_CERT_IN_CHAIN`), and Trivy can't download its database (`x509: certificate signed by unknown authority`). Give Kontama the company's root certificate:

```yaml
services:
  kontama:
    environment:
      - NODE_EXTRA_CA_CERTS=/certs/company-root.pem
    volumes:
      - ./certs/company-root.pem:/certs/company-root.pem:ro
```

Kontama trusts it for its own requests and copies it, together with the usual certificates, into the Trivy and cosign containers it starts. Settings → Vulnerability scans shows whether it was loaded. If Trivy can't reach `mirror.gcr.io` at all, set a mirror or a proxy cache in your registry for its databases there.

## Network access

Besides your registries, Kontama reaches these addresses. A firewall or a proxy that inspects HTTPS must let them through:

| For | Address |
|---|---|
| Kontama's own update check (can be turned off in Settings → General) | `api.github.com` |
| Trivy and its databases | `mirror.gcr.io` (or your mirror, see Settings → Vulnerability scans) |
| Signature checks with cosign | `tuf-repo-cdn.sigstore.dev`, and `rekor.sigstore.dev` for keyless signatures |
| Threat data for the security page | `www.cisa.gov` (KEV), `api.first.org` (EPSS) |
| App templates | `raw.githubusercontent.com`, or the catalog address you choose |
| Single sign-on | your identity provider |
| Agents on other hosts | the address of the main Kontama, from each agent |

Scans, signature checks and threat data are off until you turn them on.

## Private registries

Settings → Registries logs a host in to private registries; see [Images](images.md#registries). The logins are kept in `./data/docker`. To use the host's own logins instead, share its Docker config with Kontama:

```yaml
    volumes:
      - /root/.docker/:/root/.docker
```

## Settings in the interface

| Page | |
|---|---|
| My profile | Your password and theme |
| Hosts & agents | Further hosts, see [Hosts](hosts.md) |
| Registries | Registry logins |
| Git repositories | See [Git sync](git-sync.md) |
| Template catalogs | See [App templates](templates.md) |
| Global .env | Variables for all stacks of a host |
| Vulnerability scans, Image signatures, Enforcement | See [Security](security.md) |
| Scheduled jobs | See [Scheduled jobs](jobs.md) |
| Image updates | The automatic update check, see [Images](images.md#updates) |
| General | The address used for links to published ports, an environment label shown next to the logo (such as "Production"), and Kontama's own update check |
| Users | See [Users and sign-in](users-and-sso.md) |
| Sign-in & SSO | Single sign-on, session length, audit log retention |
| About | Version and links |
