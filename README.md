# Pulseboard

**A self-hosted Discord analytics bot with a private web dashboard.**

Pulseboard records what happens in a Discord server — messages, voice time,
presence, joins and leaves, reactions, scheduled events, role changes — into a
local SQLite database, then exposes it through Discord slash commands and a
token-authenticated web dashboard that runs on your own machine.

It is built for community teams who want real retention, engagement, and
activation numbers for their server without handing member data to a
third-party SaaS.

- **Your data stays yours.** Everything lives in one SQLite file on a machine
  you control. No external analytics service, no telemetry.
- **No message text by default.** Out of the box Pulseboard stores aggregates
  only — never message bodies, attachments, DMs, or voice audio.
- **Two dependencies.** `discord.js` and `dotenv`. Storage is Node's built-in
  `node:sqlite`; the dashboard is Node's built-in HTTP server.

> Pulseboard only sees activity while it is online. Discord does not provide
> backfill, so history begins the day you start it.

---

## Requirements

| | |
| --- | --- |
| Node.js | **22.13 or newer** — required for the built-in `node:sqlite` module |
| Discord | An account that can create an application and invite it to the target server |
| Hosting | Any machine that stays online while you want data collected |

No database server, no admin rights, no Docker required. A per-user Node
install via [nvm](https://github.com/nvm-sh/nvm) is enough on a managed laptop.

## Quick start

```sh
git clone https://github.com/cryoneth/pulseboard-oss.git
cd pulseboard-oss
npm ci
cp .env.example .env
```

Fill in `.env` — at minimum `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and a
`DASHBOARD_TOKEN` of 32+ random characters:

```sh
openssl rand -base64 32   # generates a suitable DASHBOARD_TOKEN
```

Then verify, register the slash commands, and start:

```sh
npm run check     # validates runtime, secrets, and optional integrations
npm run deploy    # one-shot: registers slash commands with Discord
npm start
```

A healthy start prints:

```text
Stats bot is online as <bot-name>.
Private dashboard listening on http://127.0.0.1:3000
```

In Discord, run `/diagnose` to confirm collection, then `/dashboard` for the
link. The dashboard asks for your `DASHBOARD_TOKEN` on first visit.

Full Discord application setup — intents, scopes, and least-privilege bot
permissions — is in the [reference manual](docs/REFERENCE.md#discord-application-setup).

## What you get

### Collection

Messages by day, member, and channel · voice time by channel · presence and
named activity time · joins, leaves, and member-count snapshots · announcement
reactions by post and emoji · scheduled-event interest and subscriptions ·
role grant/removal history · per-member first-seen, last-message, and channel
breadth.

Everything is bucketed by **UTC day**, so numbers are stable regardless of where
the host machine lives.

### Dashboard

A local web app with an overview and KPI workspace, saved boards, a
spreadsheet-style member explorer with individual member profiles, custom UTC
date ranges, drill-down filters and period comparisons, custom metrics and
derived events, hoverable charts with exact-value tooltips, alerts that can be
delivered to a Discord channel, and CSV/JSON export.

An optional read-only **SQL Lab** (off by default, 250-row cap) lets analysts
query the database directly.

### Slash commands

18 commands covering statistics (`/stats`, `/serverstats`, `/channelstats`,
`/leaderboard`, `/kpis`, `/weeklyreport`, `/chart`, `/activities`),
administration (`/filter`, `/statrole`, `/counter`, `/statsettings`,
`/diagnose`, `/memberdata`, `/exportstats`, `/dashboard`), and privacy
(`/statsinfo`, `/forgetme`).

Statistics replies are ephemeral. Access defaults to Discord Administrators
only until you configure approved role IDs.

### Automation

Exclude channels, members, or roles from tracking · grant and remove Discord
roles automatically based on recent message or voice activity · keep live
member/message counter channels updated · daily database backup with retention
pruning.

### Content intelligence (optional, off by default)

Setting `CONTENT_ANALYSIS_ENABLED=true` turns on local topic and sentiment
classification. Even then, message bodies are not stored as analytics — only
aggregates. If AI enrichment is additionally enabled, selected redacted
excerpts are stored **AES-256-GCM encrypted** and deleted after processing or
at their configured expiry.

This mode requires the privileged Message Content intent and is a meaningful
privacy decision. Read
[SECURITY-OPERATIONS.md](docs/SECURITY-OPERATIONS.md) before enabling it.

## Privacy and security posture

Pulseboard is designed to be defensible to a privacy reviewer:

- **Closed by default** — content analysis, AI enrichment, SQL Lab, and remote
  dashboard access all ship disabled.
- **Local-only dashboard** — binds to `127.0.0.1` and refuses a non-loopback
  bind unless `DASHBOARD_ALLOW_REMOTE=true` is set explicitly. It stays off
  entirely until `DASHBOARD_TOKEN` is a 32+ character non-placeholder value.
- **Least privilege** — gateway intents are requested per enabled feature;
  `MessageContent` is only ever requested when content analysis is on.
- **Retention limits** — metric, departed-member, and audit retention all
  default to 365 days and are pruned daily.
- **Right to erasure** — `/forgetme` removes a member's identifiable records
  while preserving anonymous aggregate totals.
- **Audited administration** — administrative commands write audit events.

Report a vulnerability privately: see [SECURITY.md](SECURITY.md).

## Deployment

### Directly with Node

```sh
npm ci --omit=dev
npm start
```

Run it under a supervisor (systemd, launchd, pm2, Docker restart policy) that
sends `SIGTERM` on stop — Pulseboard flushes in-flight voice and presence
sessions on shutdown. Never run two instances against one database file.

### With Docker

```sh
docker build -t pulseboard .

docker run -d --name pulseboard --restart unless-stopped \
  --env-file .env \
  -e DATABASE_FILE=/app/data/pulseboard.sqlite \
  -e DATABASE_BACKUP_DIR=/app/data/backups \
  -e DASHBOARD_HOST=0.0.0.0 \
  -e DASHBOARD_ALLOW_REMOTE=true \
  -p 127.0.0.1:3000:3000 \
  -v pulseboard-data:/app/data \
  pulseboard
```

Binding the published port to `127.0.0.1` keeps the dashboard private to the
host even though the container itself listens on `0.0.0.0`. Register slash
commands with `docker run --rm --env-file .env pulseboard npm run deploy`.

For remote access, terminate HTTPS at a reverse proxy in front of
`127.0.0.1:3000` and set `DASHBOARD_URL=https://…` plus
`DASHBOARD_SECURE_COOKIE=true`.

Exit codes are meaningful: **75** means Discord was temporarily unreachable
(safe to retry), **78** means the dashboard port is already in use.

## Development

```sh
npm run dev              # watch mode: restarts on source change, refreshes the dashboard
npm test                 # full suite via Node's built-in runner
node --test test/kpis.test.js   # a single file
npm run capacity:check   # synthetic 10k-member capacity validation
npm run evaluate:content # classifier baseline against synthetic fixtures
```

Tests use only `node:test` and `node:assert` — no Jest, no Mocha, no network,
no live Discord. `.env` is not needed to run them.

Re-run `npm run deploy` after any change to `src/commands.js`, or new commands
will not appear in Discord.

### Architecture

`src/index.js` is the composition root and the only place with global wiring.
It validates configuration, opens the store, builds the discord.js client with
exactly the intents the enabled features need, registers gateway listeners,
starts the dashboard, and schedules recurring jobs. Business logic lives in the
modules it calls.

There are no globals: the store is constructed once in `index.js` and passed
into every service, report, and dashboard function.

| Module | Responsibility |
| --- | --- |
| `sqlite-store.js` | Schema, migrations, all writes, aggregation queries, exports, backup |
| `services.js` | In-memory voice/presence sessions, flush cycle, stat roles, counters |
| `commands.js` / `interactions.js` | Slash-command definitions / behavior |
| `dashboard*.js` | HTTP server and routing, HTML/CSS rendering, saved boards and alerts |
| `security.js` | Authorization, secret strength, rate limiting, Discord ID parsing |
| `kpis.js` / `presentation.js` | Pure KPI math and duration/chart/CSV formatting |
| `content-*.js`, `dify.js` | Optional content intelligence pipeline |

A full module-by-module map is in the
[reference manual](docs/REFERENCE.md#source-code-architecture).

## Documentation

| Document | Contents |
| --- | --- |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Complete manual: every setting, command, metric definition, database table, HTTP route, and troubleshooting entry |
| [docs/SECURITY-OPERATIONS.md](docs/SECURITY-OPERATIONS.md) | Threat model, credential handling, role hierarchy, incident response |
| [docs/PUBLIC-SERVER-CHECKLIST.md](docs/PUBLIC-SERVER-CHECKLIST.md) | Pre-flight checklist before inviting the bot to a real server |
| [docs/CRYPTO-LEXICON.md](docs/CRYPTO-LEXICON.md) | Crypto vocabulary used by the content classifier |
| [.env.example](.env.example) | Exhaustive, commented list of every configuration option |

## License

[MIT](LICENSE).

Pulseboard is not affiliated with or endorsed by Discord. Operating it makes
you the data controller for what it records — configure retention and
disclosure to match the rules that apply to your server.
