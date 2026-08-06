# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Pulseboard is a self-hosted Discord statistics bot plus a private, token-authenticated web dashboard. It records server activity (messages, voice, presence, joins/leaves, reactions, scheduled events, roles) into SQLite and exposes it via Discord slash commands and an HTTP dashboard. It optionally runs a privacy-preserving content-intelligence pipeline (local classification, plus optional AI enrichment via Dify or OpenAI).

By default it stores **no** message text — only aggregates. Message content is read only when `CONTENT_ANALYSIS_ENABLED=true`, and any retained excerpts are AES-256-GCM encrypted and short-lived. Keep this privacy posture in mind when changing anything that touches message data.

## Runtime constraints

- **ESM only** (`"type": "module"`). Use `import`, not `require`.
- **Node >= 22.13**, and the code depends on Node built-ins that are still evolving: `node:sqlite` (`DatabaseSync`) is the database driver — there is no `better-sqlite3` or similar. Only two runtime deps exist: `discord.js` and `dotenv`.
- Use `npm ci` (not `npm install`) for reproducible installs; `package-lock.json` is the single lockfile.
- `NODE_USE_SYSTEM_CA=1` is set for all runtime scripts (needed for TLS to Discord/Dify). Preserve it when running the bot or checks.
- Some `node:sqlite` APIs vary by minor release. `SqliteStatsStore.backup()` deliberately uses `VACUUM INTO` rather than the standalone `backup()` export, which does not exist on all supported Node 22.x versions. Prefer widely-available APIs over the newest ones.

## Commands

```bash
npm test                    # runs `node --test` (Node's built-in runner — no Jest/Mocha)
node --test test/kpis.test.js   # run a single test file
npm run dev                 # watch-mode bot + dashboard (PULSEBOARD_DEV=true, node --watch)
npm start                   # production bot + dashboard
npm run deploy              # ONE-SHOT: register slash commands with Discord (src/deploy-commands.js)
npm run check               # local readiness: runtime, secrets, optional Dify connectivity
npm run capacity:check      # synthetic 10k-member capacity validation
npm run check:dify-content  # end-to-end scheduled Dify Workflow validation
npm run evaluate:content    # classifier baseline against synthetic fixtures
```

Tests use only `node:test` + `node:assert` and are pure/unit-oriented (no live Discord or network). `.env` is **not** required to run the test suite, but is required to `start`/`deploy`.

Running the bot requires a configured `.env` (copy from `.env.example`). `npm run deploy` must be run once (and after any change to `src/commands.js`) before new slash commands appear in Discord.

## Architecture

`src/index.js` is the **composition root** and the only place with global wiring: it validates env, opens the store, creates the discord.js `Client` with exactly the gateway intents each enabled feature needs (note `MessageContent` is added *only* when content intelligence is enabled), registers all gateway event listeners, starts the dashboard, and schedules recurring timers (session flush, counters, statroles, content reports, analytics alerts, daily backup+retention prune). Keep business logic out of this file — listeners should delegate into the modules below.

**Dependency-injection style, no globals.** Modules do not hold a global DB handle. The `store` (and `client` where needed) is constructed in `index.js` and *passed in* to every service/report/dashboard function. Follow this pattern for new code.

Key modules and their boundaries:

- **`src/sqlite-store.js`** (largest file) — the repository. Owns schema creation, legacy JSON import, settings, exclusion checks, member/role sync, all event writes, activity/engagement/content/KPI aggregation queries, member deletion (privacy), exports, read-only SQL, and SQLite backup. Public write methods are `async` for a uniform interface even though `DatabaseSync` is synchronous underneath — keep that convention.
- **`src/store.js`** — legacy JSON store plus shared helpers still imported elsewhere. New persistence goes in `sqlite-store.js`.
- **`src/services.js`** — in-memory voice/presence session maps, session transitions, the 5-minute flush, statrole evaluation, and counter rendering. Stateful but store-agnostic (store passed in).
- **`src/commands.js`** — slash-command *definitions* (`SlashCommandBuilder`). **`src/interactions.js`** — slash-command *behavior* (dispatch, settings reads/writes, embeds, privacy removal). Adding a command means editing both, then `npm run deploy`.
- **`src/dashboard.js`** — authenticated HTTP server and routing. **`src/dashboard-ui.js`** — HTML/CSS rendering + member CSV. **`src/dashboard-analytics.js`** — saved boards, custom ranges/metrics/events, projections, alerts.
- **`src/security.js`** — role authorization, secret-strength checks, rate limiting, Discord ID parsing. Authorization = Discord Administrator OR a configured Pulseboard role; statistic responses are ephemeral; privacy commands are restricted unless explicitly made public.
- **`src/kpis.js`** / **`src/presentation.js`** — pure KPI math and duration/SVG-chart/CSV formatting helpers. Prefer putting pure logic here so it stays unit-testable.
- **Content intelligence** (all optional, gated by `CONTENT_*` env): `content-analysis.js` (classifier v4, topic defs, redaction, hashing, AES-256-GCM), `content-reports.js` (pipeline orchestration + scheduled jobs), `content-discovery.js` (local TF-IDF/NMF topic clustering), `content-trends.js` (trend cards), `content-evaluation.js` (classifier eval), `dify.js` (separate clients for the conversational dashboard app vs. the blocking scheduled Workflow). `docs/CRYPTO-LEXICON.md` documents the crypto vocabulary, but `content-analysis.js` is the executable source of truth.

## Configuration & conventions

- All config is env-driven; `.env.example` is the exhaustive, documented list. `DASHBOARD_TOKEN` must be a strong secret (checked by `security.js`); the dashboard binds to `127.0.0.1` unless `DASHBOARD_ALLOW_REMOTE`/`DASHBOARD_HOST` are changed.
- Data lives under `./data/` (`pulseboard.sqlite`, `stats.json` for legacy import, `backups/`) — created at runtime, gitignored, never source.
- Time is bucketed by **UTC day** throughout; retention/report-hour settings are UTC. Match this when adding time-based aggregates.
- Process exit codes are meaningful: **75** = temporary Discord connectivity failure (the start wrapper retries), **78** = dashboard port already in use. Preserve these if you touch startup.

## Reference docs

`README.md` is the public entry point. `docs/REFERENCE.md` is the canonical, very large operational + rebuild spec. `docs/SECURITY-OPERATIONS.md` and `docs/PUBLIC-SERVER-CHECKLIST.md` cover security/privacy operation. Consult these before changing privacy, retention, or authorization behavior, and update them alongside such changes.
