# Logs

*Logs* in the sidebar has three tabs. Each can be filtered, searched and exported as CSV. Viewers see the activity log; the audit and server logs are for admins.

## Activity

![Activity log](../img/logs-activity.png)

What happened to your stacks on every host: deploys, starts, stops, updates and deletes and who did them, containers that stopped by themselves, Git syncs and auto-deploys, scheduled jobs, and enforcement blocks and overrides. Each host keeps its newest 2000 entries.

The overview page shows the latest entries under *Recent activity*; stacks, images and volumes show their own in their *History* tab.

## Audit

![Audit log](../img/logs-audit.png)

Who changed what in Kontama, and from where. Entries are grouped by category: sign-ins and users, settings, hosts, security (registries, scans, signatures, enforcement and overrides), jobs, Git, access (opened terminals and the console, downloaded backups) and data (created and removed volumes, images, networks, stacks and backups). Each entry has the user's address, and the reason if one was given.

Settings → Sign-in & SSO sets how long audit entries are kept: 30, 90 (the default) or 365 days, or without limit. Older entries are removed once a day. Secrets such as passwords and tokens never go into the audit log.

Behind a reverse proxy, set `KONTAMA_TRUST_PROXY` so the audit log shows the browser's address instead of the proxy's ([Configuration](configuration.md)).

## Server

Kontama's own log on each host, live: errors, warnings and what it is doing. Kontama keeps the newest lines of each host in memory, so the log starts empty after a restart; `docker logs` on the host has everything. Secrets are masked.
