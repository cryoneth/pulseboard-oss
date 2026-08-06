# Pulseboard security and privacy operations

This document defines the security and privacy controls for installing and
operating a Pulseboard Discord bot. Read it together with
[PUBLIC-SERVER-CHECKLIST.md](./PUBLIC-SERVER-CHECKLIST.md) before inviting the
bot to a real server.

## Default security posture

Pulseboard ships closed. A fresh `.env` copied from `.env.example` produces this
posture, and every relaxation below is a deliberate, explicit change.

| Control | Default as shipped |
| --- | --- |
| Dashboard binding | `127.0.0.1` only |
| Remote dashboard access | Disabled |
| SQL Lab | Disabled |
| Dashboard token | Dashboard stays off until `DASHBOARD_TOKEN` is 32+ non-placeholder characters |
| `.env` permissions | Owner read/write only (`umask 077`) |
| Local topic and sentiment analysis | Disabled |
| Local emerging-topic discovery | Disabled |
| OpenAI content enrichment | Disabled |
| Dify agent | Disabled |
| Metric retention | 365 days |
| Departed-member retention | 365 days |
| Audit-log retention | 365 days |
| Approved ordinary-user roles | None configured |
| Approved Pulseboard admin roles | None configured |
| Command-channel restriction | None configured |

Until approved role IDs are configured, restricted Pulseboard commands are
available only to Discord Administrators.

Record your own deployment's posture separately; do not commit it here.

## What Pulseboard collects

Pulseboard collects:

- Discord server, member, channel, and role IDs
- Aggregate message counts
- The channels in which members participate
- Voice-channel participation time and metadata
- Presence and named activity metadata exposed by Discord
- Joins, departures, member counts, and role changes
- Local topic, sentiment, issue, resolution, profanity, FUD-like, spam, and
  scam aggregates
- Administrative actions performed through Pulseboard

Pulseboard does not collect or store:

- Direct messages
- Message attachments or embeds
- Voice audio
- Keystrokes or screen contents
- Bot or webhook messages
- Raw message bodies as ordinary analytics records

Topic and sentiment analysis currently reads new messages in approved visible
channels and processes them locally. The heuristic analysis stores only
aggregates, not the message body. Conversation-health analysis additionally
stores retention-bound hashes for contributors, question message IDs,
normalized message fingerprints, and link domains. It stores identifier-free
response durations and aggregate reaction, repetition, spam, and scam counts.
Member profiles store retention-bound daily classification counts linked to
the Discord user ID, but never the underlying text. Profile interpretations
are hidden below 10 analyzed messages and are presented as review signals, not
moderation findings. `/forgetme` removes these member aggregates and
author-linked hash rows while preserving anonymous totals.
Daily trend cards contain only aggregate rates, counts, baselines, and
confidence evidence; they contain no member or channel identifiers.
When local emerging-topic discovery is enabled, encrypted redacted excerpts are
decrypted only in memory. Stored clusters contain supported keywords, labels,
counts, and confidence only. Excerpts are deleted after successful processing
or queue expiry, and low-contributor clusters are suppressed.

When member-review evidence is explicitly enabled, selected positive,
negative, or review-flagged excerpts are redacted and encrypted for a maximum
of 72 hours, with a 24-hour default. They are decrypted only after an
authenticated administrator opens a member's review section. Every access is
rate-limited and audited. These rows are deleted by expiry, `/forgetme`, and
backup sanitization.

OpenAI enrichment and Dify are currently disabled, so Pulseboard does not send
message excerpts or dashboard data to either service.

Public Discord data should still be treated as member-linked operational data.
The server administrator should approve the collection purpose, visible
channels, retention period, and authorized viewers before installation.

## Discord installation

Installation link:

<https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID>

Required installation scopes:

- `bot`
- `applications.commands`

Required bot permissions:

- View Channels
- Send Messages
- Embed Links
- Attach Files

Do not grant:

- Administrator
- Manage Server
- Manage Roles
- Manage Channels
- Kick Members
- Ban Members
- Mention Everyone

Manage Roles is needed only if activity-role automation is explicitly approved
and enabled later. Manage Channels is needed only if channel-name counters are
explicitly approved and enabled later.

## Roles and command access

Ask the Discord administrator to create a permissionless role named
`Pulseboard Manager`.

The role should:

- Be assigned only to named trusted operators
- Have no Discord administrative permissions of its own
- Be allowed to use Pulseboard management commands under
  **Server Settings > Integrations > Pulseboard**
- Not receive any special hierarchy position

The Pulseboard bot role should remain as low as practical in the server role
hierarchy. Raising it does not improve security. It should be placed above
another role only if Manage Roles automation is approved later and Pulseboard
must assign that specific role.

After the administrator creates the role:

1. Copy its numeric Discord role ID.
2. Set `BOT_ADMIN_ROLE_IDS` to that ID.
3. Restart Pulseboard.
4. Confirm that a manager can use administrative commands.
5. Confirm that an ordinary member is denied.

An optional permissionless `Pulseboard User` role can be created for people who
may view ordinary statistics but must not administer Pulseboard. Put its ID in
`BOT_ALLOWED_ROLE_IDS`.

Keep these commands limited to Discord Administrators and `Pulseboard Manager`:

- `/dashboard`
- `/exportstats`
- `/memberdata`
- `/filter`
- `/statrole`
- `/counter`
- `/statsettings`
- `/diagnose`

## Channel access

The bot should be able to view only the public channels approved for analytics.

