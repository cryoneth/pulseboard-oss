# Pulseboard public-server checklist

Use this checklist with the Discord server administrator before installing Pulseboard.

## Decisions to obtain from the administrator

- Approval to collect aggregate message counts, voice time, presence, named activities, joins, leaves, role history, and member IDs
- Confirmation of the retention period; the default is 365 days
- Confirmation of which private/staff channels Pulseboard may view and which must be excluded
- Explicit approval before enabling topic/sentiment analysis, including the exact channel allowlist
- Explicit approval before sending temporary redacted excerpts to an AI provider
- The Discord role that may use normal Pulseboard statistics
- Whether a separate role may administer Pulseboard
- Whether activity-role automation needs **Manage Roles**
- Whether channel counters need **Manage Channels**
- Who is allowed to know the dashboard token
- Where the always-on bot process and encrypted/off-site backups will be hosted

By default, Pulseboard does not collect message text, attachments, embeds,
direct messages, or voice audio. Content analysis is a separate, opt-in mode
described in [REFERENCE.md](./REFERENCE.md).

## Roles to ask the administrator to create

Recommended:

- `Pulseboard User` — may run private statistics commands
- `Pulseboard Admin` — optional; may change filters, export data, inspect member records, and access the dashboard

The server owner and members with Discord **Administrator** are always accepted by the bot.

Ask the administrator to send you the numeric Discord role IDs:

1. Enable Discord **Developer Mode**.
2. Open **Server Settings → Roles**.
3. Right-click the role.
4. Select **Copy Role ID**.

Put the IDs in `.env`:

```dotenv
BOT_ALLOWED_ROLE_IDS=ROLE_ID_FOR_PULSEBOARD_USER
BOT_ADMIN_ROLE_IDS=ROLE_ID_FOR_PULSEBOARD_ADMIN
BOT_ALLOWED_CHANNEL_IDS=
```

Use commas for multiple roles. Leave `BOT_ALLOWED_CHANNEL_IDS` empty to permit authorized users to run commands in any channel. This setting controls commands only; it does not limit background collection.

Safe default: if both role settings are empty, only Discord Administrators may use restricted commands.

## Bot permissions

Required:

- View Channels
- Send Messages
- Embed Links
- Attach Files

Optional:

- Manage Roles — only for activity roles
- Manage Channels — only for channel-name counters

Do not grant:

- Administrator
- Kick Members
- Ban Members
- Manage Server
- Mention Everyone

Pulseboard does not need Connect, Speak, or Read Message History.

## Access to all channels

The administrator must make the Pulseboard bot role able to **View Channel** in every category/channel that should be counted. Channel permission overrides can deny access even when the server-level bot role has View Channels.

For private categories:

1. Open **Edit Category → Permissions**.
2. Add the Pulseboard bot role.
3. Allow **View Channel**.
4. Allow **Send Messages**, **Embed Links**, and **Attach Files** only where commands may be answered.

If a sensitive channel should not contribute statistics, either deny the bot access or add the channel to Pulseboard's tracking filters.

## Developer Portal settings

Under **Bot**:

- Enable **Server Members Intent**
- Enable **Presence Intent**
- Leave **Message Content Intent** disabled unless the administrator explicitly
  approved `CONTENT_ANALYSIS_ENABLED=true`
- Disable **Public Bot** unless other server owners must be able to install it
- Do not enable **Requires OAuth2 Code Grant**

Under **Installation**:

- Enable **Guild Install**
- Add the `bot` scope
- Add the `applications.commands` scope
- Select only the required permissions listed above

## Command permissions inside Discord

Pulseboard deploys restricted commands as Administrator-only by default.

After installation and command deployment, the administrator must:

1. Open **Server Settings → Integrations**.
2. Select **Pulseboard → Manage**.
3. Allow `Pulseboard User` to use the ordinary statistics commands.
4. Allow `Pulseboard Admin` only if that role was approved for administrative commands.
5. Optionally restrict the app to one or more bot-command channels.
6. Keep `/dashboard`, `/exportstats`, `/memberdata`, `/filter`, `/statrole`, `/counter`, `/statsettings`, and `/diagnose` limited to administrators or `Pulseboard Admin`.

Runtime authorization checks the configured role IDs again, so Discord UI permissions alone cannot bypass Pulseboard's policy.

`/statsinfo` and `/forgetme` are restricted in this public-server configuration. Set `BOT_PUBLIC_PRIVACY_COMMANDS=true` only if the administrator approves privacy self-service for all members. If they remain restricted, publish another clear process through which ordinary members can request deletion.

## Dashboard requirements

Before enabling the dashboard:

- Generate a random token of at least 32 characters
- Keep `DASHBOARD_HOST=127.0.0.1`
- Keep `DASHBOARD_ALLOW_REMOTE=false`
- Keep `DASHBOARD_SQL_ENABLED=false`
- Share the dashboard token only through an approved secret manager

For example, generate a token on the bot host:

```sh
openssl rand -hex 32
```

Never paste the token into Discord or a ticket. `/dashboard` returns only the address, never the token.

Remote dashboard access requires an approved HTTPS reverse proxy/private network, firewall controls, `DASHBOARD_ALLOW_REMOTE=true`, and `DASHBOARD_SECURE_COOKIE=true`.

## Installation sequence

1. Obtain administrator approval and the approved role IDs.
2. Configure `.env`.
3. Invite Pulseboard.
4. Run `npm run deploy`.
5. Configure Discord integration permissions for the approved roles.
6. Run `npm start`.
7. Run `/diagnose` as an administrator.
8. Test an approved-role account.
9. Test an ordinary account; it must be denied statistics access.
10. Verify `/forgetme` and the published privacy notice.
11. Verify a backup exists in `data/backups`.

## Before announcing the bot publicly

- Publish a short tracking and privacy notice
- Confirm the bot cannot see prohibited channels
- Confirm ordinary members cannot run statistics commands
- Confirm statistics responses are ephemeral
- Confirm SQL Lab is disabled
- Confirm the dashboard is not exposed directly to the internet
- Confirm `.env`, database, and backups are readable only by the bot-host account
- If content analysis is enabled, confirm the channel allowlist, queue expiry,
  encryption key, AI provider, and member notice
- Confirm the bot host will remain online and monitored
- Confirm there is a tested restore procedure
- Arrange a dependency audit/update through the company's approved Node/npm process
