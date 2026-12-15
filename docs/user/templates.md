# App templates

*From template* on the stacks page, or *App templates* in the command palette, starts a stack from a template catalog.

![App templates](../img/templates.png)

## Pick a template

- Choose a category, search by name or description, or filter by kind: *Compose stack* or *Single container*.
- Open a template to see its notes, set the host ports for its container ports (empty for a random port) and fill in its variables.
- Kontama then opens the editor with the compose file and `.env`. Check them, then save or deploy.

Some templates can't be used as they are, and Kontama warns about them:

- **Builds its image:** the template builds from files in its repository. Kontama copies only the compose file, so it won't deploy as it is.
- **Uses files from its repository:** config or env files the compose file refers to. Add them to the stack folder yourself.

## Catalogs

Settings → Template catalogs manages the catalogs. A catalog is a `templates.json` in the Portainer template format or an Arcane `registry.json`, at an HTTPS address. It is loaded once to check it before it is added. One catalog at a time is shown on the templates page; *Manage catalogs* on that page leads to the settings.

Catalogs are fetched from the internet, by default from `raw.githubusercontent.com`. See [network access](configuration.md#network-access).