- Deny View Channel for private, staff, legal, security, incident, and other
  sensitive categories.
- Use Discord category and channel permission overrides as the primary control.
- Use Pulseboard filters as an additional safeguard, not as a replacement for
  Discord permissions.
- Restrict Send Messages, Embed Links, and Attach Files to a designated bot
  command or reporting channel when practical.
- Set `BOT_ALLOWED_CHANNEL_IDS` if commands should run only in approved
  channels.

`BOT_ALLOWED_CHANNEL_IDS` restricts commands only. It does not restrict
background collection. Background collection is controlled by View Channel
permissions and Pulseboard tracking filters.

## Gateway intents

The bot developer controls gateway intents in the Discord Developer Portal.
The server administrator does not approve them in the installation dialog.

This configuration requires:

- Server Members Intent
- Presence Intent
- Message Content Intent, because local topic and sentiment analysis is enabled

If the administrator does not approve message-content processing, set
`CONTENT_ANALYSIS_ENABLED=false`, disable Message Content Intent, and restart
the bot.

Keep Public Bot disabled unless installations by unrelated server owners are
intended. Keep Requires OAuth2 Code Grant disabled.

## Dashboard security

The current dashboard is restricted to the computer running Pulseboard:

- `DASHBOARD_HOST=127.0.0.1`
- `DASHBOARD_ALLOW_REMOTE=false`
- `DASHBOARD_SQL_ENABLED=false`

The dashboard token is an administrative credential. Anyone who knows it can
inspect dashboard-allowed servers and use dashboard controls.

- Never post the token in Discord, email, tickets, screenshots, or source code.
- Store it only in the protected `.env` file or an approved secret manager.
- Do not share browser sessions.
- Lock the host computer when unattended.
- Keep SQL Lab disabled.

Do not expose the dashboard to a LAN or the internet without separate approval,
HTTPS, access control through a private network or reverse proxy, firewall
rules, and `DASHBOARD_SECURE_COOKIE=true`.

## Credentials and host security

Treat these as secrets:

- `DISCORD_TOKEN`
- `DASHBOARD_TOKEN`
- Future Dify or AI API keys
- The SQLite database and its backups
- Exported CSV and JSON files

The Discord application ID and installation link are not secrets.

Required controls:

- Keep `.env` out of Git and restricted to the host account.
- Never log or screenshot credentials.
- Keep the operating system and dependencies patched through the approved
  company process.
- Run only one known Pulseboard process.
- Keep the host encrypted and protected by a strong login.
- Store backups only in approved encrypted storage.
- Limit access to the project, database, backups, and exports.

## AI and Dify change control

OpenAI enrichment and Dify are currently disabled. Enabling either one changes
the data boundary and requires a new review.

Before enabling an external AI service:

1. Obtain company and Discord administrator approval.
2. Document exactly what data is sent.
3. Confirm the approved provider, region, retention, and contractual controls.
4. Use only app-scoped credentials stored on the Pulseboard host.
5. Keep raw Discord messages out of prompts where possible.
6. Use redaction, encryption, channel allowlists, and short queue retention.
7. Publish an updated member notice.

## Retention and deletion

The current retention period is 365 days for metrics, departed-member profiles,
and administrative audit events.

Before production use:

- Confirm the 365-day period with the server administrator.
- Publish a short privacy and tracking notice.
- Provide a clear deletion-request process.
- Test `/forgetme` or the approved manual deletion workflow.
- Treat backups and exports as covered by the same retention policy.

## Installation checklist

- [x] Guild Install uses `bot` and `applications.commands`
- [x] Requested permissions are limited to the four required permissions
- [x] Dashboard is localhost-only
- [x] Remote dashboard access is disabled
- [x] SQL Lab is disabled
- [x] OpenAI content enrichment is disabled
- [x] Dify is disabled
- [ ] Administrator approves the analytics purpose and 365-day retention
- [ ] Administrator approves local topic and sentiment analysis
- [ ] Administrator confirms the exact public channels Pulseboard may view
- [ ] Administrator creates and assigns `Pulseboard Manager`
- [ ] `BOT_ADMIN_ROLE_IDS` contains the approved manager role ID
- [ ] Discord integration permissions restrict management commands
- [ ] A command or reporting channel is selected
- [ ] An ordinary member is tested and denied management access
- [ ] `/diagnose` passes after installation
- [ ] Privacy notice and deletion process are published
- [ ] Backups are protected and restore testing is documented

## Incident response

If a token, dashboard session, database, backup, or host may be compromised:

1. Stop Pulseboard.
2. Notify the Discord server administrator.
3. Remove the bot or deny its channel access if containment is urgent.
4. Reset the Discord bot token in the Developer Portal.
5. Rotate the dashboard token and any enabled provider keys.
6. Review Pulseboard audit events and Discord integration changes.
7. Identify and secure affected databases, backups, logs, and exports.
8. Follow the company's incident and member-notification process.
9. Restart only after credentials and permissions are verified.

## Admin handoff summary

The administrator should:

1. Review and approve the listed data collection and retention.
2. Install Pulseboard with the provided link.
3. Limit the bot to approved public channels.
4. Create and assign the permissionless `Pulseboard Manager` role.
5. Restrict Pulseboard management commands to that role and Discord
   Administrators.
6. Avoid granting Administrator or unnecessary moderation permissions.

For the complete deployment procedure, also review
[`PUBLIC-SERVER-CHECKLIST.md`](./PUBLIC-SERVER-CHECKLIST.md).
