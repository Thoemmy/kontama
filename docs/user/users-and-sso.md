# Users and sign-in

## Roles

The account made at the first visit is an admin. Under Settings → Users an admin adds more accounts and gives each a role:

![Users](../img/settings-users.png)

| Role | Can |
|---|---|
| Viewer | See everything; change nothing, no terminal or console |
| Editor | Also start, stop, edit, deploy and update stacks, start, stop and remove containers without a stack, open a terminal in a container, and manage images, networks, volumes and backups |
| Admin | Everything, including users, hosts, settings, trust rules, jobs, the console and going ahead when [enforcement](security.md#enforcement) blocks |

Buttons you can't use are greyed out; hover them to see why. The user menu at the top right shows your role.

An admin can also turn an account off, set a new password and see when each account last signed in. *My profile* is where everyone changes their own password and theme.

Remote [instances](hosts.md#connect-an-instance) connect with a local account; give that account the role it needs there. [Agents](hosts.md) use the accounts and roles of the main Kontama.

## Single sign-on

![Sign-in & SSO](../img/settings-security.png)

Settings → Sign-in & SSO → Single sign-on (OIDC) connects Kontama to an OpenID Connect provider such as Keycloak, Authentik, Entra ID or Google.

1. At the provider, create a client for the authorization code flow: confidential, or public with PKCE only.
2. Register the redirect URI the card shows: the address you open Kontama at, followed by `/api/oidc/callback`.
3. Enter the issuer, client ID and secret in the card and test the connection.

For Entra ID the issuer is `https://login.microsoftonline.com/<tenant ID>/v2.0`; the address of the "OpenID Connect metadata document" works as well.

A person who signs in for the first time gets an account with the role you choose in the card; an admin can change it under Settings → Users. Accounts are linked by the provider's subject, not by name; if the name is taken by a local account, `-sso` is added. Passwords and a second factor are managed at the provider.

Local accounts keep signing in with their password: the first admin, and the accounts remote instances use to connect. Kontama always keeps one active admin with a password, so you can still sign in when the provider fails: the last one can't be removed, turned off or given another role.

**Allowed domains:** with a public provider such as Google, anyone with an account there could sign in. List your domains (e.g. `example.com`): a first sign-in then gets an account only if the e-mail address is at one of them and the provider marks it as verified (`email_verified`). Accounts that already exist are not affected.

**Accept unverified addresses:** some providers, Entra ID among them, never say whether an address is verified. Turn this on for them: the e-mail address then counts anyway, or the username when there is none. Leave it off where people can choose their address or username themselves. An address the provider marks as not verified never counts.

## Sessions

A sign-in lasts 24 hours, or 30 days with *Remember me*. An open tab renews it while it is used; after that time without use, Kontama asks again. Settings → Sign-in & SSO → Sessions changes both durations. Logging out ends the session on the server too.

Kontama keeps the sign-in in a cookie that scripts can't read. Repeated wrong passwords from one address are slowed down.

## Forgot the password

Run the reset tool inside the container. It lists the local admins and asks which account to reset:

```bash
docker compose exec kontama npm run reset-password
```

Add `-- --username <name>` to name the account directly. The tool turns a turned-off account on again. Accounts from single sign-on have no password in Kontama.
