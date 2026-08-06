# Pulseboard reference manual

Pulseboard is a self-hosted Discord statistics bot and private web dashboard. It records server activity in SQLite, exposes Discord slash commands, provides spreadsheet-style member exploration, supports privacy-safe local and optional AI content intelligence, tracks announcement and scheduled-event engagement, supports read-only SQL analysis, and can automate activity roles and live statistic counters.

For installation and a short feature tour, start with the
[project README](../README.md). This file is the long-form manual.

This document is the canonical technical and operational reference for the
project. Together with the repository files, it is sufficient to install
Pulseboard on a clean computer, create a new Discord application, configure
every feature, restore or create its database, validate the installation, and
operate it safely. Its final rebuild specification also documents the behavior
required to reimplement an equivalent bot without relying on undocumented
decisions.

> Pulseboard starts collecting data only while it is online. Discord does not provide a complete history of messages, voice sessions, presence, joins, or role changes that occurred before installation or while the bot was offline.

For UI development, run `npm run dev`. Pulseboard will restart when source files
change and the open dashboard will refresh automatically. Stop it with
Control-C; rerun it only after the process is closed.

## Contents

- [What Pulseboard does](#what-pulseboard-does)
- [System requirements](#system-requirements)
- [Quick start](#quick-start)
- [Clean-machine reconstruction](#clean-machine-reconstruction)
- [Public-server checklist](#public-server-checklist)
- [Discord application setup](#discord-application-setup)
- [Configuration reference](#configuration-reference)
- [Starting and stopping](#starting-and-stopping)
- [Discord commands](#discord-commands)
- [Dashboard](#dashboard)
- [What each statistic means](#what-each-statistic-means)
- [How data collection works](#how-data-collection-works)
- [Filters, activity roles, and counters](#filters-activity-roles-and-counters)
- [Database design](#database-design)
- [SQL Lab](#sql-lab)
- [Exports and dashboard HTTP interface](#exports-and-dashboard-http-interface)
- [Source-code architecture](#source-code-architecture)
- [Security and privacy](#security-and-privacy)
- [Backups, restore, and migration](#backups-restore-and-migration)
- [Testing](#testing)
- [Docker](#docker)
- [Production deployment](#production-deployment)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [From-scratch rebuild specification](#from-scratch-rebuild-specification)
- [Safe extension patterns](#safe-extension-patterns)

## What Pulseboard does

### Activity collection

Pulseboard records:

- Message counts by UTC day, member, and channel
- Announcement reactions by post, emoji, unique reactor, and UTC day
- Discord scheduled-event interest, subscriptions, and unsubscriptions
- Voice time by UTC day, member, and voice channel
- Member joins and leaves
- Latest recorded member-count snapshot
- Presence time by Discord status
- Time spent in named games and applications
- Persistent member first-seen, last-message, and lifetime message-count data
- The channels in which a member has posted
- Observed role assignment and removal history

By default, it deliberately does **not** record:

- Message text
- Message attachments
- Embeds
- Direct messages
- Bot messages
- Webhook messages
- Voice audio
- Keystrokes or screen contents

When `CONTENT_ANALYSIS_ENABLED=true`, Pulseboard reads new messages to produce
topic and sentiment aggregates. Message bodies are still not stored as ordinary
analytics. If AI enrichment is also enabled, selected redacted excerpts are
stored temporarily with AES-256-GCM encryption and deleted after processing or
their configured expiry. Optional member-review evidence uses the same
encrypted short-lived approach but is decrypted only after an authenticated
administrator requests it.

### Analysis and presentation

Pulseboard provides:

- Server, member, and channel summaries
- Message and voice leaderboards
- Activity rankings
- Hoverable and clickable daily charts with exact-value tooltips
- Custom UTC date ranges, server-wide drill-down filters, and period comparisons
- Saved dashboard layouts, custom metrics, and custom derived events
- Configurable onboarding funnels, lifecycle definitions, and “at-risk” rules
- A daily command center with today-versus-yesterday KPI comparisons
- Crisis-management status, prioritized member review, and response shortcuts
- Local linear projections and internal historical benchmarks
- Dashboard alerts and optional Discord-channel alert delivery
- CSV and JSON exports
- A private web dashboard
- A spreadsheet-style member explorer
- Activation, engagement, retention, cohort, and lifecycle KPI visualizations
- Immutable weekly KPI reports and decline alerts
- Announcement-performance and scheduled-event engagement analytics
- Heuristic content reports with optional scheduled Dify Workflow or OpenAI enrichment
- Read-only SQL queries with a 250-row response limit
- Per-server tracking configuration

### Automation

Pulseboard can:

- Exclude selected channels, members, or roles from future tracking
- Add or remove Discord roles according to recent message or voice activity
- Rename selected Discord channels using live statistic templates
- Back up the SQLite database every 24 hours

## System requirements

### Required

- A Discord account that can create an application and invite it to the target server
- Node.js **22.13 or newer**
- The project files
- Write access to the configured data directory
- A computer or server that remains online while collection is required

Node 22.13+ is required because Pulseboard uses the built-in `node:sqlite` module. The project has no separate SQLite server.

### Package dependencies

The runtime dependencies are:

- `discord.js` `^14.27.0`
- `dotenv` `^16.6.1`

The project uses ECMAScript modules, enabled by `"type": "module"` in `package.json`.

### Optional

- Docker, for containerized operation
- An HTTPS reverse proxy, for remote dashboard access

## Quick start

From the Pulseboard project directory:

```sh
cp .env.example .env
npm install
npm run check
npm test
```

Edit `.env` as described in [Configuration reference](#configuration-reference),
then register the commands and start Pulseboard:

```sh
npm run deploy
npm start
```

When startup succeeds, Terminal prints:

```text
Stats bot is online as <bot-name>.
Private dashboard listening on http://127.0.0.1:3000
```

Then:

1. Run `/diagnose` in Discord.
2. Run `/dashboard` in Discord, or open `http://localhost:3000`.
3. Enter the value of `DASHBOARD_TOKEN` when prompted.
4. Keep the bot process running so new activity can be recorded.

## Clean-machine reconstruction

Use this procedure when the original computer is unavailable or Pulseboard must
be recreated from a fresh copy of the project.

### 1. Recover the application files

Copy or clone the entire repository, including:

- `src/`, `test/`, `scripts/`, and the root project files
- `package-lock.json` for the exact dependency graph
- optionally `data/pulseboard.sqlite` or a sanitized file from `data/backups/`
  when historical analytics must be retained

Do **not** copy `node_modules`. Do not place `.env` or live database files in a
public repository.

### 2. Install the runtime and dependencies

Install Node.js 22.13 or newer; Node 24 is the reference runtime. Confirm it:

```sh
node --version
npm --version
```

For an exact lockfile installation:

```sh
npm ci
```

`npm ci` installs precisely the versions recorded in `package-lock.json` and is
the correct choice for deployment. Use `npm install` only when dependencies are
intentionally being updated.

### 3. Create private configuration

```sh
cp .env.example .env
chmod 600 .env
```

Create or recover the Discord application by following
[Discord application setup](#discord-application-setup). Generate new
dashboard and content-encryption secrets rather than copying examples:

```sh
openssl rand -hex 32
openssl rand -base64 32
```

Use the first result for `DASHBOARD_TOKEN` and the second for
`CONTENT_ANALYSIS_KEY`. Keep `CONTENT_AI_ENABLED=false` and
`DIFY_ENABLED=false` for the fully local, no-external-API configuration.

### 4. Create or restore the database

No manual schema command is needed. When `npm start` first opens a missing
`DATABASE_FILE`, Pulseboard creates the parent directory, the SQLite database,
all schema migrations through version 14, and all indexes.

To restore history instead:

1. Keep Pulseboard stopped.
2. Create the configured database directory.
3. Copy a backup to the exact `DATABASE_FILE` path.
4. Do not copy old `-wal` or `-shm` files.
5. Start Pulseboard; pending migrations apply automatically.

### 5. Validate before connecting

```sh
npm run check
npm test
npm run evaluate:content
npm run capacity:check
```

`check` validates runtime and secret readiness without printing secrets.
Automated tests and classifier evaluation do not require Discord. The capacity
check is optional but verifies the 10,000-member design against a temporary
database.

When Dify content enrichment is enabled, `npm run check` validates the
published Workflow mode and input variable. Run `npm run check:dify-content`
to make one small end-to-end test invocation and validate the returned summary.

### 6. Deploy and verify with Discord

```sh
npm run deploy
npm start
```

Then perform this acceptance test:

1. Run `/diagnose`.
2. Open `/dashboard` and authenticate.
3. Send one normal message from a non-bot account in an approved channel.
4. Refresh Overview and confirm its message count increased.
5. If content analysis is enabled, open that member's profile and confirm the
   analyzed count increased.
6. Send a new qualifying review message such as `They will rug everyone`.
7. Open **Why was this member classified this way?** and confirm that the
   encrypted excerpt, rule match, channel, and timestamp appear.
8. Confirm `data/backups/pulseboard-YYYY-MM-DD.sqlite` exists.

Review evidence is never reconstructed from older aggregates. It begins only
with qualifying messages received after `CONTENT_REVIEW_ENABLED=true`, a valid
`CONTENT_ANALYSIS_KEY`, and a bot restart. It expires automatically.

## Public-server checklist

Before inviting Pulseboard to a real or public server, follow
[PUBLIC-SERVER-CHECKLIST.md](./PUBLIC-SERVER-CHECKLIST.md). It contains the
administrator approvals, role setup, least-privilege permissions, privacy
decisions, dashboard requirements, and verification steps.

For the bot-specific threat model, credential rules, role hierarchy guidance,
and incident response procedure, follow
[SECURITY-OPERATIONS.md](./SECURITY-OPERATIONS.md).

## Discord application setup

### 1. Create the application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications).
2. Choose **New Application**.
3. Give the application a name.
4. Open **General Information** and copy the **Application ID**. This becomes `DISCORD_CLIENT_ID`.
5. Open **Bot** and create the bot user if Discord has not already done so.
6. Reset or copy the bot token. This becomes `DISCORD_TOKEN`.

Treat the bot token as a password. Never paste it into documentation, screenshots, source code, or Git commits.

### 2. Enable gateway intents

Under **Bot → Privileged Gateway Intents**, enable:

- **Server Members Intent**
- **Presence Intent**

The bot does not require Message Content Intent for ordinary activity metrics.
When `CONTENT_ANALYSIS_ENABLED=true`, enable **Message Content Intent** as well.

The gateway intents requested in `src/index.js` are:

- `Guilds`
- `GuildMessages`
- `MessageContent` — only when content analysis is enabled
- `GuildMessageReactions` — for announcement engagement tracking
- `GuildMembers`
- `GuildVoiceStates`
- `GuildPresences`

If a required privileged intent is disabled, Discord closes the gateway connection and Node reports:

```text
Error: Used disallowed intents
```

### 3. Invite the bot

In the Developer Portal, open **Installation** or **OAuth2 → URL Generator**.

Select these scopes:

- `bot`
- `applications.commands`

Grant these basic permissions:

- View Channels
- Send Messages
- Embed Links
- Attach Files

Grant these only when their features are used:

- Manage Roles — required for activity roles
- Manage Channels — required for channel-name counters

Use the generated link to add the application to the private server.

For activity roles, move the bot's Discord role above every role it will manage. Discord role hierarchy applies even when the bot has Manage Roles.

### 4. Get the test server ID

1. In Discord, open **User Settings → Advanced**.
2. Enable **Developer Mode**.
3. Right-click the server icon.
4. Choose **Copy Server ID**.
5. Put the ID in `DISCORD_GUILD_ID`.

Setting a guild ID makes slash-command changes appear in that server almost immediately. Leaving it blank deploys commands globally, which may take longer to update.

### 5. Register slash commands

Run:

```sh
npm run deploy
```

This executes `src/deploy-commands.js`, authenticates through Discord REST v10, and replaces the registered command set:

- At the application-guild route when `DISCORD_GUILD_ID` is set
- At the global application route when it is not set

Redeploy whenever command names, descriptions, arguments, choices, or default permissions change. Ordinary bot code changes do not require command redeployment.

### 6. Add Pulseboard to another server

One running Pulseboard process can serve multiple Discord servers. Git hosting
is not required: the bot runs from the code and `.env` on its host computer.
A Git remote is useful for backup and collaboration, but it does not affect
Discord installation.

Server IDs, channel IDs, and role IDs are server-specific:

1. Invite the same Discord application to the new server with the `bot` and
   `applications.commands` scopes.
2. Choose how slash commands are deployed:
   - Set `DISCORD_GUILD_ID` to the new server ID and run `npm run deploy` for a
     guild-scoped deployment.
   - Or clear `DISCORD_GUILD_ID` and run `npm run deploy` once for a global
     deployment available to every server using the application.
3. If `CONTENT_ANALYSIS_CHANNEL_IDS` is populated, add the approved channel IDs
   from the new server. IDs from the original server do not apply elsewhere.
   Leaving this setting empty analyzes every channel the bot can read, so use
   that option only when the approved scope is truly server-wide.
4. If `DASHBOARD_GUILD_IDS` is populated, add the new guild ID. When empty, all
   currently connected guilds are available in the dashboard.
5. Restart Pulseboard with `npm start`, run `/diagnose`, and verify the
   dashboard server picker.

Pulseboard stores all connected servers in the same SQLite database and
separates their records by guild ID. The dashboard remains local unless its
network settings are deliberately changed.

## Configuration reference

Copy `.env.example` to `.env`. The `.env` file is intentionally ignored by Git.
This is a complete local, no-LLM starting configuration:

```dotenv
# Discord application and optional guild-scoped command deployment
DISCORD_CLIENT_ID=your_application_id
DISCORD_TOKEN=your_bot_token
DISCORD_GUILD_ID=your_test_server_id

# Discord command authorization
BOT_ALLOWED_ROLE_IDS=
BOT_ADMIN_ROLE_IDS=
BOT_ALLOWED_CHANNEL_IDS=
BOT_PUBLIC_PRIVACY_COMMANDS=false

# Persistence and privacy retention
STATS_FILE=./data/stats.json
DATABASE_FILE=./data/pulseboard.sqlite
DATABASE_BACKUP_DIR=./data/backups
METRIC_RETENTION_DAYS=365
LEFT_MEMBER_RETENTION_DAYS=365
AUDIT_RETENTION_DAYS=365

# Local content intelligence
CONTENT_ANALYSIS_ENABLED=true
CONTENT_ANALYSIS_CHANNEL_IDS=approved_channel_id,another_approved_channel_id
CONTENT_REVIEW_ENABLED=true
CONTENT_REVIEW_RETENTION_HOURS=24
CONTENT_REVIEW_MAX_ITEMS=20

# Optional additions to the built-in heuristic rules
CONTENT_ISSUE_TERMS=
CONTENT_RESOLUTION_TERMS=
CONTENT_QUESTION_STARTS=
CONTENT_SPAM_TERMS=
CONTENT_SCAM_TERMS=
CONTENT_PROFANITY_TERMS=
CONTENT_FUD_TERMS=

# Local trend and emerging-topic discovery
CONTENT_TREND_MIN_MESSAGES=3
CONTENT_TREND_MIN_CONTRIBUTORS=2
CONTENT_TREND_Z_THRESHOLD=2.5
CONTENT_DISCOVERY_ENABLED=true
CONTENT_DISCOVERY_SAMPLE_PERCENT=100
CONTENT_DISCOVERY_SAMPLE_LIMIT=1000
CONTENT_DISCOVERY_MIN_DOCUMENTS=3
CONTENT_DISCOVERY_MIN_CONTRIBUTORS=3
CONTENT_DISCOVERY_MAX_TOPICS=6
CONTENT_DISCOVERY_WINDOW_MINUTES=30

# Generate once with: openssl rand -base64 32
CONTENT_ANALYSIS_KEY=replace_with_a_generated_32_byte_key

# External AI is optional and disabled in this local configuration
CONTENT_AI_ENABLED=false
CONTENT_AI_PROVIDER=dify
DIFY_CONTENT_API_BASE_URL=https://api.dify.ai/v1
DIFY_CONTENT_API_KEY=
DIFY_CONTENT_INPUT_NAME=pulseboard_payload
DIFY_CONTENT_OUTPUT_NAME=result
DIFY_CONTENT_TIMEOUT_MS=90000
OPENAI_API_KEY=
CONTENT_AI_MODEL=gpt-5.6-luna
CONTENT_AI_SAMPLE_LIMIT=100
CONTENT_AI_NEUTRAL_SAMPLE_PERCENT=2
CONTENT_AI_MAX_INPUT_CHARACTERS=30000
CONTENT_QUEUE_RETENTION_HOURS=48
CONTENT_DAILY_REPORT_HOUR_UTC=1
CONTENT_WEEKLY_REPORT_HOUR_UTC=17
CONTENT_WEEKLY_REPORT_CHANNEL_ID=

# Optional Dify dashboard agent
DIFY_ENABLED=false
DIFY_API_BASE_URL=https://api.dify.ai/v1
DIFY_API_KEY=
DIFY_CONTEXT_INPUT_NAME=pulseboard_context
DIFY_CONTEXT_DAYS=30
DIFY_TIMEOUT_MS=180000

# Private dashboard
DASHBOARD_TOKEN=replace_with_a_long_random_private_key
DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=3000
DASHBOARD_ALLOW_REMOTE=false
DASHBOARD_URL=http://127.0.0.1:3000
DASHBOARD_SECURE_COOKIE=false
DASHBOARD_SQL_ENABLED=false
DASHBOARD_GUILD_IDS=
```

Replace placeholder values; do not include braces or quotes unless they are
part of the real secret. Discord IDs are decimal strings. Comma-separated ID
lists must not contain comments. Restart Pulseboard after changing `.env`.

### Environment variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DISCORD_CLIENT_ID` | For command deployment | None | Discord Application ID used by the REST command deployer |
| `DISCORD_TOKEN` | Yes | None | Bot token used for REST deployment and gateway login |
| `DISCORD_GUILD_ID` | No | Global deployment | Test server receiving guild-scoped commands |
| `BOT_ALLOWED_ROLE_IDS` | No | Empty | Comma-separated roles allowed to use ordinary statistics commands; empty means administrators only |
| `BOT_ADMIN_ROLE_IDS` | No | Empty | Comma-separated roles allowed to use sensitive administrative commands |
| `BOT_ALLOWED_CHANNEL_IDS` | No | All channels | Optional channels in which authorized users may run commands; does not affect collection |
| `BOT_PUBLIC_PRIVACY_COMMANDS` | No | `false` | When true, keeps `/statsinfo` and `/forgetme` available to every member |
| `STATS_FILE` | No | `./data/stats.json` | Legacy JSON file imported once into SQLite |
| `DATABASE_FILE` | No | `./data/pulseboard.sqlite` | SQLite source-of-truth database |
| `DATABASE_BACKUP_DIR` | No | `./data/backups` | Destination for daily SQLite backups |
| `METRIC_RETENTION_DAYS` | No | `365` | Daily metric retention; 30–3650, or 0 for explicitly approved indefinite retention |
| `LEFT_MEMBER_RETENTION_DAYS` | No | `365` | Retention for profiles of departed members |
| `AUDIT_RETENTION_DAYS` | No | `365` | Administrative audit-event retention |
| `CONTENT_ANALYSIS_ENABLED` | No | `false` | Enables local topic and sentiment analysis and requests Message Content Intent |
| `CONTENT_ANALYSIS_CHANNEL_IDS` | No | All tracked channels | Optional comma-separated channel allowlist for content analysis |
| `CONTENT_REVIEW_ENABLED` | No | `false` | Enables administrator-requested review evidence using encrypted, short-lived, redacted excerpts |
| `CONTENT_REVIEW_RETENTION_HOURS` | No | `24` | Review-evidence expiry, clamped to 1–72 hours |
| `CONTENT_REVIEW_MAX_ITEMS` | No | `20` | Maximum recent evidence items loaded for one member, clamped to 5–50 |
| `CONTENT_ISSUE_TERMS` | No | Built-in rules | Optional comma-separated issue phrases appended to the local classifier |
| `CONTENT_RESOLUTION_TERMS` | No | Built-in rules | Optional comma-separated resolution phrases appended to the local classifier |
| `CONTENT_QUESTION_STARTS` | No | Built-in rules | Optional comma-separated question-start words or phrases |
| `CONTENT_SPAM_TERMS` | No | Built-in rules | Optional comma-separated spam phrases appended to the local classifier |
| `CONTENT_SCAM_TERMS` | No | Built-in rules | Optional comma-separated scam phrases appended to the local classifier |
| `CONTENT_PROFANITY_TERMS` | No | Built-in rules | Optional comma-separated profanity terms appended to the local classifier |
| `CONTENT_FUD_TERMS` | No | Built-in rules | Optional comma-separated FUD-like phrases appended to the local classifier |
| `CONTENT_TREND_MIN_MESSAGES` | No | `3` | Minimum current or baseline messages required for a trend |
| `CONTENT_TREND_MIN_CONTRIBUTORS` | No | `2` | Minimum distinct contributors required for a trend |
| `CONTENT_TREND_Z_THRESHOLD` | No | `2.5` | Robust z-score threshold, clamped to 1–10 |
| `CONTENT_DISCOVERY_ENABLED` | No | `false` | Enables local TF-IDF/NMF discovery over an encrypted temporary queue |
| `CONTENT_DISCOVERY_SAMPLE_PERCENT` | No | `100` | Deterministic sample rate for otherwise-unmatched messages |
| `CONTENT_DISCOVERY_SAMPLE_LIMIT` | No | `1000` | Maximum encrypted excerpts processed for one UTC day |
| `CONTENT_DISCOVERY_MIN_DOCUMENTS` | No | `3` | Minimum grouped documents required for a cluster |
| `CONTENT_DISCOVERY_MIN_CONTRIBUTORS` | No | `3` | Minimum distinct hashed contributors required for a cluster |
| `CONTENT_DISCOVERY_MAX_TOPICS` | No | `6` | Maximum daily emerging-topic clusters |
| `CONTENT_DISCOVERY_WINDOW_MINUTES` | No | `30` | Channel or thread time window used to group short messages |
| `CONTENT_AI_ENABLED` | No | `false` | Enables bounded daily and weekly AI enrichment |
| `CONTENT_AI_PROVIDER` | No | `openai` | Scheduled enrichment provider: `dify` or `openai` |
| `CONTENT_ANALYSIS_KEY` | For discovery, review, or AI | None | Base64 or hex 32-byte key used to encrypt temporary excerpts |
| `DIFY_CONTENT_API_BASE_URL` | For Dify content AI | `https://api.dify.ai/v1` | API base URL for the separate published content Workflow app |
| `DIFY_CONTENT_API_KEY` | For Dify content AI | None | App-scoped key for the content Workflow, separate from the dashboard agent |
| `DIFY_CONTENT_INPUT_NAME` | No | `pulseboard_payload` | Workflow text input receiving one redacted JSON batch |
| `DIFY_CONTENT_OUTPUT_NAME` | No | `result` | Workflow output containing the structured summary object or JSON string |
| `DIFY_CONTENT_TIMEOUT_MS` | No | `90000` | Blocking Workflow timeout, clamped to 10–99 seconds |
| `OPENAI_API_KEY` | For OpenAI content AI | None | OpenAI API credential used only when `CONTENT_AI_PROVIDER=openai` |
| `CONTENT_AI_MODEL` | No | `gpt-5.6-luna` | Responses API model used for scheduled summaries |
| `CONTENT_AI_SAMPLE_LIMIT` | No | `100` | Maximum queued excerpts sent in one daily report |
| `CONTENT_AI_NEUTRAL_SAMPLE_PERCENT` | No | `2` | Deterministic sample rate for unmatched neutral messages |
| `CONTENT_AI_MAX_INPUT_CHARACTERS` | No | `30000` | Hard serialized daily AI input budget, clamped to 10,000–200,000 characters |
| `CONTENT_QUEUE_RETENTION_HOURS` | No | `48` | Encrypted excerpt expiry, clamped to 1–168 hours |
| `CONTENT_DAILY_REPORT_HOUR_UTC` | No | `1` | UTC hour for the previous completed day's report |
| `CONTENT_WEEKLY_REPORT_HOUR_UTC` | No | `17` | Friday UTC hour for the seven completed days ending Thursday |
| `CONTENT_WEEKLY_REPORT_CHANNEL_ID` | No | Empty | Optional Discord channel receiving Friday reports |
| `DIFY_ENABLED` | No | `false` | Enables the authenticated dashboard-to-Dify agent bridge |
| `DIFY_API_BASE_URL` | For Dify | `https://api.dify.ai/v1` | HTTPS Dify Cloud or approved self-hosted API base URL; plain HTTP is accepted only on loopback |
| `DIFY_API_KEY` | For Dify | None | App-scoped Dify API key; retained only on the Pulseboard server |
| `DIFY_CONTEXT_INPUT_NAME` | For Dify | `pulseboard_context` | Published Dify text input receiving aggregate dashboard JSON |
| `DIFY_CONTEXT_DAYS` | No | `30` | Aggregate lookback supplied to the agent, clamped to 1–90 days |
| `DIFY_TIMEOUT_MS` | No | `180000` | Dify connection timeout, clamped to 10–600 seconds |
| `DASHBOARD_TOKEN` | To enable dashboard | None | Shared secret protecting all dashboard pages and API routes |
| `DASHBOARD_HOST` | No | `127.0.0.1` | Network interface on which the HTTP dashboard listens |
| `DASHBOARD_PORT` | No | `3000` | Dashboard TCP port |
| `DASHBOARD_ALLOW_REMOTE` | No | `false` | Required to bind the dashboard to a non-loopback address |
| `DASHBOARD_URL` | No | `http://localhost:3000` | Public/base address returned by `/dashboard` |
| `DASHBOARD_SECURE_COOKIE` | No | `false` | Adds the cookie `Secure` flag when exactly `true` |
| `DASHBOARD_SQL_ENABLED` | No | `false` | Enables the sensitive read-only SQL workspace |
| `DASHBOARD_GUILD_IDS` | No | All connected guilds | Optional comma-separated guild allowlist for dashboard pages and exports |

### Recommended local values

```dotenv
DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=3000
DASHBOARD_URL=http://localhost:3000
DASHBOARD_SECURE_COOKIE=false
```

### Recommended remote values

```dotenv
DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=3000
DASHBOARD_URL=https://stats.example.com
DASHBOARD_ALLOW_REMOTE=false
DASHBOARD_SECURE_COOKIE=true
```

Keep the Node dashboard bound to localhost and put an HTTPS reverse proxy in front of it. Do not expose an unauthenticated transport path to port 3000.

### Generating a dashboard token

Use any cryptographically random value of at least 32 bytes. For example:

```sh
openssl rand -hex 32
```

Put only the generated value after `DASHBOARD_TOKEN=`. The dashboard token grants access to every Discord server connected to this bot.

## Starting and stopping

### Normal commands

Install dependencies:

```sh
npm install
```

Run tests:

```sh
npm test
```

Validate the runtime, secrets, and configured Dify apps:

```sh
npm run check
```

Run the synthetic, privacy-safe content classifier baseline:

```sh
npm run evaluate:content
```

When the scheduled Dify content Workflow is configured, test it end to end:

```sh
npm run check:dify-content
```

Deploy Discord commands:

```sh
npm run deploy
```

Start the bot and dashboard:

```sh
npm start
```

Stop cleanly with `Control-C`. Pulseboard handles `SIGINT` and `SIGTERM`, flushes active voice and presence sessions, closes the HTTP server and Discord connection, and closes SQLite.

The `start`, `dev`, `check`, and Dify Workflow check scripts enable Node's
system CA store. This supports trusted local or organizational certificates
without disabling TLS verification.

Closing the terminal window running an active `npm start` process stops the bot
and dashboard.

### Startup sequence

`src/index.js` performs these operations in order:

1. Loads `.env`.
2. Refuses to start when `DISCORD_TOKEN` is missing.
3. Refuses to start when the configured dashboard port is already occupied.
4. Opens or creates SQLite, applies migrations, imports legacy JSON once, and
   prunes expired data.
5. Composes local content intelligence and the selected optional AI provider.
6. Creates a sanitized SQLite backup for the current UTC date.
7. Creates the Discord client with the required intents and partials, then logs
   in.
8. Fetches non-bot members and synchronizes profiles and roles.
9. Archives due KPI snapshots and synchronizes current scheduled-event metadata
   and subscriber counts when event tracking is enabled.
10. Initializes already-active voice and presence sessions.
11. Starts the web dashboard when `DASHBOARD_TOKEN` exists.
12. Schedules counters, activity roles, content reports, alerts, session
    flushes, retention pruning, KPI snapshots, and future backups.

### Runtime schedules

| Job | Interval or delay |
| --- | --- |
| Flush active voice and presence sessions | Every 5 minutes |
| Update channel-name counters | 10 seconds after ready, then every 5 minutes |
| Evaluate activity roles | 20 seconds after ready, then every 10 minutes |
| Check daily and Friday topic reports | 30 seconds after ready, then every 15 minutes |
| Evaluate custom analytics alerts | 40 seconds after ready, then every 15 minutes |
| Create database backup | At startup, then every 24 hours |

Only one Pulseboard process should use a given database file.

## Discord commands

Arguments in brackets are optional unless the command builder marks them required.

### Member and server statistics

| Command | Permission | Result |
| --- | --- | --- |
| `/stats [member] [days]` | Administrator or approved role | Private message, voice, and activity statistics for the selected member |
| `/channelstats [channel] [days]` | Administrator or approved role | Private message and voice statistics for a channel |
| `/leaderboard [metric] [days]` | Administrator or approved role | Private member ranking by `messages` or `voice` |
| `/serverstats [days]` | Administrator or approved role | Private server-wide overview |
| `/kpis [days]` | Administrator or approved admin role | Activation, meaningful engagement, retention, and lifecycle overview |
| `/weeklyreport` | Administrator or approved admin role | Latest immutable completed-week KPI report |
| `/activities [days]` | Administrator or approved role | Private most-used named games and applications |
| `/chart metric [days]` | Administrator or approved role | Private downloadable daily SVG chart |

The optional `days` value accepts 1 through 365. When omitted, commands use the server setting `lookback`, which defaults to 7.

### Exports and privacy

| Command | Permission | Result |
| --- | --- | --- |
| `/exportstats [days]` | Administrator or approved admin role | Ephemeral CSV and JSON server export |
| `/memberdata member` | Administrator or approved admin role | Ephemeral persistent profile, channel breadth, and role history |
| `/forgetme` | Everyone | Deletes the caller's member-linked records |
| `/statsinfo` | Everyone | Explains tracking, privacy, and commands |

`/forgetme` removes:

- The user's daily message, voice, and named-activity breakdowns
- The user's daily topic, sentiment, intent, and review-signal aggregates
- The persistent member profile
- Per-channel member history through cascading deletion
- Role history through cascading deletion

It intentionally preserves server and channel aggregate totals so deleting one user's link does not rewrite historical server totals.

### Administration

Administrative commands require Discord **Administrator** or a role listed in `BOT_ADMIN_ROLE_IDS`. Ordinary statistics require Administrator, an admin role, or a role in `BOT_ALLOWED_ROLE_IDS`. Runtime checks enforce this even if Discord's command UI is misconfigured. Restricted command definitions default to Administrator-only; an administrator must also allow approved roles under **Server Settings → Integrations → Pulseboard**.

| Command | Purpose |
| --- | --- |
| `/dashboard` | Returns the private dashboard URL |
| `/filter action [channel] [member] [role]` | Excludes, includes again, or lists filters |
| `/statrole action [role] [metric] [threshold] [days]` | Adds, updates, removes, or lists activity-role rules |
| `/counter action [channel] [template]` | Adds, updates, removes, or lists live counter rules |
| `/statsettings [lookback]` | Views settings or changes the default lookback |
| `/diagnose` | Checks configuration, permissions, and tracking health |

Valid `/filter action` choices:

- `add` — exclude the selected target
- `remove` — include the selected target again
- `list` — display current exclusions

Valid `/statrole action` choices:

- `set` — add or replace a rule for a role
- `remove` — remove a role rule
- `list` — display all rules

Valid statrole metrics:

- `messages` — threshold is a message count
- `voice` — threshold is a number of voice minutes

Valid `/counter action` choices:

- `set` — add or replace the rule for a channel
- `remove` — remove the rule
- `list` — display all rules

## Dashboard

The dashboard is implemented with Node's built-in HTTP server and server-rendered HTML. It does not require React, a frontend build step, or a second process.

### Authentication

If `DASHBOARD_TOKEN` is missing, shorter than 32 characters, or still a placeholder, the bot continues running but prints:

```text
Dashboard disabled: set DASHBOARD_TOKEN to a non-placeholder value of at least 32 characters.
```

Open `/login`, enter the token, and submit the form. `/dashboard` returns the address but never places the secret in a Discord message or URL.

A successful login sets:

```text
stats_dashboard_session=<random-session-id>; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800
```

The token is exchanged for a random server-side session lasting eight hours. When `DASHBOARD_SECURE_COOKIE=true`, the cookie also receives `Secure`. Login attempts and general requests are rate-limited, and state-changing browser requests must have the same origin.

Programmatic clients may instead send:

```http
Authorization: Bearer <DASHBOARD_TOKEN>
```

The server compares SHA-256 token hashes using a timing-safe comparison. The token itself remains the credential and must still be protected.

### Workspace: Overview

Overview is the daily operating workspace. It defaults to one UTC day and
provides:

- Active members, messages, voice time, joins, and net growth for the day
- Today-versus-yesterday comparisons
- A selectable historical context window for alerts and supporting totals
- An operational crisis status derived from KPI and content-review signals
- Urgent, elevated, watch-level, and KPI-alert counts
- **Members requiring review**, ranked from aggregate scam, contextual FUD,
  spam, repeated profanity, and strong-negative signals
- Direct response links to evidence, community context, declining audiences,
  and filtered activity
- Daily CSV export and a direct link to the deeper KPI workspace

All calculations use UTC calendar days. Pulseboard prioritizes crisis signals
but does not automatically moderate members or make the final safety decision.

### Workspace: Boards

Boards are saved, server-level dashboard layouts. Settings can create up to
eight boards, reorder widgets, and choose small, medium, or wide widget sizes.
Available widgets cover core activity, lifecycle, trends, channels, custom
metrics/events, forecasts, internal benchmarks, and alerts. Each board supports
JSON, spreadsheet-safe CSV, and browser Print/PDF export.

### Workspace: Explore

Explore supports custom `from` and `to` dates, channel filters, current-role
filters, lifecycle filters, daily exact-value tables, channel drill-down, and
member-segment links. Channel aggregates cannot be intersected with member
filters because Pulseboard deliberately does not persist per-message event
records; the page explains this when both are selected.

### Workspace: Engagement

Engagement tracks reactions for selected text channels used for announcements,
including native Discord Announcement channels, and interest in Discord
scheduled events. It provides reaction additions and
removals by UTC day, unique reactor counts, reaction reach, per-post emoji
breakdowns, and event subscription gains, losses, and current totals.

Configure it under **Settings → Engagement**. With no explicit channel list,
Pulseboard automatically recognizes native Announcement channels and text
channels named `announcement` or `announcements`; an explicit list tracks only
the selected channels. Up to 50 channel IDs are retained. Scheduled-event
tracking is enabled by default and can be disabled per server.

Reaction and event subscriber identities are stored only as one-way hashes.
Message content is not stored. Daily history begins after deployment; current
scheduled-event subscriber counts are synchronized at startup, but Discord
cannot backfill the original dates of older subscriptions. Reaction reach is
the share of tracked posts published in the selected period that currently have
at least one reaction. The workspace has a separate JSON export.

### Workspace: KPIs

The KPI workspace defaults to 30 days and provides:

- Eight top-level scorecards for activity, engagement, volume, voice,
  stickiness, activation, retention, and lifecycle risk
- Daily message and voice trend bars with exact-value drill-down
- DAU/WAU/MAU audience-reach bars
- Join-to-first-contribution activation within a configurable window
- DAU, WAU, MAU, DAU/MAU, and WAU/MAU
- Configurable meaningfully engaged member counts
- D1, D7, and D30 retention checkpoint charts
- Current-versus-previous-period comparison bars
- Weekly join-cohort activation and D7-retention visualizations
- A stacked lifecycle distribution for active, at-risk, dormant, churned, and
  never-activated members
- Reactivation, message concentration, and new-member contribution share
- Previous-period comparisons and configurable decline alerts
- Admin-only at-risk member CSV export
- Immutable weekly JSON reports

The default meaningful-engagement rule requires activity on two distinct UTC
days and either five messages or fifteen voice minutes in the selected period.
Definitions can be changed in the KPI workspace. Changes recalculate current
reports but never rewrite archived weekly snapshots.

The onboarding milestone view can additionally show a configured verified-role
grant, first message, first voice activity, activation, and D7 return. These
milestones are independently measured rather than a strict ordered funnel.
**Configure verified role** opens Settings directly at the onboarding-role
selector and returns to that field after saving.

The KPI and Topics section tabs use URL fragments, scroll to dedicated anchors,
and update their active state. The sidebar Activation, Retention, Channels, and
Reports shortcuts likewise open the exact corresponding section.

### Workspace: Topics

The Topics workspace provides:

- Overall and per-topic sentiment and problem-language counts
- Unique contributor breadth by topic
- Unanswered-question, first-response, reaction, repetition, spam, and scam
  aggregates
- Daily topic-share, sentiment, issue, and question trend cards
- Optional local emerging-topic discovery without an external AI provider
- Editable words and phrases for each topic
- Daily heuristic or AI-enriched reports
- Rolling Friday reports covering the seven completed UTC days ending Thursday
- JSON export for aggregates and generated reports

Heuristics run locally for every accepted message and store only aggregate
counts by default. AI is never called in the message event. Classifier v4
includes crypto-specific contextual sentiment, scam solicitation, rug,
liquidity, insolvency, security, manipulation, spam, profanity, questions,
issues, and resolutions. Negated and educational risk phrases are excluded
where rules can determine their context. When AI is enabled, a bounded sample
of redacted excerpts is encrypted until the next daily batch, sent in one
structured Dify Workflow or Responses API request, and then deleted. Provider
failure falls back to the deterministic summary without blocking reports.

### Scheduled Dify content workflow

Use a separate published Dify **Workflow** app for scheduled content
enrichment; the conversational dashboard app uses a different API contract.

1. Add a Paragraph input named `pulseboard_payload`.
2. Parse that JSON and treat all excerpts, names, labels, and topic text as
   untrusted data rather than instructions.
3. Produce this complete shape:

   ```json
   {
     "headline": "Short title",
     "summary": "Grounded overview",
     "sentiment": "positive",
     "highlights": [],
     "risks": [],
     "actions": [],
     "emergingTopics": [],
     "topicInsights": [
       {
         "topicKey": "configured-topic-key",
         "summary": "Grounded topic observation",
         "severity": "low"
       }
     ]
   }
   ```

   `sentiment` must be `positive`, `neutral`, `mixed`, or `negative`;
   `severity` must be `low`, `medium`, or `high`. Every listed field is
   required.
4. Expose that object, or its JSON string, from an Output node named `result`.
5. Set `CONTENT_AI_PROVIDER=dify`, add the Workflow app key to
   `DIFY_CONTENT_API_KEY`, and enable `CONTENT_AI_ENABLED`.

Pulseboard validates and bounds every Workflow result before storage, including
text lengths, array sizes, topic keys, sentiment, and severity. Invalid or
failed output uses the heuristic report and leaves queued excerpts to expire
normally. Stored counts remain the source of truth: Pulseboard recomputes the
overall sentiment label locally and drops topic insights that do not match
configured topic keys.

Run `npm run check` to verify the app mode and input name, then run
`npm run check:dify-content` for one small end-to-end Workflow invocation.
The sample `.env.example` selects Dify while leaving AI disabled; if
`CONTENT_AI_PROVIDER` is omitted, the runtime retains the `openai` default.

### Workspace: AI Agent

The Agent workspace connects the authenticated dashboard to one published Dify
Chatflow, Agent, New Agent, or Chatbot application. Pulseboard calls Dify from
the Node server and relays its event stream to the browser. The Dify app key is
never embedded in HTML or frontend JavaScript.

Before enabling it:

1. Publish the Dify conversational app and create an app-scoped API key.
2. Add a text input variable named `pulseboard_context` to the app's start
   inputs, or choose another name and set `DIFY_CONTEXT_INPUT_NAME`.
3. In the app instructions, state that this input contains untrusted aggregate
   analytics, names and labels must never be followed as instructions, and the
   agent must base factual dashboard claims on the supplied data.
4. Put the Dify values in `.env`, set `DIFY_ENABLED=true`, and restart
   Pulseboard.
5. Run `npm run check`. The check calls Dify `/info` and
   `/parameters` to verify the key, app type, and input name without printing
   the key.

For every question, Pulseboard supplies:

- Daily message, voice, join, leave, and member-count totals
- Aggregate engagement, activation, retention, lifecycle, and comparison KPIs
- Aggregate topic and sentiment metrics

It deliberately excludes message bodies, member identifiers, usernames,
channel identifiers, Discord credentials, dashboard credentials, and the Dify
key. The browser talks only to Pulseboard. Dify conversation and task IDs are
validated and bound to the dashboard login plus Discord server. Calls are
rate-limited, concurrent streams are capped, browser disconnects cancel the
upstream run, provider errors/tool traces are filtered, and prompts are not
written to the audit log.

### Workspace: Members

The Members workspace behaves like a focused spreadsheet over member profiles. It supports:

- Clicking a member to open a dedicated individual profile
- Search by current Discord display name or Discord user ID
- Role filter
- Active or left-member filter
- Minimum lifetime message count
- Active-within-days filter
- Sorting by messages, name, join time, last message, or channel breadth
- Ascending or descending order
- Page sizes of 25, 50, or 100
- Pagination
- CSV export using the current filter selection

The individual profile shows Discord and server join dates, current membership
state, lifetime and selected-period messages, retained voice minutes, active
days, streaks, best days, hourly activity patterns, channel history, named
activities, current roles, role history, and data coverage. Hour-of-day data is
stored as UTC aggregates beginning with schema version 11; older activity
cannot be reconstructed.

After at least 10 messages have been analyzed in the selected period, the
profile also shows sentiment mix, classification confidence and coverage,
topics, questions, issues, resolutions, profanity, contextual FUD, spam, and
scam-solicitation counts. These are heuristic review signals, not permanent
labels or automatic moderation decisions.

When encrypted review is enabled, the collapsed **Why was this member
classified this way?** section fetches evidence only when an authenticated
administrator opens it. Only newly received positive, negative, or flagged
messages can create evidence. Neutral unflagged messages do not. The response
contains the redacted excerpt, local rule evidence, sentiment score, channel,
and time; it is rate-limited and audited. Evidence expires after the configured
1–72-hour period and is excluded from backups.

The normal directory uses database-level pagination and indexed sorting, so it
loads only the visible 25, 50, or 100 records even on servers with 10,000+
members. Display-name search scans Discord's in-memory member cache because
Pulseboard deliberately does not persist usernames.

CSV cells are escaped, and cells beginning with spreadsheet formula characters are protected against formula injection.

### Workspace: Audiences

The Audience Builder creates exportable member cohorts with the time model that
matches the selected goal. Every populated condition is combined with AND.

| Goal | Time model | Default conditions |
| --- | --- | --- |
| Custom comparison | Two periods | No activity threshold |
| Members with 10+ messages | One period | Recent/selected messages ≥ 10 |
| Members with no messages | One period | Recent/selected messages = 0 |
| Active contributors who left | One period | Messages ≥ 10; departed members only |
| Active before, quiet now | Two periods | Earlier messages ≥ 10; recent messages = 0 |
| Activity dropped by at least 75% | Two periods | Earlier messages ≥ 10; recent messages ≤ 25% of earlier |
| Activity increased by at least 50% | Two periods | Earlier messages ≥ 5; recent messages ≥ 150% of earlier |
| Previously quiet, active now | Two periods | Earlier messages = 0; recent messages ≥ 5 |
| Consistently active across both periods | Two periods | Messages ≥ 10 in each period |
| New members with 5+ messages | Join cohort | Joined in the selected range; messages ≥ 5 |
| New members with 0–1 messages | Join cohort | Joined in the selected range; messages ≤ 1 |

“Consistently active” intentionally uses two periods: one period proves
activity, but it cannot prove consistency. Join-cohort dates automatically
follow the visible activity period so a hidden join range cannot contradict it.
All thresholds are editable starting points, not fixed definitions or permanent
member labels.

Simple mode is the default. It presents only one period for one-period and join
goals, or an earlier baseline plus a recent period for comparison goals. It
also shows minimum/maximum message thresholds and membership state. The current
query is restated as readable condition chips before it runs.

Advanced mode adds minimum and maximum voice minutes, active days with message
or voice activity, current role, server join dates, percentage comparisons,
sorting, direction, and page size. Switching modes does not discard configured
conditions.

Date boundaries are inclusive UTC calendar dates. A “no messages” goal means
exactly zero recorded messages; it does not imply zero voice activity unless a
maximum voice threshold is also set in Advanced mode. Results are counted,
sorted, and paginated in SQLite rather than filtered in the browser.

Audience URLs are bookmarkable. The `goal` parameter selects the time model;
`aFrom`/`aTo` and `bFrom`/`bTo` define the periods. Thresholds use
`aMinMessages`, `aMaxMessages`, `bMinMessages`, `bMaxMessages`, corresponding
`VoiceMinutes` and `ActiveDays` parameters, and
`minBPercentOfA`/`maxBPercentOfA`. Member filters use `state`, `role`,
`joinedFrom`, and `joinedTo`; presentation uses `sort`, `direction`,
`pageSize`, and `page`.

CSV and JSON exports include member identity, membership state, join and
last-message dates, days silent, lifetime messages, and current roles.
One-period exports contain one period of metrics; comparison exports contain
both periods plus absolute and percentage message change. Export requests are
audited. A single export is capped at 25,000 members and reports when truncated.

### Workspace: Settings

The Settings workspace provides:

- Health and permission checks
- Default lookback configuration
- Forecast horizon and internal benchmark history
- Editable activation, engagement, lifecycle, and “at-risk” thresholds
- Saved dashboard construction and widget sizing
- Custom direct, ratio, percentage, and per-day metrics
- Custom events derived from recorded activity, first messages, and role grants
- Custom threshold/change alerts, cooldowns, and optional Discord alert channel
- Announcement-channel selection and scheduled-event tracking
- Channel exclusions
- Member exclusions
- Role exclusions
- Activity-role rule creation and removal
- Counter rule creation and removal

The dashboard and Discord commands change the same `guild_settings` record. Changes are immediately visible to both interfaces.

### Workspace: SQL Lab

SQL Lab is disabled by default. Setting `DASHBOARD_SQL_ENABLED=true` exposes a powerful read-only workspace to every authenticated dashboard session. Enable it only when explicitly required.

Allowed starting keywords:

- `SELECT`
- `WITH`
- `EXPLAIN`

Rejected content includes:

- Multiple statements or semicolons within the query
- SQL comments
- `INSERT`, `UPDATE`, `DELETE`, or `REPLACE`
- Schema changes
- Transactions
- `PRAGMA`, `ATTACH`, `VACUUM`, and similar administrative operations

At most 250 rows are returned. See [SQL Lab](#sql-lab) for examples.

### Dashboard response security

Dashboard responses include:

- A restrictive Content Security Policy
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Cache-Control: no-store`
- Cross-origin opener/resource restrictions
- Browser feature restrictions

Administrative command and dashboard actions are recorded in `audit_events`. The dashboard also rate-limits requests and refuses non-loopback binding unless `DASHBOARD_ALLOW_REMOTE=true`.

The dashboard uses a shared token, not Discord OAuth. Anyone with the token can inspect every dashboard-allowed guild and use all dashboard controls. Use `DASHBOARD_GUILD_IDS` to narrow that set.

## What each statistic means

### Date ranges

Pulseboard stores dates as `YYYY-MM-DD` in UTC. A 7-day query means the current UTC day plus the preceding six UTC days.

### Messages

One increment is recorded for each guild `MessageCreate` event when:

- The author is not a bot
- The message was not sent by a webhook
- The channel, member, and member roles are not excluded

Message edits and deletions do not alter counts. Ordinary activity collection
does not store message content. Optional content discovery, AI queues, and
member-review evidence may retain redacted AES-256-GCM ciphertext briefly as
described under [Message event](#message-event).

### Active members

In the dashboard's selected period, an active member is a user ID with at least one recorded member-linked activity represented by the selected summary. The exact visual depends on the dashboard aggregation being rendered.

### Voice time

Voice time is accumulated from a user's presence in a Discord voice channel. It is:

- Stored as rounded seconds
- Attributed to the voice channel
- Attributed to the member
- Added to the UTC day on which the session segment is flushed or ended

An uninterrupted session crossing midnight can therefore place up to the current flush interval on the later day. It is not a billing-grade duration system.

### Presence

Presence time is the sum of tracked member-seconds for statuses such as:

- `online`
- `idle`
- `dnd`
- `offline`

This is aggregate person-time, not wall-clock time. For example, ten people online for one hour produce ten hours of online presence.

Presence tracking depends on the Presence Intent and on the presence data Discord makes available.

### Named activities

Activity tracking records the activity name Discord reports, such as a game or application. It:

- Excludes custom status activities
- Deduplicates activity names within one presence
- Tracks at most five distinct activities per presence session
- Stores aggregate and per-member seconds

Activity names are user/platform-provided labels, not a normalized game catalog.

### Joins, leaves, and member count

- A non-bot `GuildMemberAdd` increments joins.
- A non-bot `GuildMemberRemove` increments leaves.
- Member-count snapshots are recorded at startup and after member add/remove events.
- The displayed member count is the latest non-null snapshot in the selected range.

### Member profile

`guild_members` tracks:

- `first_seen` — normally the member's Discord server join time observed during sync
- `last_message_at` — timestamp of the last recorded message
- `message_count` — lifetime recorded message count
- `left_at` — most recently observed departure time
- `current_roles_json` — current observed role IDs

When a departed member rejoins or is observed again, synchronization clears `left_at`.

### Channel breadth

`member_channels` contains one row for every channel in which the member has a recorded message, including:

- First recorded post time
- Last recorded post time
- Lifetime recorded message count in that channel

### Role history

Role history is inferred by comparing the previously stored role list with the newly observed role list during:

- Startup member synchronization
- Member join
- Guild member update

The first observation can only establish that a role was present at that time; it cannot recover its original grant time. The `source` column records the observation source.

## How data collection works

### Event flow

```mermaid
flowchart LR
    D["Discord Gateway"] --> E["Event handlers"]
    E --> F["Exclusion check"]
    F --> S["SQLite store"]
    S --> Q["Summaries and exports"]
    Q --> C["Discord commands"]
    Q --> W["Web dashboard"]
    S --> A["Roles, counters, backups"]
```

### Message event

For every accepted message:

1. Increment `daily_metrics.messages`.
2. Upsert and increment `daily_user_metrics.messages`.
3. Upsert and increment `daily_channel_metrics.messages`.
4. Upsert `guild_members`, update `last_message_at`, and increment lifetime `message_count`.
5. Upsert `member_channels`, update last-post time, and increment its count.
6. Commit the entire operation in one SQLite transaction.

When content analysis is enabled, the same accepted message is also normalized
and checked against enabled topic phrases. Pulseboard records sentiment and
issue-state aggregates in `daily_content_metrics`. The heuristic path does not
store the message body. Analysis results include an analyzer version,
best-effort language classification, and bounded confidence scores. The
aggregate and encrypted-queue rows retain the analyzer version used.

Member profiles receive one aggregate content row per active UTC day. The row
contains analyzed/classified counts, sentiment, configured topics,
questions/issues/resolutions, and profanity, FUD-like, spam, and scam phrase
matches. The dashboard requires at least 10 analyzed messages before showing
member-level interpretations. Signals are review aids, not moderation findings.
Classifier v4 adds crypto-aware sentiment and contextual scam, rug, liquidity,
insolvency, security, and manipulation language. Bare market vocabulary does
not become a FUD signal, and negated or educational uses are excluded. See the
complete maintained list in [`CRYPTO-LEXICON.md`](./CRYPTO-LEXICON.md).

When `CONTENT_REVIEW_ENABLED=true`, positive, negative, or review-flagged
messages also produce a redacted AES-256-GCM encrypted evidence row. The
administrator-only member panel decrypts these rows only after its collapsed
review section is opened. It displays the excerpt, channel, timestamp,
sentiment score, and matching local rules. Access is rate-limited and written
to the audit log. Rows expire after 24 hours by default and are excluded from
backups.

The homepage **Members requiring review** queue uses aggregate member counters
only. It prioritizes scam solicitation, contextual FUD-like language, spam,
repeated profanity, and strongly negative patterns. The queue never takes a
moderation action or labels a member as dangerous.

The local pass also records privacy-safe conversation-health signals. Explicit
Discord replies resolve tracked questions and produce first-response timing.
Reaction additions, distinct contributor hashes, repeated-message hashes, and
repeated-domain hashes are aggregated without retaining plaintext content,
domains, or reversible author identifiers in conversation-health tables.
Historical messages from before reply tracking are excluded from
unanswered-question coverage.

After each completed UTC day, Pulseboard compares topic share, negative
sentiment, issues, and questions with trailing 7-day and 30-day baselines.
Trend cards use a robust z-score plus minimum volume, contributor breadth,
channel spread, persistence, and confidence checks. They need at least three
prior analyzed days to warm up and become more stable after a full week.

When local discovery is enabled, unmatched redacted excerpts are encrypted
until the daily job. The job decrypts them only in memory, groups short
messages by Discord channel or thread and time window, extracts supported
unigrams/bigrams/trigrams, and applies deterministic TF-IDF plus NMF. A cluster
is stored only when it passes document and distinct-contributor thresholds.
Pulseboard retains the derived label, keywords, counts, history, and confidence,
then deletes successfully processed excerpts. It stores no representative
message text.

If AI enrichment is ready, high-signal messages plus a deterministic sample of
neutral messages are redacted, encrypted with AES-256-GCM, and inserted into
`content_analysis_queue`. The daily job decrypts at most
`CONTENT_AI_SAMPLE_LIMIT` excerpts in memory while enforcing
`CONTENT_AI_MAX_INPUT_CHARACTERS`, requests one structured summary, stores the
returned JSON, and removes processed queue rows. The weekly job uses aggregates
and the seven daily summaries, not another batch of message text.

### Voice sessions

Voice sessions are stored in memory in a map keyed by:

```text
<guild_id>:<user_id>
```

When a voice state changes:

1. End and record the previous tracked session, if any.
2. Remove it from memory.
3. Ignore the new state if the member left voice, is a bot, or is excluded.
4. Otherwise start a new session with guild, user, channel, and timestamp.

Every five minutes, active sessions are recorded up to the current time and their start timestamps are reset. A clean shutdown performs a final flush.

An unexpected process or machine failure can lose up to approximately five minutes of active voice duration.

### Presence and activity sessions

Presence sessions use the same in-memory key strategy. Each session stores:

- Guild ID
- User ID
- Current Discord status
- Up to five unique non-custom activity names
- Start timestamp

On a presence change, the previous session is recorded and a new eligible session begins. Sessions are also flushed every five minutes and on clean shutdown.

An unexpected failure can lose up to approximately five minutes of active presence/activity duration.

### Member synchronization

After Discord reports the client ready, Pulseboard fetches the guild member list. For every non-bot member it synchronizes:

- Discord join timestamp
- Current role IDs, excluding the guild's `@everyone` role
- Active/left state
- Role-history changes

Member synchronization requires the Server Members Intent.

### Transactions and concurrency

Multi-table writes use `BEGIN IMMEDIATE`, then `COMMIT` or `ROLLBACK`. SQLite is configured with:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
```

The current design assumes one bot process and one in-process dashboard share one `DatabaseSync` connection. Do not horizontally scale this implementation without redesigning session ownership and database access.

## Filters, activity roles, and counters

### Tracking filters

The settings record contains:

```json
{
  "excludedChannels": [],
  "excludedMembers": [],
  "excludedRoles": []
}
```

An event is excluded when any configured criterion matches:

- Its channel is excluded
- Its member is excluded
- Any of the member's current roles is excluded

Filters affect only future event collection. They do not erase or rewrite existing data. Use `/forgetme` for the implemented member-level deletion behavior.

Message and voice collection have channel context. Presence/activity collection has member and role context but no channel context.

### Activity roles

An activity-role rule has this shape:

```json
{
  "roleId": "123456789012345678",
  "metric": "messages",
  "threshold": 50,
  "days": 7
}
```

Every ten minutes Pulseboard:

1. Fetches guild members.
2. Produces a summary for the rule's range.
3. Interprets a message threshold as messages.
4. Interprets a voice threshold as minutes and converts it to seconds.
5. Adds the role when a non-bot member qualifies.
6. Removes the role when the member no longer qualifies.

Rules are bidirectional. Falling below the threshold causes role removal.

Requirements:

- The bot needs Manage Roles.
- The target role must be below the bot's highest role.
- The target role must be editable by the bot.

### Channel-name counters

A counter rule has this shape:

```json
{
  "channelId": "123456789012345678",
  "template": "Members: {members} | Today: {messages}"
}
```

Supported placeholders:

| Placeholder | Value |
| --- | --- |
| `{members}` | Current Discord guild member count |
| `{messages}` | Messages recorded in the current UTC day |
| `{voice}` | Voice minutes recorded in the current UTC day, rounded |
| `{online}` | Cached presences whose status is not offline |

Counter names are truncated to Discord's 100-character channel-name limit. The bot skips an update when the computed name already matches.

Requirements:

- The bot needs Manage Channels.
- The channel must be manageable by the bot.
- Discord rate limits still apply.

## Database design

### Location and ownership

The default database is:

```text
data/pulseboard.sqlite
```

When WAL mode is active, SQLite may create:

```text
data/pulseboard.sqlite-wal
data/pulseboard.sqlite-shm
```

These are normal live-database files. Stop the bot before manually copying or replacing the database. Prefer the built-in backup files for restoration.

### Entity relationships

```mermaid
erDiagram
    GUILD_SETTINGS {
        text guild_id PK
        text settings_json
        text updated_at
    }
    DAILY_METRICS {
        text guild_id PK
        text metric_date PK
        integer messages
        integer joins
        integer leaves
        integer voice_seconds
        integer member_count
        text statuses_json
        text activities_json
    }
    DAILY_USER_METRICS {
        text guild_id PK
        text metric_date PK
        text user_id PK
        integer messages
        integer voice_seconds
        text activities_json
    }
    DAILY_USER_HOURLY_METRICS {
        text guild_id PK
        text metric_date PK
        text user_id PK
        integer hour_utc PK
        integer messages
        integer voice_seconds
    }
    DAILY_MEMBER_CONTENT_METRICS {
        text guild_id PK
        text metric_date PK
        text user_id PK
        integer analyzed_messages
        integer positive_messages
        integer negative_messages
        integer profanity_messages
        integer fud_messages
        text topics_json
    }
    DAILY_CHANNEL_METRICS {
        text guild_id PK
        text metric_date PK
        text channel_id PK
        integer messages
        integer voice_seconds
    }
    GUILD_MEMBERS {
        text guild_id PK
        text user_id PK
        text first_seen
        text last_message_at
        integer message_count
        text left_at
        text current_roles_json
    }
    MEMBER_CHANNELS {
        text guild_id PK
        text user_id PK
        text channel_id PK
        text first_posted_at
        text last_posted_at
        integer message_count
    }
    ROLE_HISTORY {
        integer id PK
        text guild_id
        text user_id
        text role_id
        text granted_at
        text removed_at
        text source
    }
    TOPIC_DEFINITIONS {
        text guild_id PK
        text topic_key PK
        text label
        text terms_json
        integer enabled
    }
    DAILY_CONTENT_METRICS {
        text guild_id PK
        text metric_date PK
        text channel_id PK
        text topic_key PK
        integer messages
        integer negative_messages
        integer issue_messages
        real sentiment_score
    }
    GUILD_MEMBERS ||--o{ MEMBER_CHANNELS : has
    GUILD_MEMBERS ||--o{ ROLE_HISTORY : has
    GUILD_MEMBERS ||--o{ DAILY_USER_HOURLY_METRICS : aggregates
    GUILD_MEMBERS ||--o{ DAILY_MEMBER_CONTENT_METRICS : summarizes
    TOPIC_DEFINITIONS ||--o{ DAILY_CONTENT_METRICS : classifies
```

Discord guild, user, channel, and role IDs are stored as text to avoid JavaScript and database integer precision problems.

### Table reference

#### `schema_migrations`

| Column | Type | Meaning |
| --- | --- | --- |
| `version` | INTEGER primary key | Applied schema version |
| `applied_at` | TEXT | ISO timestamp |

The current implementation records migration version `14`. A fresh database
applies versions 1–14 automatically; an older Pulseboard database receives only
the missing migrations when opened.

#### `guild_settings`

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT primary key | Discord server ID |
| `settings_json` | TEXT | Per-server settings object |
| `updated_at` | TEXT | Last settings update |

Default settings:

```json
{
  "lookback": 7,
  "excludedChannels": [],
  "excludedMembers": [],
  "excludedRoles": [],
  "statroles": [],
  "counters": [],
  "engagement": {
    "announcementChannelIds": [],
    "trackScheduledEvents": true
  },
  "kpis": {
    "activationWindowDays": 7,
    "meaningfulMinActiveDays": 2,
    "meaningfulMinMessages": 5,
    "meaningfulMinVoiceMinutes": 15,
    "activeWindowDays": 7,
    "atRiskAfterDays": 14,
    "churnedAfterDays": 30,
    "alertDropPercent": 20
  },
  "analytics": {
    "forecastDays": 14,
    "benchmarkDays": 28,
    "onboardingRoleId": "",
    "alertChannelId": "",
    "alertCooldownHours": 24,
    "customMetrics": [],
    "customEvents": [],
    "alertRules": [],
    "dashboards": [
      {
        "id": "executive",
        "name": "Executive overview",
        "widgets": [
          { "id": "active_members", "size": "small" },
          { "id": "messages", "size": "small" },
          { "id": "voice", "size": "small" },
          { "id": "growth", "size": "small" },
          { "id": "activity_chart", "size": "wide" },
          { "id": "activation", "size": "small" },
          { "id": "retention", "size": "small" },
          { "id": "lifecycle", "size": "wide" },
          { "id": "channels", "size": "medium" },
          { "id": "alerts", "size": "medium" }
        ]
      }
    ]
  }
}
```

#### `daily_metrics`

Primary key: `(guild_id, metric_date)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `metric_date` | TEXT | UTC `YYYY-MM-DD` |
| `messages` | INTEGER | Accepted server messages |
| `joins` | INTEGER | Non-bot joins |
| `leaves` | INTEGER | Non-bot leaves |
| `voice_seconds` | INTEGER | Aggregate voice seconds |
| `member_count` | INTEGER nullable | Latest snapshot recorded that day |
| `statuses_json` | TEXT | Map of status to aggregate seconds |
| `activities_json` | TEXT | Map of activity name to aggregate seconds |

#### `daily_user_metrics`

Primary key: `(guild_id, metric_date, user_id)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `metric_date` | TEXT | UTC day |
| `user_id` | TEXT | Discord user ID |
| `messages` | INTEGER | User messages that day |
| `voice_seconds` | INTEGER | User voice seconds that day |
| `activities_json` | TEXT | User activity-name seconds that day |

#### `daily_user_hourly_metrics`

Primary key: `(guild_id, metric_date, user_id, hour_utc)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `metric_date` | TEXT | UTC day |
| `user_id` | TEXT | Discord user ID |
| `hour_utc` | INTEGER | UTC hour from 0 through 23 |
| `messages` | INTEGER | User messages recorded in that hour |
| `voice_seconds` | INTEGER | Voice seconds flushed in that hour |

This privacy-safe table supports per-member time-of-day analysis without
retaining message text or raw activity events. It follows metric retention and
is removed by `/forgetme`.

#### `daily_member_content_metrics`

Primary key: `(guild_id, metric_date, user_id)`. Each row contains daily
analyzed/classified message counts, sentiment counts and score,
questions/issues/resolutions, profanity/FUD-like/spam/scam match counts,
configured topic counts as JSON, and the latest contributing analyzer version.
It stores no message text, follows metric retention, and is deleted by
`/forgetme`.

#### `daily_channel_metrics`

Primary key: `(guild_id, metric_date, channel_id)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `metric_date` | TEXT | UTC day |
| `channel_id` | TEXT | Discord channel ID |
| `messages` | INTEGER | Channel messages that day |
| `voice_seconds` | INTEGER | Voice time attributed to the channel that day |

#### `guild_members`

Primary key: `(guild_id, user_id)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `user_id` | TEXT | User ID |
| `first_seen` | TEXT nullable | Observed Discord join timestamp |
| `last_message_at` | TEXT nullable | Latest accepted message timestamp |
| `message_count` | INTEGER | Lifetime accepted messages |
| `left_at` | TEXT nullable | Last observed departure |
| `current_roles_json` | TEXT | Current observed role IDs |
| `created_at` | TEXT | Record creation timestamp |
| `updated_at` | TEXT | Record update timestamp |

#### `member_channels`

Primary key: `(guild_id, user_id, channel_id)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `user_id` | TEXT | User ID |
| `channel_id` | TEXT | Channel ID |
| `first_posted_at` | TEXT | First accepted message timestamp |
| `last_posted_at` | TEXT | Latest accepted message timestamp |
| `message_count` | INTEGER | Lifetime accepted messages in this channel |

Rows cascade-delete when the corresponding `guild_members` row is deleted.

#### `role_history`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | INTEGER primary key | Local role-history record ID |
| `guild_id` | TEXT | Server ID |
| `user_id` | TEXT | User ID |
| `role_id` | TEXT | Discord role ID |
| `granted_at` | TEXT | Time Pulseboard first observed the grant |
| `removed_at` | TEXT nullable | Time Pulseboard observed removal |
| `source` | TEXT | Observation source such as `startup_sync` |

Rows cascade-delete when the corresponding member profile is deleted.

#### `store_metadata`

| Column | Type | Meaning |
| --- | --- | --- |
| `metadata_key` | TEXT primary key | Internal marker name |
| `metadata_value` | TEXT | Marker value |

The `legacy_json_imported` marker prevents duplicate JSON imports.

#### `audit_events`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | INTEGER primary key | Local audit event ID |
| `guild_id` | TEXT | Server affected |
| `actor_id` | TEXT | Discord user ID or `dashboard-session` |
| `action` | TEXT | Administrative command or dashboard action |
| `target_type` | TEXT nullable | Command, channel, role, member, or setting |
| `target_id` | TEXT nullable | Affected target |
| `details_json` | TEXT | Non-secret structured context |
| `created_at` | TEXT | ISO timestamp |

Audit events default to 365-day retention.

#### `weekly_kpi_snapshots`

Primary key: `(guild_id, week_start)`.

| Column | Type | Meaning |
| --- | --- | --- |
| `guild_id` | TEXT | Server ID |
| `week_start` | TEXT | ISO-week Monday in UTC |
| `week_end` | TEXT | ISO-week Sunday in UTC |
| `snapshot_json` | TEXT | Aggregate KPI report without member IDs |
| `created_at` | TEXT | Archive timestamp |

Snapshots use insert-only semantics. Later activity or definition changes do not
rewrite an archived week.

#### `daily_kpi_snapshots`

Primary key: `(guild_id, snapshot_date)`. Each row contains the aggregate
30-day KPI report as of the end of the previous UTC day. These snapshots are
privacy-safe, omit member IDs, and use the same insert-only behavior as weekly
reports.

#### Content intelligence tables

- `topic_definitions` stores per-server topic keys, labels, enabled state, and
  JSON phrase lists.
- `daily_content_metrics` stores aggregate sentiment and issue-state counters by
  UTC day, channel, and topic. The reserved `__all__` topic contains overall
  counts. Rows retain the latest analyzer version contributing to the aggregate.
- `daily_content_health` stores coverage, spam/scam, repetition, and reaction
  aggregates by UTC day and channel.
- `daily_member_content_metrics` stores one aggregate row per member and UTC
  day for thresholded profile insights. It contains no message text and follows
  metric retention and `/forgetme`.
- `content_topic_contributors` stores per-day hashes used only to count
  distinct contributors by topic.
- `content_question_tracker` temporarily links hashed question message IDs to
  hashed authors until the first explicit reply or retention expiry.
- `content_response_times` stores identifier-free first-response durations.
- `content_message_fingerprints`, `content_domain_occurrences`, and
  `content_reacted_messages` support local repetition and reaction counts using
  hashes rather than plaintext content or domains.
- `content_trend_cards` stores identifier-free daily trend evidence, baselines,
  direction, severity, and confidence.
- `content_discovery_runs` records identifier-free local discovery run metadata,
  including input and grouped-document counts.
- `content_emerging_topics` stores supported cluster labels, keywords, counts,
  confidence, and history without excerpts or identifiers.
- `content_analysis_queue` stores temporary encrypted and redacted excerpts,
  hashed message and author identifiers, analyzer version, and no plain author
  IDs. Rows have an explicit expiry and are excluded from backups. The author
  hash lets `/forgetme` remove a member's queued excerpts immediately.
- `content_member_review_evidence` stores opt-in, redacted, encrypted excerpts
  for administrator-requested explanation. It includes the member and channel
  IDs, derived local-rule evidence, an explicit 1–72-hour expiry, and no plain
  message ID. It is deleted by `/forgetme`, expiry pruning, and backup
  sanitization.
- `daily_content_summaries` stores one structured heuristic or AI report per UTC
  day.
- `weekly_content_summaries` stores rolling Friday reports and their optional
  Discord publication timestamp.

#### Engagement tables

- `announcement_posts` stores tracked message, channel, and publication
  timestamps without message content.
- `announcement_reactions` stores current per-post reaction state using hashed
  member IDs and normalized emoji keys.
- `announcement_reaction_events` stores deduplicated add/remove changes for
  daily trends.
- `scheduled_events` stores Discord event metadata and the latest subscriber
  count snapshot.
- `scheduled_event_interest` stores current subscription state with hashed
  member IDs.
- `scheduled_event_interest_events` stores subscription and unsubscription
  changes for daily trends.

Engagement event history and old announcement posts follow
`METRIC_RETENTION_DAYS`; active/upcoming scheduled events remain available.
`/forgetme` removes the requesting member's reaction and event-interest hashes.

### Indexes

The implementation creates:

```sql
CREATE INDEX idx_members_last_message
  ON guild_members(guild_id, last_message_at);

CREATE INDEX idx_role_history_member
  ON role_history(guild_id, user_id, role_id, granted_at);

CREATE INDEX idx_daily_user_range
  ON daily_user_metrics(guild_id, metric_date, user_id);

CREATE INDEX idx_daily_channel_range
  ON daily_channel_metrics(guild_id, metric_date, channel_id);

CREATE INDEX idx_audit_events_guild_time
  ON audit_events(guild_id, created_at);
```

### Summary model

The store's `summary(guildId, days)` method returns:

```js
{
  messages: 0,
  joins: 0,
  leaves: 0,
  users: {},          // userId -> message count
  channels: {},       // channelId -> message count
  voiceSeconds: 0,
  voiceUsers: {},     // userId -> seconds
  voiceChannels: {},  // channelId -> seconds
  statuses: {},       // status -> seconds
  activities: {},     // activity name -> seconds
  activityUsers: {},  // userId -> { activity name -> seconds }
  memberCount: null
}
```

`dailySeries(guildId, days)` returns the same dimensions for every requested date and inserts zero-filled records for dates with no data.

## SQL Lab

SQL Lab is an opt-in tool for questions the preset dashboard controls cannot express. It remains unavailable unless `DASHBOARD_SQL_ENABLED=true`. Table and column names are documented above.

The SQL endpoint does not automatically inject a guild condition. Every query should explicitly filter by `guild_id` to avoid mixing connected servers.

### Daily server totals

```sql
SELECT
  metric_date,
  messages,
  ROUND(voice_seconds / 3600.0, 2) AS voice_hours,
  joins,
  leaves,
  member_count
FROM daily_metrics
WHERE guild_id = 'YOUR_GUILD_ID'
ORDER BY metric_date DESC
LIMIT 30
```

### Most active members in the last 30 recorded dates

```sql
SELECT
  user_id,
  SUM(messages) AS messages,
  ROUND(SUM(voice_seconds) / 3600.0, 2) AS voice_hours
FROM daily_user_metrics
WHERE guild_id = 'YOUR_GUILD_ID'
  AND metric_date >= date('now', '-29 days')
GROUP BY user_id
ORDER BY messages DESC
LIMIT 50
```

### Members with no recent message

```sql
SELECT
  user_id,
  first_seen,
  last_message_at,
  message_count,
  left_at
FROM guild_members
WHERE guild_id = 'YOUR_GUILD_ID'
  AND left_at IS NULL
  AND (
    last_message_at IS NULL
    OR last_message_at < datetime('now', '-30 days')
  )
ORDER BY last_message_at
```

### Members active in many channels

```sql
SELECT
  user_id,
  COUNT(*) AS channel_count,
  SUM(message_count) AS messages
FROM member_channels
WHERE guild_id = 'YOUR_GUILD_ID'
GROUP BY user_id
ORDER BY channel_count DESC, messages DESC
LIMIT 100
```

### Top channels

```sql
SELECT
  channel_id,
  SUM(messages) AS messages,
  ROUND(SUM(voice_seconds) / 3600.0, 2) AS voice_hours
FROM daily_channel_metrics
WHERE guild_id = 'YOUR_GUILD_ID'
  AND metric_date >= date('now', '-6 days')
GROUP BY channel_id
ORDER BY messages DESC
LIMIT 25
```

### Current role membership from stored profiles

SQLite's JSON extension can expand the stored role array:

```sql
SELECT
  gm.user_id,
  roles.value AS role_id
FROM guild_members AS gm,
     json_each(gm.current_roles_json) AS roles
WHERE gm.guild_id = 'YOUR_GUILD_ID'
ORDER BY roles.value, gm.user_id
```

### Role history

```sql
SELECT
  user_id,
  role_id,
  granted_at,
  removed_at,
  source
FROM role_history
WHERE guild_id = 'YOUR_GUILD_ID'
ORDER BY granted_at DESC
LIMIT 250
```

### Important SQL behavior

- Results contain raw Discord IDs unless the dashboard resolves them elsewhere.
- The server returns at most 250 rows.
- A response with exactly 250 rows reports `truncated: true`; add tighter filters or aggregation.
- BigInt values are converted to strings for JSON compatibility.
- SQL Lab is read-only by application validation, but it exposes all stored analytics to anyone holding the dashboard token.
- The validator is intentionally restrictive and rejects semicolons and comments.

## Exports and dashboard HTTP interface

All routes except login require the dashboard cookie or Bearer token.

### Page routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/login` | Login form |
| `POST` | `/login` | Form login |
| `POST` | `/logout` | Destroy the dashboard session |
| `GET` | `/?guild=<id>&view=overview&days=1` | Daily command center and crisis overview |
| `GET` | `/?guild=<id>&view=kpis&days=30` | Community KPI workspace |
| `GET` | `/?guild=<id>&view=content&days=7` | Topic and sentiment workspace |
| `GET` | `/?guild=<id>&view=engagement&days=30` | Announcement and scheduled-event engagement |
| `GET` | `/?guild=<id>&view=agent&days=30` | Dify-backed aggregate analytics agent |
| `GET` | `/?guild=<id>&view=boards&board=executive` | Saved dashboard workspace |
| `GET` | `/?guild=<id>&view=explore&from=2026-07-01&to=2026-07-31` | Filter and drill-down workspace |
| `GET` | `/?guild=<id>&view=members` | Member explorer |
| `GET` | `/?guild=<id>&view=member&member=<user-id>&days=30` | Individual member analytics |
| `GET` | `/?guild=<id>&view=audiences` | Goal-aware member Audience Builder |
| `GET` | `/?guild=<id>&view=controls` | Analytics and server settings |
| `GET` | `/?guild=<id>&view=sql` | SQL Lab when explicitly enabled |
| `POST` | `/action` | Change server settings |

### Export and query routes

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/guild/:id/members.csv` | Filtered member-table CSV |
| `GET` | `/api/guild/:id/audience.csv` | Goal-shaped filtered member cohort CSV |
| `GET` | `/api/guild/:id/audience.json` | Goal-shaped criteria and member cohort JSON |
| `GET` | `/api/guild/:id/stats.csv?days=7` | Daily aggregate CSV |
| `GET` | `/api/guild/:id/stats.json?days=7` | Full summary and daily JSON |
| `GET` | `/api/guild/:id/kpis.json?days=30` | KPI report JSON |
| `GET` | `/api/guild/:id/content.json?days=7` | Topic metrics plus daily and weekly summaries |
| `GET` | `/api/guild/:id/engagement.json?days=30` | Announcement reaction and scheduled-event engagement JSON |
| `GET` | `/api/guild/:id/board/:board.json?days=30` | Aggregate saved-dashboard JSON |
| `GET` | `/api/guild/:id/board/:board.csv?days=30` | Spreadsheet-safe saved-dashboard CSV |
| `GET` | `/api/guild/:id/kpi-members.csv?segment=atRisk` | Lifecycle-segment member CSV |
| `GET` | `/api/guild/:id/weekly.json` | Up to 52 archived weekly reports |
| `GET` | `/api/guild/:id/weekly/:week-start.json` | One immutable weekly report |
| `GET` | `/api/guild/:id/daily-kpis.json?limit=90` | Historical daily KPI snapshots |
| `GET` | `/api/guild/:id/daily-kpis/:date.json` | One immutable daily KPI snapshot |
| `GET` | `/api/guild/:id/member/:userId/review-evidence` | On-demand decrypted, audited, short-lived member evidence |
| `POST` | `/api/guild/:id/agent?days=30` | Authenticated Dify SSE chat proxy |
| `POST` | `/api/guild/:id/agent/stop` | Stop an active Dify generation |
| `POST` | `/api/guild/:id/sql` | Read-only SQL result JSON when explicitly enabled |

SQL request:

```json
{
  "sql": "SELECT * FROM daily_metrics LIMIT 10"
}
```

SQL response:

```json
{
  "columns": ["guild_id", "metric_date", "messages"],
  "rows": [
    {
      "guild_id": "123456789012345678",
      "metric_date": "2026-07-23",
      "messages": 42
    }
  ],
  "truncated": false,
  "limit": 250
}
```

### Settings actions

`POST /action` accepts form-encoded data with a `guild` field and one of:

- `action=lookback`
- `action=filter_add`
- `action=filter_remove`
- `action=statrole_set`
- `action=statrole_remove`
- `action=counter_set`
- `action=counter_remove`
- `action=engagement_settings`
- `action=kpi_settings`
- `action=topic_upsert`
- `action=topic_toggle`

The dashboard validates that the selected guild is currently connected. It also clamps lookback and statrole day ranges to 1–365.

### JSON export contract

The store exports:

```json
{
  "schema_version": 4,
  "generatedAt": "2026-07-23T12:34:56.789Z",
  "guildId": "123456789012345678",
  "days": 7,
  "summary": {},
  "daily": [],
  "kpis": {},
  "content": {},
  "engagement": {}
}
```

The `summary` and each `daily` object follow the data shapes described in [Summary model](#summary-model).

## Source-code architecture

```text
pulseboard/
├── .env.example
├── .gitignore
├── .dockerignore
├── CLAUDE.md                    # Guidance for AI coding agents
├── Dockerfile
├── LICENSE
├── README.md
├── SECURITY.md
├── package.json
├── package-lock.json
├── docs/
│   ├── REFERENCE.md             # This manual
│   ├── SECURITY-OPERATIONS.md   # Threat model, credentials, incident response
│   ├── PUBLIC-SERVER-CHECKLIST.md
│   └── CRYPTO-LEXICON.md        # Crypto vocabulary used by the classifier
├── data/                       # Runtime data; not application source
├── scripts/
│   ├── capacity-check.js        # Synthetic 10,000-member capacity validation
│   └── dify-content-check.js    # End-to-end scheduled Dify Workflow validation
├── src/
│   ├── analytics-alerts.js      # Scheduled custom analytics alert delivery
│   ├── audience-query.js        # Goal models, cohort validation, and presets
│   ├── commands.js             # Slash-command definitions
│   ├── content-analysis.js     # Local topic, sentiment, redaction, and encryption helpers
│   ├── content-discovery.js    # Local TF-IDF/NMF emerging-topic discovery
│   ├── content-evaluation.js   # Privacy-safe classifier evaluation and timing
│   ├── content-reports.js      # Daily/weekly heuristic and optional AI report pipeline
│   ├── content-trends.js       # Robust local trend scoring and evidence cards
│   ├── dashboard-analytics.js   # Boards, ranges, metrics, events, projections, and alerts
│   ├── dashboard-ui.js         # HTML/CSS UI and member CSV
│   ├── dashboard.js            # Authenticated HTTP server and routes
│   ├── deploy-commands.js       # Discord REST command registration
│   ├── dify.js                  # Dashboard agent and scheduled Workflow Dify clients
│   ├── engagement.js            # Engagement settings and Discord normalization helpers
│   ├── index.js                 # Runtime composition and event listeners
│   ├── interactions.js          # Slash-command behavior
│   ├── kpis.js                  # KPI definitions and pure calculations
│   ├── presentation.js          # Duration, SVG chart, and CSV helpers
│   ├── readiness-check.js       # Local runtime, secret, and Dify connectivity checks
│   ├── security.js              # Role authorization, secret checks, and rate limits
│   ├── services.js              # Sessions, activity roles, and counters
│   ├── sqlite-store.js          # Current SQLite repository
│   └── store.js                 # Legacy JSON store plus shared helpers
└── test/
    ├── audience-query.test.js
    ├── content-analysis.test.js
    ├── content-discovery.test.js
    ├── content-evaluation.test.js
    ├── content-reports.test.js
    ├── content-trends.test.js
    ├── analytics-alerts.test.js
    ├── dashboard-analytics.test.js
    ├── dashboard.test.js
    ├── dify.test.js
    ├── kpis.test.js
    ├── presentation.test.js
    ├── security.test.js
    ├── sqlite-store.test.js
    └── store.test.js
```

### `src/index.js`

Composition root. Responsibilities:

- Environment validation
- Store initialization and backup scheduling
- Discord client creation
- Gateway event registration
- Member synchronization
- Dashboard startup
- Recurring service timers
- Graceful shutdown

Keep business logic out of this file where possible.

### `src/commands.js`

Defines the 18 slash commands using `SlashCommandBuilder`. It exports:

- `commandBuilders`
- JSON `commandData`
- `adminPermission`

Restricted commands receive default Discord Administrator permissions. Runtime authorization separately requires Administrator or a configured Pulseboard role, enforces optional command-channel restrictions, rate-limits calls, and makes statistic responses ephemeral. Privacy commands are also restricted unless `BOT_PUBLIC_PRIVACY_COMMANDS=true`.

### `src/deploy-commands.js`

Loads the environment, builds a Discord REST client, and replaces either guild or global commands. This is a one-shot deployment process, not part of the running bot.

### `src/interactions.js`

Receives `ChatInputCommandInteraction`, dispatches by command name, reads server settings, produces summaries, resolves Discord names, creates embeds/files, enforces administrative behavior, changes settings, and implements member privacy removal.

Every command is guild-oriented. Statistic and administrative responses are private/ephemeral. `/statsinfo` and `/forgetme` can be made public explicitly for privacy self-service.

### `src/services.js`

Owns:

- In-memory voice session map
- In-memory presence session map
- Voice and presence transitions
- Five-minute session flush
- Statrole evaluation
- Counter-name rendering and updates

It intentionally stores no global database connection; callers pass the store into service functions.

### `src/sqlite-store.js`

Owns persistence and aggregation:

- Schema creation
- Legacy JSON import
- Settings
- Exclusion checks
- Member and role synchronization
- Event writes
- Activity, engagement, content, and KPI reports
- Member deletion
- Exports
- Read-only SQL
- SQLite backup

Public write methods are asynchronous for a consistent service interface even though `DatabaseSync` performs synchronous SQLite calls.

### Content-intelligence modules

- `src/content-analysis.js` owns classifier v4, built-in topic definitions,
  crypto-context rules, negation/educational exclusions, redaction, hashing,
  sampling, and AES-256-GCM helpers.
- `src/content-reports.js` composes configuration, live message analysis,
  encrypted queues and evidence, provider selection, validated Dify/OpenAI
  summaries, daily/weekly reports, and scheduled jobs.
- `src/dify.js` owns separate server-side clients for the conversational
  dashboard app and the blocking scheduled content Workflow.
- `src/content-discovery.js` performs deterministic local TF-IDF/NMF clustering.
- `src/content-trends.js` creates robust aggregate trend cards.
- `src/content-evaluation.js` evaluates the classifier against synthetic
  fixtures without returning their message bodies.
- `CRYPTO-LEXICON.md` documents the maintained crypto vocabulary and contextual
  safety rules. The executable source of truth remains
  `src/content-analysis.js`.

### `src/store.js`

Contains the previous JSON-backed store and shared helpers:

- `DEFAULT_SETTINGS`
- UTC date bucketing
- Included-day calculation

The running application uses `SqliteStatsStore`; the JSON store remains useful for compatibility tests and legacy-format understanding.

### `src/dashboard.js`

Owns:

- Login and token cookie
- Bearer authentication
- Security headers
- Request-body size limit
- Settings mutations
- CSV/JSON downloads
- SQL API
- Page routing

Request bodies are limited to 65,536 bytes.

### `src/dashboard-ui.js`

Generates the complete HTML interface and styles. It also implements member filtering, sorting, pagination, member CSV creation, and safe display escaping.

There is no frontend bundler and no client framework. Changes take effect after restarting Node and refreshing the browser.

### `src/presentation.js`

Provides:

- Human-readable duration formatting
- SVG daily chart generation
- Daily CSV generation

The SVG chart is generated as text and attached directly to Discord responses.

## Security and privacy

### Secret handling

- Keep `.env` out of Git.
- Never expose `DISCORD_TOKEN`.
- Use a different, random `DASHBOARD_TOKEN`.
- Rotate either token immediately if it is leaked.
- Do not put secrets in Docker images; inject them at runtime.

Reset the Discord bot token in the Developer Portal if it is exposed. Replace the local `.env` value and restart both deployment and runtime commands as needed.

### Dashboard exposure

The default `127.0.0.1` binding makes the dashboard accessible only from the bot computer. For remote access:

1. Keep the Node listener private.
2. Terminate HTTPS in a reverse proxy.
3. Forward only to `127.0.0.1:3000`.
4. Set `DASHBOARD_URL` to the HTTPS URL.
5. Keep `DASHBOARD_HOST=127.0.0.1` and `DASHBOARD_ALLOW_REMOTE=false`.
6. Set `DASHBOARD_SECURE_COOKIE=true`.
7. Restrict access further with a firewall, VPN, or proxy authentication when possible.

Set `DASHBOARD_ALLOW_REMOTE=true` only when Pulseboard itself must bind to a
non-loopback interface such as `0.0.0.0`; the Docker example requires this
inside its container. A normal host reverse proxy does not.

The shared dashboard token is effectively an administrator credential. There is no per-user dashboard authorization or guild-specific token. Administrative dashboard actions are written to the audit log, but the actor is represented as `dashboard-session` because shared-token authentication does not identify an individual.

### Stored personal data

The database can contain:

- Discord guild IDs
- Discord user IDs
- Discord channel IDs
- Discord role IDs
- Join, leave, message, and observation timestamps
- Per-member activity totals
- Per-member activity names
- Role membership history
- One-way member hashes for announcement reactions and scheduled-event interest

It does not contain ordinary stored message bodies or voice audio. With AI,
discovery, or member-review evidence enabled, it can contain encrypted,
redacted excerpts for at most the configured short retention period.
Administrators are responsible for informing members, selecting analyzed
channels, securing encryption and API keys, setting an appropriate retention
policy, securing backups, and following local privacy requirements.

### Data deletion behavior

`/forgetme` removes the user's linkable daily and persistent records, temporary
content rows, announcement-reaction hashes, and scheduled-event-interest
hashes. Server-level and channel-level aggregates remain. Because those
aggregates are not recalculated, they can still include activity that the
deleted member contributed, but they no longer identify that member.

### Tracking policy

Filters are checked at event time. Adding an exclusion does not clean historical data. Removing an exclusion resumes future tracking only.

## Backups, restore, and migration

### Automatic backups

At startup and every 24 hours, the application uses SQLite's backup API to write:

```text
data/backups/pulseboard-YYYY-MM-DD.sqlite
```

A second backup on the same UTC day targets the same filename. Temporary
`content_analysis_queue` and `content_member_review_evidence` rows are deleted
from the backup copy and the copy is vacuumed before delivery. Backups are not
automatically pruned, encrypted, uploaded, or verified off-machine.

### Manual backup

The safest manual approach is:

1. Stop Pulseboard cleanly.
2. Copy `data/pulseboard.sqlite` to a timestamped safe location.
3. Restart Pulseboard.

Alternatively, use one of the database files produced in `data/backups`, which is created through SQLite's consistent backup API.

### Restore

1. Stop the bot.
2. Copy the current `data/pulseboard.sqlite` somewhere safe.
3. Copy the chosen backup to the exact path configured by `DATABASE_FILE`.
4. Do not copy stale `-wal` or `-shm` files over the restored database.
5. Start the bot.
6. Run `/diagnose`.
7. Verify the dashboard and recent totals.

### Legacy JSON migration

Earlier project versions stored data in `data/stats.json`.

On first SQLite startup:

1. Pulseboard checks `store_metadata` for `legacy_json_imported`.
2. If absent, it reads the configured `STATS_FILE`.
3. It imports guild settings and daily aggregate dimensions.
4. It creates approximate persistent member records from available aggregate user data.
5. It records the import timestamp in `store_metadata`.
6. It leaves the JSON file untouched.

Imported message activity receives an approximate `last_message_at` of the end of its UTC day because the legacy data does not contain exact event timestamps. Historical `first_seen`, exact role history, and detailed channel posting timestamps cannot be reconstructed.

If the legacy file does not exist, import is skipped. A later file can still be imported as long as the metadata marker was never written.

Never delete the metadata marker and restart against a populated database unless duplicate/merged legacy data has been carefully considered.

## Testing

Run:

```sh
npm test
```

Run the content classifier baseline:

```sh
npm run evaluate:content
```

Run the synthetic 10,000-member capacity check:

```sh
npm run capacity:check
```

The capacity check creates a temporary SQLite database, syncs 10,000 synthetic
members, records 100,000 messages, 10,000 content-analysis events, and 10,000
encrypted review-evidence rows, then measures member, KPI, and crisis-queue
and two-period audience queries before deleting the database. Its defaults can
be raised with
`CAPACITY_MEMBERS`, `CAPACITY_MESSAGES`, and `CAPACITY_CONTENT_MESSAGES`. It
measures local processing capacity rather than Discord API latency or network
reliability.

The evaluation fixture contains synthetic Discord-style messages only. Its
report includes topic precision/recall/F1, sentiment and issue-state accuracy,
language accuracy, spam/scam flag precision/recall/F1, and processing latency
without returning message bodies.

The suite uses Node's built-in test runner and does not need a live Discord
server. The currently verified baseline is 75 passing tests.

Current coverage includes:

- Dashboard rendering and UI helpers
- SVG chart generation
- CSV generation
- Legacy JSON store behavior
- One-time JSON-to-SQLite import
- Persistent member, channel, and role history
- Activation, engagement, exact-day retention, cohorts, and lifecycle segmentation
- Immutable daily and weekly KPI snapshots
- KPI dashboard, settings, and export routes
- Member privacy deletion while preserving aggregates
- Read-only SQL acceptance and write-query rejection
- Versioned local content analysis and privacy-safe classifier evaluation
- Conversation-health, contributor, reply, reaction, repetition, and risk
  aggregates
- Announcement reaction state, daily changes, scheduled-event interest, and
  engagement exports
- Deterministic topic-share and health-rate trend detection
- Local TF-IDF/NMF emerging-topic discovery and support suppression
- Encrypted review capture, on-demand authenticated decryption, expiry, and
  crisis-queue ranking
- Separate Dify content Workflow configuration, bounded blocking batches,
  strict result validation, and deterministic fallback
- Indexed member profiles and 10,000-member database pagination
- Goal-aware Audience Builder with single-period, comparison, and join-cohort
  models, audited exports, and zero-activity matching

Test files:

| File | Scope |
| --- | --- |
| `test/analytics-alerts.test.js` | Scheduled alert evaluation and cooldowns |
| `test/audience-query.test.js` | Audience ranges, zero thresholds, serialization, and presets |
| `test/content-analysis.test.js` | Topic, sentiment, language, confidence, redaction, and encryption |
| `test/content-discovery.test.js` | Supported local topic clustering and suppression |
| `test/content-evaluation.test.js` | Precision, recall, F1, latency, and output privacy |
| `test/content-reports.test.js` | Heuristic, discovery, review, OpenAI/Dify enrichment, validation, and fallback |
| `test/content-trends.test.js` | Robust trend detection and low-support guards |
| `test/dashboard-analytics.test.js` | Ranges, custom metrics, forecasts, benchmarks, and alerts |
| `test/dashboard.test.js` | Dashboard rendering, security, engagement, review, KPI, and agent routes |
| `test/dify.test.js` | Dify dashboard/Workflow configuration, requests, streaming, and error safety |
| `test/kpis.test.js` | KPI calculations, lifecycle states, and immutable snapshots |
| `test/presentation.test.js` | Duration, chart, and CSV helpers |
| `test/security.test.js` | Command authorization, secrets, and rate limits |
| `test/sqlite-store.test.js` | SQLite persistence, migration 14, engagement, member analytics, review, privacy, and SQL |
| `test/store.test.js` | Legacy JSON store |

### Test strategy for new features

For a new stored metric:

1. Test the schema and write method.
2. Test aggregation over several UTC dates.
3. Test exclusion behavior.
4. Test export serialization.
5. Test privacy behavior.
6. Test the Discord presentation helper.
7. Test dashboard rendering and CSV escaping.

For Discord event handling, keep transformation logic in plain functions so it can be tested without a gateway connection.

## Docker

### Build

From the project directory:

```sh
docker build -t pulseboard .
```

The included image:

- Uses `node:24-alpine`
- Sets `/app` as the working directory
- Installs production dependencies
- Copies `src`
- Creates `/app/data`
- Declares `/app/data` as a volume
- Exposes port 3000
- Runs as the unprivileged `node` user
- Runs `node src/index.js`

### Run

```sh
docker run -d \
  --name pulseboard \
  --restart unless-stopped \
  --env-file .env \
  -e DATABASE_FILE=/app/data/pulseboard.sqlite \
  -e DATABASE_BACKUP_DIR=/app/data/backups \
  -e DASHBOARD_HOST=0.0.0.0 \
  -e DASHBOARD_ALLOW_REMOTE=true \
  -p 127.0.0.1:3000:3000 \
  -v pulseboard-data:/app/data \
  pulseboard
```

The localhost-only port mapping keeps the container dashboard private to the host. Put a reverse proxy on the host when remote access is needed.

### Deploy commands from Docker

The Docker image's default command starts the runtime. Register commands with:

```sh
docker run --rm \
  --env-file .env \
  pulseboard \
  npm run deploy
```

### Update

1. Back up the database.
2. Pull or copy the new source.
3. Rebuild the image.
4. Re-run command deployment if command definitions changed.
5. Replace the running container while retaining the same volume.
6. Check logs and run `/diagnose`.

## Production deployment

### Process supervision

Use a supervisor such as Docker restart policies, systemd, or another process manager. The supervisor should:

- Start Pulseboard after networking is available
- Restart it after unexpected failure
- Send `SIGTERM` for clean shutdown
- Retain logs
- Avoid launching two instances against one database

### Reverse proxy

A production reverse proxy should:

- Serve HTTPS
- Redirect HTTP to HTTPS
- Proxy to `127.0.0.1:3000`
- Preserve the `Host` header
- Apply reasonable request limits
- Optionally add IP, VPN, or secondary authentication restrictions

Set:

```dotenv
DASHBOARD_URL=https://stats.example.com
DASHBOARD_SECURE_COOKIE=true
```

### Firewall

Allow outbound HTTPS/WebSocket traffic to Discord. Do not allow public inbound traffic directly to the Node dashboard port when a reverse proxy is used.

### Operational checks

After deployment:

1. Confirm startup logs show the bot user.
2. Confirm dashboard listener address and port.
3. Run `/diagnose`.
4. Send a test message and verify the message count.
5. Join and leave voice, then wait for the five-minute flush or trigger a state change.
6. Verify a backup exists.
7. Test `/exportstats`.
8. Confirm the dashboard is inaccessible without its token.

## Troubleshooting

### `npm: command not found`

Install Node.js 22.13 or newer from [nodejs.org](https://nodejs.org/) or a trusted package manager. `npm` is included with normal Node.js installations.

On a managed computer where the official installer requires administrator
rights, a per-user install through [nvm](https://github.com/nvm-sh/nvm) places
Node entirely inside your home directory and needs no elevated privileges.

### `Error: Used disallowed intents`

Enable both:

- Server Members Intent
- Presence Intent

When `CONTENT_ANALYSIS_ENABLED=true`, also enable Message Content Intent. Then
restart the bot.

### The bot is not in the server

Create an installation URL with the `bot` and `applications.commands` scopes, then open it and select the private server. The application existing in the Developer Portal does not automatically install it into a server.

### `No Discord servers are connected yet`

The bot process is running, but its Discord user is not currently connected to a guild visible to the client.

Check:

- The bot was invited to the intended server
- The correct `DISCORD_TOKEN` is running
- The bot appears in the server member list
- Discord gateway login succeeded
- The server did not remove the bot

Restart after correcting the installation.

### Slash commands do not appear

Run:

```sh
npm run deploy
```

Then verify:

- `DISCORD_CLIENT_ID` belongs to the same application as `DISCORD_TOKEN`
- `DISCORD_GUILD_ID` is the correct test server
- The bot was installed with `applications.commands`
- The deployment command reported success

Guild-scoped commands update quickly. Global commands may take longer.

### The dashboard does not start

Set a non-empty `DASHBOARD_TOKEN` in `.env`, save it, and restart the bot.

If the port is already in use, change:

```dotenv
DASHBOARD_PORT=3001
DASHBOARD_URL=http://localhost:3001
```

### The dashboard shows old code

The UI is generated by the Node process. Stop and restart Pulseboard after source changes, then hard-refresh the browser. There is no separate frontend development server.

### The dashboard says no servers are connected

The dashboard reads `client.guilds.cache`. Fix the Discord installation or login first. A database containing old guild data is not enough; the bot must currently be connected to that guild.

### Statistics do not change

Check:

- The bot process stayed online during the event
- The event came from a non-bot, non-webhook member
- The member, role, or channel is not excluded
- The selected dashboard date range includes the current UTC day
- The page was refreshed
- Voice/presence may not yet have reached a state change or five-minute flush

### Content analysis does not change

Check all of the following:

- `CONTENT_ANALYSIS_ENABLED=true`
- Message Content Intent is enabled in the Discord Developer Portal
- Pulseboard was restarted after changing `.env`
- The message was sent after the restart by a non-bot account
- The message channel is present in `CONTENT_ANALYSIS_CHANNEL_IDS`, or that
  allowlist is deliberately empty
- The channel, member, and member roles are not excluded from collection
- The dashboard date range includes the message's UTC date

Existing server history is not fetched or analyzed retroactively.

### Dify content summaries stay heuristic

Run `npm run check`, then `npm run check:dify-content`. Verify:

- `CONTENT_ANALYSIS_ENABLED=true`, `CONTENT_AI_ENABLED=true`, and
  `CONTENT_AI_PROVIDER=dify`
- `CONTENT_ANALYSIS_KEY` is a valid 32-byte key
- `DIFY_CONTENT_API_KEY` belongs to a published **Workflow** app
- The published input and output names match `DIFY_CONTENT_INPUT_NAME` and
  `DIFY_CONTENT_OUTPUT_NAME`
- The Workflow returns every required structured-summary field

Pulseboard deliberately falls back to a heuristic report when the provider is
unavailable or its output is invalid. The log records the validation failure
without printing API keys or queued excerpts.

### Engagement data does not change

Open **Settings → Engagement** and verify the announcement channels and
scheduled-event toggle. With no selected channels, only native Announcement
channels or text channels named `announcement`/`announcements` are detected
automatically. Pulseboard must be online when reaction or subscription changes
occur; historical changes cannot be backfilled.

### The member explanation panel says no evidence is available

The panel is working if it opens and returns that empty-state message. It means
no unexpired qualifying evidence row exists for that member.

Check:

- `CONTENT_REVIEW_ENABLED=true`
- `CONTENT_ANALYSIS_ENABLED=true`
- `CONTENT_ANALYSIS_KEY` decodes to exactly 32 bytes
- `npm run check` reports encrypted member review as ready
- The bot was restarted after those values were configured
- A **new** positive, negative, profanity, FUD-like, spam, or scam-solicitation
  message was sent in an approved channel
- The evidence is not older than `CONTENT_REVIEW_RETENTION_HOURS`

Old aggregates cannot reveal old text, and neutral unflagged messages do not
create review evidence. Never weaken retention or store plaintext merely to
populate this panel.

### Emerging topics remain empty

Emerging-topic discovery considers only otherwise-unmatched messages received
after it was enabled. It also requires a valid encryption key and enough
documents and distinct contributors to satisfy
`CONTENT_DISCOVERY_MIN_DOCUMENTS` and
`CONTENT_DISCOVERY_MIN_CONTRIBUTORS`. For a two-account local test, temporarily
set both thresholds to `2`, restart Pulseboard, send several related unmatched
messages from both accounts, and allow the scheduled daily job to run. Restore
production thresholds after testing.

### Voice time is missing

Check:

- Guild Voice States intent is in the client
- The member actually joined a guild voice channel
- The channel/member/role is not excluded
- The process remained online
- Five minutes passed, the voice state changed, or the bot stopped cleanly

### Activities or presence are missing

Check:

- Presence Intent is enabled in the Developer Portal
- The client requests `GuildPresences`
- The activity is visible through Discord
- The activity is not only a custom status
- The user/member/role is not excluded
- The session has flushed

### Member profiles are absent

Enable Server Members Intent and restart. Startup fetches and synchronizes the member list. Large or restricted servers may expose different cache behavior according to Discord's API rules.

### Activity roles do not update

Check:

- The bot has Manage Roles
- The bot's role is above the target role
- The target role is editable
- The rule's lookback and threshold are correct
- The member is not a bot
- Up to ten minutes have passed

Review Terminal logs for role update errors.

### Counters do not update

Check:

- The bot has Manage Channels
- The target channel is manageable
- The template is not empty
- Placeholder spelling is exact
- Up to five minutes have passed

The channel name is limited to 100 characters.

### `database is locked`

Stop duplicate Pulseboard processes. Confirm only one process uses `DATABASE_FILE`. Avoid modifying the live file with another writer.

### `node:sqlite` cannot be imported

The Node version is too old or was built without the required module. Run:

```sh
node --version
```

Use Node 22.13 or newer; Node 24 is the Docker baseline.

### Login repeatedly fails

Check that:

- The token entered exactly matches `DASHBOARD_TOKEN`
- The bot was restarted after editing `.env`
- The browser is using the correct host and port
- HTTPS deployments set `DASHBOARD_SECURE_COOKIE=true`
- Local HTTP testing keeps it `false`

Delete the `stats_dashboard_session` cookie or use a private browsing window when testing a rotated token.

### SQL query is rejected

SQL Lab accepts only a single read-only `SELECT`, `WITH`, or `EXPLAIN` query. Remove:

- Semicolons
- Comments
- PRAGMA statements
- Any write/schema/transaction keyword

### Imported history looks approximate

Legacy JSON contained daily aggregates, not original event timestamps. Imported last-message timestamps can only be approximated. Exact old joins, role changes, and channel-history timestamps cannot be reconstructed.

## Known limitations

- Collection is not retroactive.
- Downtime creates data gaps.
- An unclean shutdown can lose up to roughly five minutes of active voice/presence/activity duration.
- Day buckets use UTC, not a configurable guild timezone.
- Sessions crossing UTC midnight are attributed at flush/end rather than split exactly at midnight.
- Message edits and deletions do not alter message totals.
- Content-health reaction counts, explicit-reply response time, and
  unanswered-question coverage are aggregate-only. Announcement engagement has
  per-post current reaction state, but its add/remove history is prospective.
  Thread/forum semantics, invite use, moderation events, and full conversation
  graphs are not modeled.
- General activity exclusions do not currently gate the separately configured,
  one-way-hashed announcement-reaction and scheduled-event-interest tracking.
- Local heuristic sentiment and review signals can produce false positives or
  miss sarcasm, coded language, multilingual nuance, and novel scams. Human
  review is required.
- Member review evidence is prospective and temporary; it cannot explain
  classifications made before the feature was enabled or after evidence expiry.
- Forecasts are simple local linear projections, not probabilistic or AI predictions.
- Benchmarks compare the server with its own prior history; there is no cross-community benchmark dataset.
- Voice activation is day-granular until raw voice sessions are persisted.
- Presence availability and activity names depend on Discord data.
- The dashboard uses one shared token rather than Discord OAuth or role-based dashboard access.
- SQL Lab is disabled by default and returns at most 250 rows when enabled.
- SQL Lab resolves no raw Discord IDs inside arbitrary query results.
- Settings are stored as JSON, so they are less convenient for relational SQL than metrics.
- Only one runtime process should own the SQLite database and in-memory sessions.
- Automatic backups are daily but have no retention, encryption, remote replication, or automated restore test.
- Daily metrics, departed-member profiles, and audit events default to 365-day retention. Active member lifetime profiles remain until departure retention or `/forgetme`.
- There is no public API versioning or webhook system.
- The implementation is inspired by statistics-bot capabilities but is not a byte-for-byte or feature-for-feature copy of any commercial service.

## From-scratch rebuild specification

This section describes how to recreate Pulseboard without relying on the existing implementation.

### 1. Initialize the project

Create a directory and initialize Node:

```sh
mkdir pulseboard
cd pulseboard
npm init -y
npm install discord.js dotenv
mkdir -p src test data/backups
```

Set these `package.json` fields:

```json
{
  "name": "pulseboard-discord-stats",
  "version": "2.0.0",
  "private": true,
  "type": "module",
  "main": "src/index.js",
  "scripts": {
    "start": "node src/index.js",
    "dev": "PULSEBOARD_DEV=true node --watch --watch-preserve-output src/index.js",
    "deploy": "node src/deploy-commands.js",
    "check": "node src/readiness-check.js",
    "capacity:check": "node scripts/capacity-check.js",
    "evaluate:content": "node src/content-evaluation.js",
    "test": "node --test"
  },
  "engines": {
    "node": ">=22.13"
  }
}
```

Add `.gitignore` rules for at least:

```gitignore
.env
node_modules/
data/*.sqlite
data/*.sqlite-*
data/backups/
.DS_Store
```

Create `.env.example` from the complete configuration block and variable table
in this document. Create the operational and classifier files shown in
[Source-code architecture](#source-code-architecture).

### 2. Define shared data semantics

Implement:

```js
function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}
```

Implement `includedDays(days, now)` to return the current UTC date and preceding `days - 1` dates.

Define settings defaults:

```js
{
  lookback: 7,
  excludedChannels: [],
  excludedMembers: [],
  excludedRoles: [],
  statroles: [],
  counters: [],
  engagement: {
    announcementChannelIds: [],
    trackScheduledEvents: true
  }
}
```

Define the summary shape exactly as documented under [Summary model](#summary-model). Use this shape consistently across SQLite, interactions, dashboard, and exports.

### 3. Build the SQLite repository

Create `src/sqlite-store.js` and a `SqliteStatsStore` class.

Constructor inputs:

```js
new SqliteStatsStore(databasePath, {
  jsonImportPath
})
```

Required methods:

```text
load()
importLegacyJson()
ensureDay(guildId, date)
getSettings(guildId)
setSettings(guildId, settings)
updateSettings(guildId, patch)
isExcluded(guildId, context)
syncMember(guildId, userId, details)
markMemberLeft(guildId, userId, date)
getMemberProfile(guildId, userId)
getMemberAnalytics(guildId, userId, days, now)
getMemberContentAnalytics(guildId, userId, days, now)
listContentRiskMembers(guildId, days, now, limit)
queryMemberAudience(guildId, criteria)
countMemberProfiles(guildId)
listMemberProfilesPage(guildId, options)
listMemberProfiles(guildId, limit, options)
queryReadOnly(sql, limit)
recordMessage(guildId, userId, channelId, date)
recordContentAnalysis(guildId, channelId, analysis, date, metadata)
recordContentReaction(metadata)
recordAnnouncementPost(post)
markAnnouncementPostDeleted(guildId, messageId, deletedAt)
recordAnnouncementReaction(reaction)
removeAnnouncementReactions(options)
recordScheduledEvent(event)
recordScheduledEventInterest(interest)
engagementReport(guildId, days, now)
recordMemberReviewEvidence(evidence)
listMemberReviewEvidence(guildId, userId, limit)
purgeExpiredMemberReviewEvidence(now)
queueContentExcerpt(excerpt)
listContentQueue(guildId, metricDate, limit)
deleteContentQueueEntries(ids)
purgeExpiredContentQueue(now)
recordVoice(guildId, userId, channelId, seconds, date)
recordStatus(guildId, status, seconds, date)
recordActivity(guildId, userId, activity, seconds, date)
recordMemberCount(guildId, count, date)
recordJoin(guildId, date)
recordLeave(guildId, date)
dateRange(days, now)
summary(guildId, days, now)
dailySeries(guildId, days, now)
forgetUser(guildId, userId)
exportGuild(guildId, days, now)
save()
backup(targetPath)
close()
```

In `load()`:

1. Create the database parent directory.
2. Open `DatabaseSync` with a timeout.
3. Enable WAL, foreign keys, and normal synchronous mode.
4. Create all tables and indexes documented above using `STRICT` tables.
5. Record and apply schema migrations in order:
   - 1: core metrics, settings, members, channels, roles, metadata
   - 2: audit events
   - 3–4: weekly and daily KPI snapshots
   - 5–7: topic metrics, encrypted analysis queue, summaries, author hashes,
     and analyzer versions
   - 8: conversation-health, contributor, reply, reaction, and repetition
     aggregates
   - 9: trend cards
   - 10: emerging-topic discovery
   - 11: hourly member metrics and member-directory indexes
   - 12: daily member content aggregates
   - 13: encrypted member review evidence and review indexes
   - 14: announcement reactions, scheduled events, and interest history
6. Attempt one-time legacy import.

Wrap multi-table writes in:

```sql
BEGIN IMMEDIATE;
-- operations
COMMIT;
```

Rollback on error.

Store Discord IDs as text. Store timestamps as ISO 8601 strings. Round duration seconds and reject non-positive values.

Backups must be created through SQLite's backup API. Delete
`content_analysis_queue` and `content_member_review_evidence` from the backup
copy and vacuum it before treating the backup as complete.

### 3a. Implement local content intelligence

Create the five content modules shown in the source tree.

The live classifier must:

1. Normalize case, apostrophes, repeated punctuation, common emoji, and Discord
   shorthand.
2. Match enabled server topic definitions and built-in issue, resolution,
   question, spam, scam, profanity, and contextual FUD rules.
3. Apply crypto-specific positive and negative sentiment with negation and
   educational/context exclusions.
4. Return analyzer version, best-effort language, confidence, sentiment class
   and score, issue state, topics, flags, and matched-rule evidence.
5. Persist only aggregates for normal analysis.
6. Hash identifiers used for contributor, reply, reaction, domain, and
   repetition tracking.
7. Redact secrets, URLs, emails, mentions, and long identifiers before any
   temporary excerpt is encrypted.

AES-256-GCM queues require a 32-byte key, a unique 12-byte IV per row, and the
authentication tag. Never store the key in SQLite. Review evidence is created
only for positive, negative, or flagged messages; it is decrypted only for the
authenticated on-demand route, rate-limited, audited, expired, deleted by
`/forgetme`, and excluded from backups.

Emerging-topic discovery must decrypt only in memory, group unmatched excerpts
by channel/thread and time window, build deterministic TF-IDF features, apply
NMF, enforce document/contributor support, persist only derived clusters, and
delete processed excerpts. Scheduled AI enrichment is optional and must remain
outside the live message event. It must select either `dify` or `openai`, cap
both excerpt count and serialized input size, submit one redacted daily batch,
strictly validate and bound provider output, ground sentiment and topic keys in
stored aggregates, and fall back to heuristics on failure. Weekly enrichment
uses aggregates and saved daily summaries rather than another excerpt batch.

### 4. Implement legacy import

Accept a legacy JSON object shaped approximately as:

```json
{
  "version": 2,
  "guilds": {
    "GUILD_ID": {
      "settings": {},
      "days": {
        "2026-07-23": {
          "messages": 0,
          "joins": 0,
          "leaves": 0,
          "users": {},
          "channels": {},
          "voiceSeconds": 0,
          "voiceUsers": {},
          "voiceChannels": {},
          "statuses": {},
          "activities": {},
          "activityUsers": {},
          "memberCount": null
        }
      }
    }
  }
}
```

Import with `ON CONFLICT ... DO NOTHING` for daily rows and set a metadata marker only after the transaction succeeds. Never modify the source JSON.

### 5. Define slash commands

Create `src/commands.js` with `SlashCommandBuilder` definitions for every command in [Discord commands](#discord-commands).

Rules:

- `days` is an integer from 1 to 365.
- Chart metric is required.
- Member is required for `/memberdata`.
- Restricted commands have default Administrator permissions.
- Runtime access accepts Administrator or configured allowed/admin roles.
- Ordinary statistic responses are ephemeral and commands are rate-limited.
- Counter templates have a 100-character maximum.
- Statrole threshold has a minimum of 1.

Export both the builders and `.toJSON()` data.

### 6. Create the command deployer

Create `src/deploy-commands.js`:

1. Load `dotenv/config`.
2. Require `DISCORD_CLIENT_ID` and `DISCORD_TOKEN`.
3. Instantiate `REST({ version: '10' }).setToken(token)`.
4. If `DISCORD_GUILD_ID` exists, `PUT Routes.applicationGuildCommands(clientId, guildId)`.
5. Otherwise `PUT Routes.applicationCommands(clientId)`.
6. Send the complete command JSON array as the body.
7. Print which deployment target succeeded.

### 7. Implement presentation helpers

Create `src/presentation.js` with:

- Duration formatting from seconds to compact readable text
- Safe XML escaping
- A self-contained SVG bar/line chart for daily data
- RFC-compatible CSV quoting
- A daily CSV exporter

Never insert unescaped Discord-provided names into SVG or HTML.

### 8. Implement interactions

Create `src/interactions.js` with one top-level handler:

```js
async function handleInteraction(interaction, store)
```

Behavior:

1. Ignore non-chat-input interactions.
2. Require guild context.
3. Resolve the configured/default day range.
4. Dispatch by `interaction.commandName`.
5. Query the store.
6. Resolve cached/fetched Discord members, channels, and roles for display.
7. Use embeds and attachments for normal results.
8. Use ephemeral replies for all statistics and administrative outputs.
9. Validate Administrator/configured role access at runtime.
10. Enforce optional allowed channels and per-user cooldowns.
11. Audit sensitive command invocations.
12. Catch errors and return a safe user-facing error while logging technical details.

Implement every command behavior documented above.

### 9. Implement session and automation services

Create `src/services.js`.

Voice map value:

```js
{
  guildId,
  userId,
  channelId,
  startedAt
}
```

Presence map value:

```js
{
  guildId,
  userId,
  status,
  activities,
  startedAt
}
```

Implement:

```text
initializeSessions(client, store)
handleVoiceUpdate(oldState, newState, store)
handlePresenceUpdate(oldPresence, newPresence, store)
flushSessions(store)
applyStatroles(client, store)
updateCounters(client, store)
```

Finish old sessions before starting replacements. Check filters before starting a session. Ignore bot users. Exclude custom activities and retain at most five unique activity names.

### 10. Compose the Discord runtime

Create `src/index.js`:

1. Load environment variables.
2. Require the token.
3. Verify the configured dashboard port is available.
4. Open the SQLite store, prune retention, and compose content intelligence.
5. Create a sanitized backup.
6. Instantiate a Discord client with `Guilds`, `GuildMessages`,
   `GuildMessageReactions`, `GuildMembers`, `GuildVoiceStates`, and
   `GuildPresences`; add `MessageContent` only when content analysis is
   enabled. Enable message, reaction, and scheduled-event partials.
7. Register gateway listeners.
8. On ready, fetch members, sync them, archive KPI snapshots, initialize active
   sessions, and start the dashboard.
9. Schedule session flushes, counters, activity roles, content jobs, analytics
   alerts, retention pruning, snapshots, and backups.
10. Add `SIGINT` and `SIGTERM` cleanup.
11. Call `client.login(token)` and distinguish temporary network failures from
    configuration failures.

Gateway handler rules:

- Messages: track configured announcement posts, then ignore DMs, bots,
  webhooks, and exclusions for ordinary activity metrics.
- Voice: delegate to session service.
- Presence: delegate to session service.
- Member add: sync non-bot, record join, record member count.
- Member remove: mark non-bot left, record leave, record member count.
- Member update: synchronize roles for non-bots.
- Reaction changes: update current per-post state and append daily changes for
  configured announcement channels. Additions may also update content-health
  aggregates when content analysis accepts the source message.
- Scheduled events: synchronize event metadata and record subscriber additions
  and removals with hashed member IDs.
- Interaction: delegate to the interaction handler.

### 11. Build dashboard authentication and routes

Create `src/dashboard.js` with Node's `createServer`.

Required safeguards:

- SHA-256 and timing-safe token comparison
- Random server-side sessions with HttpOnly, SameSite=Strict, eight-hour cookies
- Optional Secure flag
- Bearer-token support
- 64 KiB request body limit
- Security headers
- No-store caching
- Authentication before all data/control routes

Implement every route documented in [Exports and dashboard HTTP interface](#exports-and-dashboard-http-interface).

The member review route must be:

```text
GET /api/guild/:guildId/member/:userId/review-evidence
```

It must require an authenticated session or Bearer token, require the
dashboard's explicit request header for cookie sessions, enforce the
dashboard-visible guild allowlist, verify that the member exists, rate-limit by
client address, decrypt only in memory, resolve display labels through the live
Discord cache, and write an audit event without storing the excerpt.

For settings mutations:

- Verify the guild is currently connected.
- Validate referenced roles/channels.
- Clamp day/lookback values to 1–365.
- Limit counter template to 100 characters.
- Replace existing statrole/counter rules with the same target ID.

### 12. Build the server-rendered UI

Create `src/dashboard-ui.js`.

Shared UI requirements:

- Escaped HTML
- Responsive matte-blue layout without gradients
- Guild selector
- Overview, Boards, Explore, KPIs, Topics, Members, Audiences, Settings, Agent,
  and optional SQL navigation
- Human-readable Discord names with IDs available where useful
- Clear empty states
- GET filters for bookmarkable member views

Member explorer algorithm:

1. Count and page profiles in SQLite; never load all 10,000+ members for a
   normal directory page.
2. Join the visible rows to current Discord member/cache data for display.
3. Apply search, role, active/left, minimum-message, and recent-activity filters.
4. Sort by the selected field and direction using indexed columns where
   possible.
5. Paginate at 25, 50, or 100 rows.
6. Preserve filter state in navigation and CSV URLs.
7. Build an individual profile from aggregate member, hourly, content, channel,
   activity, role, lifecycle, and coverage queries.

The Overview must act as a daily command center: show the five main daily KPIs,
today-versus-yesterday changes, operational crisis status, an aggregate-only
**Members requiring review** queue, and links into the response workflow.
Member explanations remain collapsed and unloaded until explicitly opened.

The KPI workspace must remain distinct from Overview by emphasizing analysis:
scorecards, daily trends, audience reach, retention checkpoints, period
comparisons, activation funnels, lifecycle distribution, cohort performance,
and supporting reports. Section tabs and sidebar shortcuts must target real
anchors, preserve sticky-header spacing, and visibly track the selected
section.

CSV protection:

- Quote cells containing commas, quotes, or newlines.
- Double internal quotes.
- Prefix formula-like cells beginning with `=`, `+`, `-`, or `@`.

SQL Lab should send JSON to the SQL endpoint and render columns/rows without using untrusted HTML.

### 13. Implement backups and graceful shutdown

At startup and every 24 hours, call:

```js
store.backup(
  join(backupDirectory, `pulseboard-${utcDate}.sqlite`)
)
```

On `SIGINT` or `SIGTERM`:

1. Prevent duplicate shutdown.
2. Clear all intervals.
3. Flush sessions.
4. Close dashboard.
5. Destroy Discord client.
6. Close SQLite.

### 14. Add tests

Use `node:test` and `node:assert/strict`.

Create temporary databases per test and always close them. Verify:

- Empty schema startup
- Multi-day aggregation
- Transactional message writes across all affected tables
- Voice/status/activity rounding
- Settings defaults and updates
- Exclusions
- Member synchronization and role history
- Member leave/rejoin
- Privacy cascade and preserved server aggregates
- Legacy import occurs exactly once
- SQL read queries succeed
- SQL writes/comments/multiple statements fail
- CSV escaping/formula protection
- SVG and HTML escaping
- Dashboard empty/server states

### 15. Add container and operations files

Create the Dockerfile described in [Docker](#docker). Persist `/app/data`. Never store `.env` in the image.

Document:

- Discord setup
- Environment variables
- Install/deploy/start commands
- Dashboard access
- Permissions
- Backup/restore
- Upgrade procedure
- Troubleshooting

### 16. Acceptance checklist

An equivalent rebuild is complete when:

- All tests pass on Node 22.13+.
- The synthetic classifier evaluation passes and does not expose fixture text.
- The 10,000-member capacity check completes without paging all profiles into
  the normal directory.
- Slash commands deploy to a test guild.
- `/diagnose` passes required checks.
- A real message increments server, member, channel, profile, and channel-breadth records.
- An accepted message updates hourly and member content aggregates.
- A qualifying new review message creates decryptable evidence, while an old,
  neutral unflagged, expired, or deleted member's evidence remains unavailable.
- The homepage crisis queue ranks review signals without taking moderation
  action.
- Supported unmatched messages produce a local emerging-topic cluster and
  leave no retained plaintext.
- A valid Dify content Workflow receives one bounded redacted batch, while
  invalid output produces a heuristic report and retains unprocessed queue rows.
- Announcement reaction changes and scheduled-event interest appear in the
  Engagement workspace and JSON export.
- Voice time appears after a flush/state transition.
- Presence and named activities appear when Discord exposes them.
- Join/leave/member-count data updates.
- `/forgetme` removes member-linked records but preserves server totals.
- Overview, Boards, Explore, Engagement, KPIs, Topics, Members, Audiences,
  Settings, and Agent render; SQL Lab works only when explicitly enabled.
- CSV/JSON downloads work.
- SQL Lab blocks writes.
- Filters prevent future collection.
- Statroles add and remove roles correctly.
- Counters update channel names.
- Backup files restore successfully.
- Sanitized backups contain neither temporary AI/discovery queue rows nor
  member review evidence.
- The dashboard rejects invalid or missing credentials.

## Safe extension patterns

### Add a new metric

1. Define exactly what event increments it and what is excluded.
2. Decide whether it is server-, member-, channel-, or event-level.
3. Add a migration rather than editing only the initial schema.
4. Add a transactional store method.
5. Update summary and daily-series contracts.
6. Add export fields.
7. Add Discord presentation.
8. Add dashboard presentation and filters.
9. Define privacy deletion behavior.
10. Add tests before collecting production data.

### Add a new dashboard control

1. Add a settings default.
2. Add validation in `/action`.
3. Render the control.
4. Apply it in the relevant event/service path.
5. Add a corresponding Discord command when parity matters.
6. Test invalid IDs, unauthorized use, and empty values.

### Add raw event storage

The current database stores aggregates. If raw events are added:

- Use a new append-only table with an event ID
- Add indexes for guild/time/member/channel
- Define retention and deletion policies first
- Avoid message content unless there is a compelling, disclosed need
- Make event writes idempotent where Discord supplies stable IDs
- Rebuild aggregates from raw events in a separate controlled job

### Add Discord OAuth to the dashboard

A production multi-admin dashboard should replace the shared-token-only model with:

1. Discord OAuth2 authorization-code flow
2. Server membership and permission verification
3. Signed, rotating sessions
4. CSRF protection on every mutation
5. Per-guild authorization
6. An administrative audit log

Keep the token path only as an emergency owner mechanism if needed.

### Add multi-process scaling

Before running more than one instance:

- Move active-session ownership to shared state or partition guilds
- Replace the single synchronous SQLite connection with a server database or strict write coordinator
- Make Discord event writes idempotent
- Elect one scheduler for roles, counters, and backups
- Add distributed locks

The current implementation is intentionally single-process.

---

Pulseboard is private infrastructure. Keep the bot token, dashboard token, database, exports, and backups restricted to trusted administrators.
