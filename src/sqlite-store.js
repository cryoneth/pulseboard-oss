import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeAnalyticsSettings } from './dashboard-analytics.js';
import { normalizeEngagementSettings } from './engagement.js';
import {
  calculateKpiReport,
  classifyKpiMembers,
  normalizeKpiSettings,
  previousIsoWeek,
  shiftUtcDate,
} from './kpis.js';
import { DEFAULT_TOPIC_DEFINITIONS } from './content-analysis.js';
import { DEFAULT_SETTINGS, includedDays, utcDay } from './store.js';

const EMPTY_SUMMARY = () => ({
  messages: 0,
  joins: 0,
  leaves: 0,
  users: {},
  channels: {},
  voiceSeconds: 0,
  voiceUsers: {},
  voiceChannels: {},
  statuses: {},
  activities: {},
  activityUsers: {},
  memberCount: null,
});

const parseJson = (value, fallback = {}) => {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
};

const mergeMap = (target, source = {}) => {
  for (const [key, value] of Object.entries(source)) {
    if (Number.isFinite(value)) target[key] = (target[key] ?? 0) + value;
  }
};

const toIso = (value = new Date()) => new Date(value).toISOString();
const stableHash = (...values) => createHash('sha256')
  .update(values.map((value) => String(value ?? '')).join(':'))
  .digest('hex');
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].map(Number).sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

function transaction(database, callback) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function securePath(path, mode) {
  try {
    chmodSync(path, mode);
  } catch (error) {
    if (!['ENOENT', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
  }
}

export class SqliteStatsStore {
  constructor(filePath, { jsonImportPath } = {}) {
    this.filePath = filePath;
    this.jsonImportPath = jsonImportPath;
    this.database = null;
  }

  async load() {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    securePath(dirname(this.filePath), 0o700);
    this.database = new DatabaseSync(this.filePath, { timeout: 5_000 });
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS guild_settings (
        guild_id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS daily_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        messages INTEGER NOT NULL DEFAULT 0,
        joins INTEGER NOT NULL DEFAULT 0,
        leaves INTEGER NOT NULL DEFAULT 0,
        voice_seconds INTEGER NOT NULL DEFAULT 0,
        member_count INTEGER,
        statuses_json TEXT NOT NULL DEFAULT '{}',
        activities_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (guild_id, metric_date)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS daily_user_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        user_id TEXT NOT NULL,
        messages INTEGER NOT NULL DEFAULT 0,
        voice_seconds INTEGER NOT NULL DEFAULT 0,
        activities_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (guild_id, metric_date, user_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS daily_channel_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        messages INTEGER NOT NULL DEFAULT 0,
        voice_seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, metric_date, channel_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS guild_members (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        first_seen TEXT,
        last_message_at TEXT,
        message_count INTEGER NOT NULL DEFAULT 0,
        left_at TEXT,
        current_roles_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS member_channels (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        first_posted_at TEXT NOT NULL,
        last_posted_at TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id, channel_id),
        FOREIGN KEY (guild_id, user_id) REFERENCES guild_members(guild_id, user_id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE IF NOT EXISTS role_history (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role_id TEXT NOT NULL,
        granted_at TEXT NOT NULL,
        removed_at TEXT,
        source TEXT NOT NULL,
        FOREIGN KEY (guild_id, user_id) REFERENCES guild_members(guild_id, user_id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE IF NOT EXISTS store_metadata (
        metadata_key TEXT PRIMARY KEY,
        metadata_value TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_members_last_message
        ON guild_members(guild_id, last_message_at);
      CREATE INDEX IF NOT EXISTS idx_role_history_member
        ON role_history(guild_id, user_id, role_id, granted_at);
      CREATE INDEX IF NOT EXISTS idx_daily_user_range
        ON daily_user_metrics(guild_id, metric_date, user_id);
      CREATE INDEX IF NOT EXISTS idx_daily_channel_range
        ON daily_channel_metrics(guild_id, metric_date, channel_id);
    `);
    this.database.prepare(`
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)
    `).run(1, new Date().toISOString());
    this.applyMigration(2, `
      CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX idx_audit_events_guild_time
        ON audit_events(guild_id, created_at);
    `);
    this.applyMigration(3, `
      CREATE TABLE weekly_kpi_snapshots (
        guild_id TEXT NOT NULL,
        week_start TEXT NOT NULL,
        week_end TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, week_start)
      ) STRICT;

      CREATE INDEX idx_weekly_kpi_snapshots_guild_week
        ON weekly_kpi_snapshots(guild_id, week_start DESC);
    `);
    this.applyMigration(4, `
      CREATE TABLE daily_kpi_snapshots (
        guild_id TEXT NOT NULL,
        snapshot_date TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, snapshot_date)
      ) STRICT;

      CREATE INDEX idx_daily_kpi_snapshots_guild_date
        ON daily_kpi_snapshots(guild_id, snapshot_date DESC);
    `);
    this.applyMigration(5, `
      CREATE TABLE topic_definitions (
        guild_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        label TEXT NOT NULL,
        terms_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, topic_key)
      ) STRICT;

      CREATE TABLE daily_content_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        messages INTEGER NOT NULL DEFAULT 0,
        positive_messages INTEGER NOT NULL DEFAULT 0,
        neutral_messages INTEGER NOT NULL DEFAULT 0,
        negative_messages INTEGER NOT NULL DEFAULT 0,
        issue_messages INTEGER NOT NULL DEFAULT 0,
        resolved_messages INTEGER NOT NULL DEFAULT 0,
        question_messages INTEGER NOT NULL DEFAULT 0,
        sentiment_score REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, metric_date, channel_id, topic_key)
      ) STRICT;

      CREATE TABLE content_analysis_queue (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        topics_json TEXT NOT NULL DEFAULT '[]',
        sentiment TEXT NOT NULL,
        issue_state TEXT NOT NULL,
        ciphertext BLOB NOT NULL,
        iv BLOB NOT NULL,
        auth_tag BLOB NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE (guild_id, message_id)
      ) STRICT;

      CREATE TABLE daily_content_summaries (
        guild_id TEXT NOT NULL,
        summary_date TEXT NOT NULL,
        source TEXT NOT NULL,
        model TEXT,
        input_messages INTEGER NOT NULL DEFAULT 0,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, summary_date)
      ) STRICT;

      CREATE TABLE weekly_content_summaries (
        guild_id TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        source TEXT NOT NULL,
        model TEXT,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        published_at TEXT,
        PRIMARY KEY (guild_id, period_end)
      ) STRICT;

      CREATE INDEX idx_content_metrics_guild_date
        ON daily_content_metrics(guild_id, metric_date, topic_key);
      CREATE INDEX idx_content_queue_guild_date
        ON content_analysis_queue(guild_id, metric_date, id);
      CREATE INDEX idx_content_queue_expiry
        ON content_analysis_queue(expires_at);
      CREATE INDEX idx_daily_content_summaries_guild_date
        ON daily_content_summaries(guild_id, summary_date DESC);
      CREATE INDEX idx_weekly_content_summaries_guild_date
        ON weekly_content_summaries(guild_id, period_end DESC);
    `);
    this.applyMigration(6, `
      ALTER TABLE content_analysis_queue
        ADD COLUMN author_hash TEXT NOT NULL DEFAULT '';

      CREATE INDEX idx_content_queue_author
        ON content_analysis_queue(guild_id, author_hash);
    `);
    this.applyMigration(7, `
      ALTER TABLE daily_content_metrics
        ADD COLUMN analysis_version INTEGER NOT NULL DEFAULT 1;

      ALTER TABLE content_analysis_queue
        ADD COLUMN analysis_version INTEGER NOT NULL DEFAULT 1;
    `);
    this.applyMigration(8, `
      CREATE TABLE daily_content_health (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        tracked_messages INTEGER NOT NULL DEFAULT 0,
        tracked_questions INTEGER NOT NULL DEFAULT 0,
        spam_messages INTEGER NOT NULL DEFAULT 0,
        scam_messages INTEGER NOT NULL DEFAULT 0,
        repeated_messages INTEGER NOT NULL DEFAULT 0,
        repeated_domains INTEGER NOT NULL DEFAULT 0,
        reactions INTEGER NOT NULL DEFAULT 0,
        reacted_messages INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, metric_date, channel_id)
      ) STRICT;

      CREATE TABLE content_topic_contributors (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        author_hash TEXT NOT NULL,
        PRIMARY KEY (guild_id, metric_date, channel_id, topic_key, author_hash)
      ) STRICT;

      CREATE TABLE content_question_tracker (
        guild_id TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        author_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, message_hash)
      ) STRICT;

      CREATE TABLE content_response_times (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        response_seconds INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE content_message_fingerprints (
        guild_id TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        author_hash TEXT NOT NULL,
        PRIMARY KEY (guild_id, message_hash)
      ) STRICT;

      CREATE TABLE content_domain_occurrences (
        guild_id TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        domain_hash TEXT NOT NULL,
        author_hash TEXT NOT NULL,
        PRIMARY KEY (guild_id, message_hash, domain_hash)
      ) STRICT;

      CREATE TABLE content_reacted_messages (
        guild_id TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        PRIMARY KEY (guild_id, message_hash)
      ) STRICT;

      CREATE INDEX idx_content_health_range
        ON daily_content_health(guild_id, metric_date, channel_id);
      CREATE INDEX idx_content_contributors_range
        ON content_topic_contributors(guild_id, metric_date, topic_key);
      CREATE INDEX idx_content_contributors_author
        ON content_topic_contributors(guild_id, author_hash);
      CREATE INDEX idx_content_questions_date
        ON content_question_tracker(guild_id, metric_date);
      CREATE INDEX idx_content_questions_author
        ON content_question_tracker(guild_id, author_hash);
      CREATE INDEX idx_content_responses_range
        ON content_response_times(guild_id, metric_date, channel_id);
      CREATE INDEX idx_content_fingerprints_match
        ON content_message_fingerprints(guild_id, metric_date, channel_id, content_hash);
      CREATE INDEX idx_content_fingerprints_author
        ON content_message_fingerprints(guild_id, author_hash);
      CREATE INDEX idx_content_domains_match
        ON content_domain_occurrences(guild_id, metric_date, channel_id, domain_hash);
      CREATE INDEX idx_content_domains_author
        ON content_domain_occurrences(guild_id, author_hash);
      CREATE INDEX idx_content_reacted_range
        ON content_reacted_messages(guild_id, metric_date, channel_id);
    `);
    this.applyMigration(9, `
      CREATE TABLE content_trend_cards (
        guild_id TEXT NOT NULL,
        trend_date TEXT NOT NULL,
        signal_key TEXT NOT NULL,
        card_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, trend_date, signal_key)
      ) STRICT;

      CREATE INDEX idx_content_trends_guild_date
        ON content_trend_cards(guild_id, trend_date DESC);
    `);
    this.applyMigration(10, `
      CREATE TABLE content_discovery_runs (
        guild_id TEXT NOT NULL,
        discovery_date TEXT NOT NULL,
        method TEXT NOT NULL,
        input_messages INTEGER NOT NULL,
        document_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, discovery_date)
      ) STRICT;

      CREATE TABLE content_emerging_topics (
        guild_id TEXT NOT NULL,
        discovery_date TEXT NOT NULL,
        cluster_key TEXT NOT NULL,
        label TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        document_count INTEGER NOT NULL,
        message_count INTEGER NOT NULL,
        contributor_count INTEGER NOT NULL,
        channel_count INTEGER NOT NULL,
        confidence REAL NOT NULL,
        method TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, discovery_date, cluster_key)
      ) STRICT;

      CREATE INDEX idx_content_discovery_runs_date
        ON content_discovery_runs(guild_id, discovery_date DESC);
      CREATE INDEX idx_content_emerging_date
        ON content_emerging_topics(guild_id, discovery_date DESC);
      CREATE INDEX idx_content_emerging_cluster
        ON content_emerging_topics(guild_id, cluster_key, discovery_date);
    `);
    this.applyMigration(11, `
      CREATE TABLE daily_user_hourly_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        user_id TEXT NOT NULL,
        hour_utc INTEGER NOT NULL CHECK(hour_utc BETWEEN 0 AND 23),
        messages INTEGER NOT NULL DEFAULT 0,
        voice_seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, metric_date, user_id, hour_utc)
      ) STRICT;

      CREATE INDEX idx_daily_user_member_range
        ON daily_user_metrics(guild_id, user_id, metric_date);
      CREATE INDEX idx_daily_user_hourly_member_range
        ON daily_user_hourly_metrics(guild_id, user_id, metric_date, hour_utc);
      CREATE INDEX idx_members_message_count
        ON guild_members(guild_id, message_count DESC, last_message_at DESC);
      CREATE INDEX idx_members_state
        ON guild_members(guild_id, left_at);
    `);
    this.applyMigration(12, `
      CREATE TABLE daily_member_content_metrics (
        guild_id TEXT NOT NULL,
        metric_date TEXT NOT NULL,
        user_id TEXT NOT NULL,
        analyzed_messages INTEGER NOT NULL DEFAULT 0,
        classified_messages INTEGER NOT NULL DEFAULT 0,
        positive_messages INTEGER NOT NULL DEFAULT 0,
        neutral_messages INTEGER NOT NULL DEFAULT 0,
        negative_messages INTEGER NOT NULL DEFAULT 0,
        undetermined_messages INTEGER NOT NULL DEFAULT 0,
        sentiment_score REAL NOT NULL DEFAULT 0,
        question_messages INTEGER NOT NULL DEFAULT 0,
        issue_messages INTEGER NOT NULL DEFAULT 0,
        resolved_messages INTEGER NOT NULL DEFAULT 0,
        profanity_messages INTEGER NOT NULL DEFAULT 0,
        fud_messages INTEGER NOT NULL DEFAULT 0,
        spam_messages INTEGER NOT NULL DEFAULT 0,
        scam_messages INTEGER NOT NULL DEFAULT 0,
        topics_json TEXT NOT NULL DEFAULT '{}',
        analysis_version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (guild_id, metric_date, user_id)
      ) STRICT;

      CREATE INDEX idx_member_content_user_range
        ON daily_member_content_metrics(guild_id, user_id, metric_date);
    `);
    this.applyMigration(13, `
      CREATE TABLE content_member_review_evidence (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        sentiment TEXT NOT NULL,
        sentiment_score REAL NOT NULL DEFAULT 0,
        flags_json TEXT NOT NULL DEFAULT '[]',
        topics_json TEXT NOT NULL DEFAULT '[]',
        issue_state TEXT NOT NULL DEFAULT 'none',
        evidence_json TEXT NOT NULL DEFAULT '{}',
        analysis_version INTEGER NOT NULL DEFAULT 1,
        ciphertext BLOB NOT NULL,
        iv BLOB NOT NULL,
        auth_tag BLOB NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE (guild_id, message_hash)
      ) STRICT;

      CREATE INDEX idx_member_review_user_time
        ON content_member_review_evidence(guild_id, user_id, created_at DESC);
      CREATE INDEX idx_member_review_expiry
        ON content_member_review_evidence(expires_at);
      CREATE INDEX idx_member_content_guild_range
        ON daily_member_content_metrics(guild_id, metric_date, user_id);
    `);
    this.applyMigration(14, `
      CREATE TABLE announcement_posts (
        guild_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        published_at TEXT NOT NULL,
        tracked_at TEXT NOT NULL,
        deleted_at TEXT,
        PRIMARY KEY (guild_id, message_id)
      ) STRICT;

      CREATE TABLE announcement_reactions (
        guild_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        user_hash TEXT NOT NULL,
        emoji_key TEXT NOT NULL,
        emoji_name TEXT NOT NULL,
        reaction_type INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL,
        removed_at TEXT,
        PRIMARY KEY (guild_id, message_id, user_hash, emoji_key, reaction_type),
        FOREIGN KEY (guild_id, message_id)
          REFERENCES announcement_posts(guild_id, message_id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE announcement_reaction_events (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        user_hash TEXT NOT NULL,
        emoji_key TEXT NOT NULL,
        action INTEGER NOT NULL CHECK(action IN (-1, 1)),
        event_date TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE scheduled_events (
        guild_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        channel_id TEXT,
        name TEXT NOT NULL,
        scheduled_start_at TEXT,
        scheduled_end_at TEXT,
        status TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        user_count INTEGER,
        first_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        PRIMARY KEY (guild_id, event_id)
      ) STRICT;

      CREATE TABLE scheduled_event_interest (
        guild_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        user_hash TEXT NOT NULL,
        interested_at TEXT NOT NULL,
        removed_at TEXT,
        PRIMARY KEY (guild_id, event_id, user_hash),
        FOREIGN KEY (guild_id, event_id)
          REFERENCES scheduled_events(guild_id, event_id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE scheduled_event_interest_events (
        id INTEGER PRIMARY KEY,
        guild_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        user_hash TEXT NOT NULL,
        action INTEGER NOT NULL CHECK(action IN (-1, 1)),
        event_date TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX idx_announcement_posts_range
        ON announcement_posts(guild_id, published_at, channel_id);
      CREATE INDEX idx_announcement_reactions_current
        ON announcement_reactions(guild_id, message_id, removed_at);
      CREATE INDEX idx_announcement_reaction_events_range
        ON announcement_reaction_events(guild_id, event_date, channel_id);
      CREATE INDEX idx_scheduled_events_start
        ON scheduled_events(guild_id, scheduled_start_at);
      CREATE INDEX idx_scheduled_interest_current
        ON scheduled_event_interest(guild_id, event_id, removed_at);
      CREATE INDEX idx_scheduled_interest_events_range
        ON scheduled_event_interest_events(guild_id, event_date, event_id);
    `);
    securePath(this.filePath, 0o600);
    securePath(`${this.filePath}-wal`, 0o600);
    securePath(`${this.filePath}-shm`, 0o600);
    this.importLegacyJson();
  }

  applyMigration(version, sql) {
    const existing = this.database.prepare(`
      SELECT version FROM schema_migrations WHERE version = ?
    `).get(version);
    if (existing) return;
    transaction(this.database, () => {
      this.database.exec(sql);
      this.database.prepare(`
        INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)
      `).run(version, new Date().toISOString());
    });
  }

  importLegacyJson() {
    if (!this.jsonImportPath) return;
    const imported = this.database.prepare(`
      SELECT metadata_value FROM store_metadata WHERE metadata_key = 'legacy_json_imported'
    `).get();
    if (imported) return;

    let legacy;
    try {
      legacy = JSON.parse(readFileSync(this.jsonImportPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    transaction(this.database, () => {
      for (const [guildId, guild] of Object.entries(legacy.guilds ?? {})) {
        this.setSettings(guildId, Object.assign(DEFAULT_SETTINGS(), guild.settings));
        for (const [date, day] of Object.entries(guild.days ?? {})) {
          this.database.prepare(`
            INSERT INTO daily_metrics(
              guild_id, metric_date, messages, joins, leaves, voice_seconds,
              member_count, statuses_json, activities_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(guild_id, metric_date) DO NOTHING
          `).run(
            guildId,
            date,
            day.messages ?? 0,
            day.joins ?? 0,
            day.leaves ?? 0,
            day.voiceSeconds ?? 0,
            day.memberCount ?? null,
            JSON.stringify(day.statuses ?? {}),
            JSON.stringify(day.activities ?? {}),
          );

          const userIds = new Set([
            ...Object.keys(day.users ?? {}),
            ...Object.keys(day.voiceUsers ?? {}),
            ...Object.keys(day.activityUsers ?? {}),
          ]);
          for (const userId of userIds) {
            const messages = day.users?.[userId] ?? 0;
            const voiceSeconds = day.voiceUsers?.[userId] ?? 0;
            this.database.prepare(`
              INSERT INTO daily_user_metrics(
                guild_id, metric_date, user_id, messages, voice_seconds, activities_json
              ) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(guild_id, metric_date, user_id) DO NOTHING
            `).run(
              guildId,
              date,
              userId,
              messages,
              voiceSeconds,
              JSON.stringify(day.activityUsers?.[userId] ?? {}),
            );
            this.database.prepare(`
              INSERT INTO guild_members(
                guild_id, user_id, first_seen, last_message_at, message_count,
                current_roles_json, created_at, updated_at
              ) VALUES (?, ?, NULL, ?, ?, '[]', ?, ?)
              ON CONFLICT(guild_id, user_id) DO UPDATE SET
                last_message_at = CASE
                  WHEN excluded.last_message_at > COALESCE(guild_members.last_message_at, '')
                  THEN excluded.last_message_at ELSE guild_members.last_message_at END,
                message_count = guild_members.message_count + excluded.message_count,
                updated_at = excluded.updated_at
            `).run(
              guildId,
              userId,
              messages ? `${date}T23:59:59.999Z` : null,
              messages,
              new Date().toISOString(),
              new Date().toISOString(),
            );
          }

          const channelIds = new Set([
            ...Object.keys(day.channels ?? {}),
            ...Object.keys(day.voiceChannels ?? {}),
          ]);
          for (const channelId of channelIds) {
            this.database.prepare(`
              INSERT INTO daily_channel_metrics(
                guild_id, metric_date, channel_id, messages, voice_seconds
              ) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(guild_id, metric_date, channel_id) DO NOTHING
            `).run(
              guildId,
              date,
              channelId,
              day.channels?.[channelId] ?? 0,
              day.voiceChannels?.[channelId] ?? 0,
            );
          }
        }
      }
      this.database.prepare(`
        INSERT INTO store_metadata(metadata_key, metadata_value) VALUES ('legacy_json_imported', ?)
      `).run(new Date().toISOString());
    });
  }

  ensureDay(guildId, date = new Date()) {
    const day = utcDay(date);
    this.database.prepare(`
      INSERT OR IGNORE INTO daily_metrics(guild_id, metric_date) VALUES (?, ?)
    `).run(guildId, day);
    return day;
  }

  getSettings(guildId) {
    const row = this.database.prepare(`
      SELECT settings_json FROM guild_settings WHERE guild_id = ?
    `).get(guildId);
    const settings = Object.assign(DEFAULT_SETTINGS(), parseJson(row?.settings_json));
    settings.kpis = normalizeKpiSettings(settings.kpis);
    settings.analytics = normalizeAnalyticsSettings(settings.analytics);
    settings.engagement = normalizeEngagementSettings(settings.engagement);
    return settings;
  }

  setSettings(guildId, settings) {
    const normalized = Object.assign(DEFAULT_SETTINGS(), settings);
    normalized.kpis = normalizeKpiSettings(normalized.kpis);
    normalized.analytics = normalizeAnalyticsSettings(normalized.analytics);
    normalized.engagement = normalizeEngagementSettings(normalized.engagement);
    this.database.prepare(`
      INSERT INTO guild_settings(guild_id, settings_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET
        settings_json = excluded.settings_json,
        updated_at = excluded.updated_at
    `).run(guildId, JSON.stringify(normalized), new Date().toISOString());
  }

  async updateSettings(guildId, patch) {
    this.setSettings(guildId, Object.assign(this.getSettings(guildId), patch));
  }

  async recordAnnouncementPost({
    guildId,
    messageId,
    channelId,
    publishedAt = new Date(),
    trackedAt = new Date(),
  }) {
    const published = toIso(publishedAt);
    const tracked = toIso(trackedAt);
    this.database.prepare(`
      INSERT INTO announcement_posts(
        guild_id, message_id, channel_id, published_at, tracked_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, message_id) DO UPDATE SET
        channel_id = excluded.channel_id,
        published_at = MIN(announcement_posts.published_at, excluded.published_at),
        deleted_at = NULL
    `).run(guildId, messageId, channelId, published, tracked);
  }

  async markAnnouncementPostDeleted(guildId, messageId, deletedAt = new Date()) {
    this.database.prepare(`
      UPDATE announcement_posts SET deleted_at = ?
      WHERE guild_id = ? AND message_id = ?
    `).run(toIso(deletedAt), guildId, messageId);
  }

  async recordAnnouncementReaction({
    guildId,
    messageId,
    channelId,
    userId,
    emojiKey,
    emojiName,
    reactionType = 0,
    action = 'add',
    occurredAt = new Date(),
    publishedAt = new Date(),
  }) {
    const timestamp = toIso(occurredAt);
    const userHash = stableHash(guildId, userId);
    const normalizedType = Number(reactionType) === 1 ? 1 : 0;
    const adding = action !== 'remove';
    let changed = false;
    transaction(this.database, () => {
      this.database.prepare(`
        INSERT INTO announcement_posts(
          guild_id, message_id, channel_id, published_at, tracked_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, message_id) DO UPDATE SET
          channel_id = excluded.channel_id,
          published_at = MIN(announcement_posts.published_at, excluded.published_at),
          deleted_at = NULL
      `).run(
        guildId,
        messageId,
        channelId,
        toIso(publishedAt),
        timestamp,
      );
      const existing = this.database.prepare(`
        SELECT removed_at AS removedAt
        FROM announcement_reactions
        WHERE guild_id = ? AND message_id = ? AND user_hash = ?
          AND emoji_key = ? AND reaction_type = ?
      `).get(guildId, messageId, userHash, emojiKey, normalizedType);
      if (adding) {
        if (existing && !existing.removedAt) return;
        this.database.prepare(`
          INSERT INTO announcement_reactions(
            guild_id, message_id, user_hash, emoji_key, emoji_name,
            reaction_type, added_at, removed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(guild_id, message_id, user_hash, emoji_key, reaction_type)
          DO UPDATE SET
            emoji_name = excluded.emoji_name,
            added_at = excluded.added_at,
            removed_at = NULL
        `).run(
          guildId,
          messageId,
          userHash,
          emojiKey,
          String(emojiName ?? emojiKey).slice(0, 100),
          normalizedType,
          timestamp,
        );
      } else {
        if (!existing || existing.removedAt) return;
        this.database.prepare(`
          UPDATE announcement_reactions SET removed_at = ?
          WHERE guild_id = ? AND message_id = ? AND user_hash = ?
            AND emoji_key = ? AND reaction_type = ?
        `).run(timestamp, guildId, messageId, userHash, emojiKey, normalizedType);
      }
      this.database.prepare(`
        INSERT INTO announcement_reaction_events(
          guild_id, message_id, channel_id, user_hash, emoji_key,
          action, event_date, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        guildId,
        messageId,
        channelId,
        userHash,
        emojiKey,
        adding ? 1 : -1,
        utcDay(occurredAt),
        timestamp,
      );
      changed = true;
    });
    return changed;
  }

  async removeAnnouncementReactions({
    guildId,
    messageId,
    channelId,
    emojiKey = null,
    occurredAt = new Date(),
  }) {
    const timestamp = toIso(occurredAt);
    const rows = this.database.prepare(`
      SELECT user_hash AS userHash, emoji_key AS emojiKey,
             reaction_type AS reactionType
      FROM announcement_reactions
      WHERE guild_id = ? AND message_id = ? AND removed_at IS NULL
        ${emojiKey ? 'AND emoji_key = ?' : ''}
    `).all(...(emojiKey
      ? [guildId, messageId, emojiKey]
      : [guildId, messageId]));
    transaction(this.database, () => {
      for (const row of rows) {
        this.database.prepare(`
          UPDATE announcement_reactions SET removed_at = ?
          WHERE guild_id = ? AND message_id = ? AND user_hash = ?
            AND emoji_key = ? AND reaction_type = ?
        `).run(
          timestamp,
          guildId,
          messageId,
          row.userHash,
          row.emojiKey,
          row.reactionType,
        );
        this.database.prepare(`
          INSERT INTO announcement_reaction_events(
            guild_id, message_id, channel_id, user_hash, emoji_key,
            action, event_date, occurred_at
          ) VALUES (?, ?, ?, ?, ?, -1, ?, ?)
        `).run(
          guildId,
          messageId,
          channelId,
          row.userHash,
          row.emojiKey,
          utcDay(occurredAt),
          timestamp,
        );
      }
    });
    return rows.length;
  }

  async recordScheduledEvent({
    guildId,
    eventId,
    channelId = null,
    name = 'Scheduled event',
    scheduledStartAt = null,
    scheduledEndAt = null,
    status = 'UNKNOWN',
    entityType = 'UNKNOWN',
    userCount = null,
    observedAt = new Date(),
    deleted = false,
  }) {
    const timestamp = toIso(observedAt);
    const count = Number.isInteger(userCount) && userCount >= 0 ? userCount : null;
    this.database.prepare(`
      INSERT INTO scheduled_events(
        guild_id, event_id, channel_id, name, scheduled_start_at,
        scheduled_end_at, status, entity_type, user_count,
        first_seen_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, event_id) DO UPDATE SET
        channel_id = excluded.channel_id,
        name = excluded.name,
        scheduled_start_at = excluded.scheduled_start_at,
        scheduled_end_at = excluded.scheduled_end_at,
        status = excluded.status,
        entity_type = excluded.entity_type,
        user_count = COALESCE(excluded.user_count, scheduled_events.user_count),
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at
    `).run(
      guildId,
      eventId,
      channelId,
      String(name ?? 'Scheduled event').slice(0, 100),
      scheduledStartAt ? toIso(scheduledStartAt) : null,
      scheduledEndAt ? toIso(scheduledEndAt) : null,
      String(status),
      String(entityType),
      count,
      timestamp,
      timestamp,
      deleted ? timestamp : null,
    );
  }

  async recordScheduledEventInterest({
    guildId,
    eventId,
    userId,
    action = 'add',
    occurredAt = new Date(),
  }) {
    const timestamp = toIso(occurredAt);
    const userHash = stableHash(guildId, userId);
    const adding = action !== 'remove';
    let changed = false;
    transaction(this.database, () => {
      const event = this.database.prepare(`
        SELECT 1 FROM scheduled_events WHERE guild_id = ? AND event_id = ?
      `).get(guildId, eventId);
      if (!event) {
        this.database.prepare(`
          INSERT INTO scheduled_events(
            guild_id, event_id, name, status, entity_type,
            first_seen_at, updated_at
          ) VALUES (?, ?, 'Scheduled event', 'UNKNOWN', 'UNKNOWN', ?, ?)
        `).run(guildId, eventId, timestamp, timestamp);
      }
      const existing = this.database.prepare(`
        SELECT removed_at AS removedAt FROM scheduled_event_interest
        WHERE guild_id = ? AND event_id = ? AND user_hash = ?
      `).get(guildId, eventId, userHash);
      if (adding) {
        if (existing && !existing.removedAt) return;
        this.database.prepare(`
          INSERT INTO scheduled_event_interest(
            guild_id, event_id, user_hash, interested_at, removed_at
          ) VALUES (?, ?, ?, ?, NULL)
          ON CONFLICT(guild_id, event_id, user_hash) DO UPDATE SET
            interested_at = excluded.interested_at,
            removed_at = NULL
        `).run(guildId, eventId, userHash, timestamp);
      } else {
        if (!existing || existing.removedAt) return;
        this.database.prepare(`
          UPDATE scheduled_event_interest SET removed_at = ?
          WHERE guild_id = ? AND event_id = ? AND user_hash = ?
        `).run(timestamp, guildId, eventId, userHash);
      }
      this.database.prepare(`
        INSERT INTO scheduled_event_interest_events(
          guild_id, event_id, user_hash, action, event_date, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        guildId,
        eventId,
        userHash,
        adding ? 1 : -1,
        utcDay(occurredAt),
        timestamp,
      );
      changed = true;
    });
    return changed;
  }

  engagementReport(guildId, days = 30, now = new Date()) {
    const rangeDays = Math.max(1, Math.min(365, Math.round(Number(days) || 30)));
    const end = utcDay(now);
    const dates = [...includedDays(rangeDays, now)].sort();
    const start = dates[0];
    const reactionEvents = this.database.prepare(`
      SELECT event_date AS date, action, user_hash AS userHash
      FROM announcement_reaction_events
      WHERE guild_id = ? AND event_date BETWEEN ? AND ?
    `).all(guildId, start, end);
    const interestEvents = this.database.prepare(`
      SELECT event_date AS date, event_id AS eventId, action, user_hash AS userHash
      FROM scheduled_event_interest_events
      WHERE guild_id = ? AND event_date BETWEEN ? AND ?
    `).all(guildId, start, end);
    const daily = dates.map((date) => {
      const reactions = reactionEvents.filter((row) => row.date === date);
      const interests = interestEvents.filter((row) => row.date === date);
      return {
        date,
        reactionAdds: reactions.filter((row) => row.action === 1).length,
        reactionRemoves: reactions.filter((row) => row.action === -1).length,
        uniqueReactors: new Set(
          reactions.filter((row) => row.action === 1).map((row) => row.userHash),
        ).size,
        interestAdds: interests.filter((row) => row.action === 1).length,
        interestRemoves: interests.filter((row) => row.action === -1).length,
      };
    });
    const postRows = this.database.prepare(`
      SELECT posts.message_id AS messageId, posts.channel_id AS channelId,
             posts.published_at AS publishedAt, posts.deleted_at AS deletedAt,
             COUNT(reactions.user_hash) AS reactions,
             COUNT(DISTINCT reactions.user_hash) AS uniqueReactors
      FROM announcement_posts AS posts
      LEFT JOIN announcement_reactions AS reactions
        ON reactions.guild_id = posts.guild_id
       AND reactions.message_id = posts.message_id
       AND reactions.removed_at IS NULL
      WHERE posts.guild_id = ?
        AND substr(posts.published_at, 1, 10) BETWEEN ? AND ?
      GROUP BY posts.message_id, posts.channel_id, posts.published_at, posts.deleted_at
      ORDER BY reactions DESC, uniqueReactors DESC, posts.published_at DESC
      LIMIT 200
    `).all(guildId, start, end).map((row) => ({
      ...row,
      reactions: Number(row.reactions),
      uniqueReactors: Number(row.uniqueReactors),
      emojis: this.database.prepare(`
        SELECT emoji_key AS key, emoji_name AS name, COUNT(*) AS count
        FROM announcement_reactions
        WHERE guild_id = ? AND message_id = ? AND removed_at IS NULL
        GROUP BY emoji_key, emoji_name
        ORDER BY count DESC, emoji_name
      `).all(guildId, row.messageId).map((emoji) => ({
        ...emoji,
        count: Number(emoji.count),
      })),
    }));
    const eventRows = this.database.prepare(`
      SELECT events.event_id AS eventId, events.channel_id AS channelId,
             events.name, events.scheduled_start_at AS scheduledStartAt,
             events.scheduled_end_at AS scheduledEndAt, events.status,
             events.entity_type AS entityType, events.user_count AS userCount,
             events.deleted_at AS deletedAt,
             COUNT(interest.user_hash) AS trackedInterest
      FROM scheduled_events AS events
      LEFT JOIN scheduled_event_interest AS interest
        ON interest.guild_id = events.guild_id
       AND interest.event_id = events.event_id
       AND interest.removed_at IS NULL
      WHERE events.guild_id = ?
      GROUP BY events.event_id, events.channel_id, events.name,
               events.scheduled_start_at, events.scheduled_end_at,
               events.status, events.entity_type, events.user_count, events.deleted_at
      ORDER BY
        CASE WHEN events.status IN ('1', '2', 'SCHEDULED', 'ACTIVE') THEN 0 ELSE 1 END,
        CASE WHEN events.status IN ('1', '2', 'SCHEDULED', 'ACTIVE')
          THEN events.scheduled_start_at END,
        events.scheduled_start_at DESC
      LIMIT 100
    `).all(guildId).map((row) => ({
      ...row,
      currentInterest: row.userCount === null
        ? Number(row.trackedInterest)
        : Number(row.userCount),
      trackedInterest: Number(row.trackedInterest),
      interestAdds: interestEvents
        .filter((event) => event.eventId === row.eventId && event.action === 1).length,
      interestRemoves: interestEvents
        .filter((event) => event.eventId === row.eventId && event.action === -1).length,
    }));
    const reactionAdds = reactionEvents.filter((row) => row.action === 1);
    const interestAdds = interestEvents.filter((row) => row.action === 1);
    const postSummary = this.database.prepare(`
      SELECT COUNT(*) AS posts,
             SUM(CASE WHEN EXISTS (
               SELECT 1 FROM announcement_reactions AS reactions
               WHERE reactions.guild_id = posts.guild_id
                 AND reactions.message_id = posts.message_id
                 AND reactions.removed_at IS NULL
             ) THEN 1 ELSE 0 END) AS reactedPosts
      FROM announcement_posts AS posts
      WHERE posts.guild_id = ?
        AND substr(posts.published_at, 1, 10) BETWEEN ? AND ?
    `).get(guildId, start, end);
    const postCount = Number(postSummary.posts);
    const reactedPosts = Number(postSummary.reactedPosts);
    return {
      period: { start, end, days: rangeDays },
      totals: {
        posts: postCount,
        reactedPosts,
        reactionAdds: reactionAdds.length,
        reactionRemoves: reactionEvents.length - reactionAdds.length,
        uniqueReactors: new Set(reactionAdds.map((row) => row.userHash)).size,
        reactionReach: postCount ? reactedPosts / postCount : 0,
        interestAdds: interestAdds.length,
        interestRemoves: interestEvents.length - interestAdds.length,
        currentEventInterest: eventRows
          .filter((event) => ['1', '2', 'SCHEDULED', 'ACTIVE'].includes(event.status))
          .reduce(
          (total, event) => total + event.currentInterest,
          0,
        ),
      },
      daily,
      posts: postRows,
      events: eventRows,
    };
  }

  ensureDefaultTopics(guildId) {
    const count = this.database.prepare(`
      SELECT COUNT(*) AS count FROM topic_definitions WHERE guild_id = ?
    `).get(guildId).count;
    if (count) return;
    const timestamp = new Date().toISOString();
    transaction(this.database, () => {
      for (const topic of DEFAULT_TOPIC_DEFINITIONS) {
        this.database.prepare(`
          INSERT INTO topic_definitions(
            guild_id, topic_key, label, terms_json, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(
          guildId,
          topic.key,
          topic.label,
          JSON.stringify(topic.terms),
          timestamp,
          timestamp,
        );
      }
    });
  }

  listTopicDefinitions(guildId, { includeDisabled = false } = {}) {
    this.ensureDefaultTopics(guildId);
    const rows = this.database.prepare(`
      SELECT topic_key AS topicKey, label, terms_json AS termsJson,
             enabled, created_at AS createdAt, updated_at AS updatedAt
      FROM topic_definitions
      WHERE guild_id = ? ${includeDisabled ? '' : 'AND enabled = 1'}
      ORDER BY label COLLATE NOCASE, topic_key
    `).all(guildId);
    return rows.map((row) => ({
      key: row.topicKey,
      label: row.label,
      terms: parseJson(row.termsJson, []),
      enabled: Boolean(row.enabled),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  async upsertTopicDefinition(guildId, {
    key,
    label,
    terms,
    enabled = true,
  }) {
    const topicKey = String(key ?? '').trim().toLowerCase().replaceAll(/[^a-z0-9_]+/g, '_');
    const topicLabel = String(label ?? '').trim().slice(0, 60);
    const topicTerms = [...new Set((Array.isArray(terms) ? terms : [])
      .map((term) => String(term).trim().toLowerCase())
      .filter(Boolean))]
      .slice(0, 50);
    if (!/^[a-z0-9][a-z0-9_]{1,39}$/.test(topicKey)) {
      throw new Error('Topic key must contain 2-40 lowercase letters, numbers, or underscores.');
    }
    if (!topicLabel) throw new Error('Enter a topic label.');
    if (!topicTerms.length) throw new Error('Enter at least one topic term.');
    const timestamp = new Date().toISOString();
    this.database.prepare(`
      INSERT INTO topic_definitions(
        guild_id, topic_key, label, terms_json, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, topic_key) DO UPDATE SET
        label = excluded.label,
        terms_json = excluded.terms_json,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(
      guildId,
      topicKey,
      topicLabel,
      JSON.stringify(topicTerms),
      enabled ? 1 : 0,
      timestamp,
      timestamp,
    );
    return this.listTopicDefinitions(guildId, { includeDisabled: true })
      .find((topic) => topic.key === topicKey);
  }

  async setTopicDefinitionEnabled(guildId, key, enabled) {
    const result = this.database.prepare(`
      UPDATE topic_definitions SET enabled = ?, updated_at = ?
      WHERE guild_id = ? AND topic_key = ?
    `).run(enabled ? 1 : 0, new Date().toISOString(), guildId, key);
    if (!result.changes) throw new Error('Topic not found.');
  }

  isExcluded(guildId, { channelId, userId, roleIds = [] } = {}) {
    const settings = this.getSettings(guildId);
    return (
      (channelId && settings.excludedChannels.includes(channelId)) ||
      (userId && settings.excludedMembers.includes(userId)) ||
      roleIds.some((roleId) => settings.excludedRoles.includes(roleId))
    );
  }

  async syncMember(guildId, userId, {
    firstSeen = null,
    currentRoles = [],
    observedAt = new Date(),
    source = 'gateway',
  } = {}) {
    const timestamp = toIso(observedAt);
    transaction(this.database, () => {
      const existing = this.database.prepare(`
        SELECT current_roles_json FROM guild_members WHERE guild_id = ? AND user_id = ?
      `).get(guildId, userId);
      const previousRoles = new Set(parseJson(existing?.current_roles_json, []));
      const nextRoles = new Set(currentRoles.filter((roleId) => roleId !== guildId));

      this.database.prepare(`
        INSERT INTO guild_members(
          guild_id, user_id, first_seen, current_roles_json, created_at, updated_at, left_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(guild_id, user_id) DO UPDATE SET
          first_seen = COALESCE(guild_members.first_seen, excluded.first_seen),
          current_roles_json = excluded.current_roles_json,
          left_at = NULL,
          updated_at = excluded.updated_at
      `).run(
        guildId,
        userId,
        firstSeen ? toIso(firstSeen) : null,
        JSON.stringify([...nextRoles]),
        timestamp,
        timestamp,
      );

      for (const roleId of nextRoles) {
        if (previousRoles.has(roleId)) continue;
        this.database.prepare(`
          INSERT INTO role_history(guild_id, user_id, role_id, granted_at, source)
          VALUES (?, ?, ?, ?, ?)
        `).run(guildId, userId, roleId, timestamp, source);
      }
      for (const roleId of previousRoles) {
        if (nextRoles.has(roleId)) continue;
        this.database.prepare(`
          UPDATE role_history SET removed_at = ?
          WHERE id = (
            SELECT id FROM role_history
            WHERE guild_id = ? AND user_id = ? AND role_id = ? AND removed_at IS NULL
            ORDER BY granted_at DESC LIMIT 1
          )
        `).run(timestamp, guildId, userId, roleId);
      }
    });
  }

  async markMemberLeft(guildId, userId, date = new Date()) {
    const timestamp = toIso(date);
    transaction(this.database, () => {
      this.database.prepare(`
        UPDATE guild_members
        SET left_at = ?, current_roles_json = '[]', updated_at = ?
        WHERE guild_id = ? AND user_id = ?
      `).run(timestamp, timestamp, guildId, userId);
      this.database.prepare(`
        UPDATE role_history SET removed_at = ?
        WHERE guild_id = ? AND user_id = ? AND removed_at IS NULL
      `).run(timestamp, guildId, userId);
    });
  }

  getMemberProfile(guildId, userId) {
    const member = this.database.prepare(`
      SELECT guild_id, user_id, first_seen, last_message_at, message_count,
             left_at, current_roles_json
      FROM guild_members WHERE guild_id = ? AND user_id = ?
    `).get(guildId, userId);
    if (!member) return null;
    return {
      guildId: member.guild_id,
      userId: member.user_id,
      firstSeen: member.first_seen,
      lastMessageAt: member.last_message_at,
      messageCount: member.message_count,
      leftAt: member.left_at,
      currentRoles: parseJson(member.current_roles_json, []),
      channelsPostedIn: this.database.prepare(`
        SELECT channel_id FROM member_channels
        WHERE guild_id = ? AND user_id = ? ORDER BY first_posted_at
      `).all(guildId, userId).map((row) => row.channel_id),
      roleHistory: this.database.prepare(`
        SELECT role_id AS roleId, granted_at AS grantedAt,
               removed_at AS removedAt, source
        FROM role_history
        WHERE guild_id = ? AND user_id = ?
        ORDER BY granted_at
      `).all(guildId, userId),
    };
  }

  getMemberContentAnalytics(
    guildId,
    userId,
    days = 30,
    now = new Date(),
    trackedMessages = 0,
  ) {
    const selectedDays = Math.max(1, Math.min(365, Number(days) || 30));
    const [start, end] = this.dateRange(selectedDays, now);
    const trendStart = shiftUtcDate(end, -13);
    const queryStart = start < trendStart ? start : trendStart;
    const rows = this.database.prepare(`
      SELECT metric_date AS date, analyzed_messages AS analyzedMessages,
             classified_messages AS classifiedMessages,
             positive_messages AS positiveMessages,
             neutral_messages AS neutralMessages,
             negative_messages AS negativeMessages,
             undetermined_messages AS undeterminedMessages,
             sentiment_score AS sentimentScore,
             question_messages AS questionMessages,
             issue_messages AS issueMessages,
             resolved_messages AS resolvedMessages,
             profanity_messages AS profanityMessages,
             fud_messages AS fudMessages,
             spam_messages AS spamMessages,
             scam_messages AS scamMessages,
             topics_json AS topicsJson,
             analysis_version AS analysisVersion
      FROM daily_member_content_metrics
      WHERE guild_id = ? AND user_id = ? AND metric_date BETWEEN ? AND ?
      ORDER BY metric_date
    `).all(guildId, userId, queryStart, end);
    const empty = () => ({
      analyzedMessages: 0,
      classifiedMessages: 0,
      positiveMessages: 0,
      neutralMessages: 0,
      negativeMessages: 0,
      undeterminedMessages: 0,
      sentimentScore: 0,
      questionMessages: 0,
      issueMessages: 0,
      resolvedMessages: 0,
      profanityMessages: 0,
      fudMessages: 0,
      spamMessages: 0,
      scamMessages: 0,
      topics: {},
      analysisVersion: 0,
    });
    const rollup = (selected) => selected.reduce((total, row) => {
      for (const key of [
        'analyzedMessages',
        'classifiedMessages',
        'positiveMessages',
        'neutralMessages',
        'negativeMessages',
        'undeterminedMessages',
        'sentimentScore',
        'questionMessages',
        'issueMessages',
        'resolvedMessages',
        'profanityMessages',
        'fudMessages',
        'spamMessages',
        'scamMessages',
      ]) total[key] += Number(row[key] ?? 0);
      mergeMap(total.topics, parseJson(row.topicsJson));
      total.analysisVersion = Math.max(total.analysisVersion, Number(row.analysisVersion) || 0);
      return total;
    }, empty());
    const selected = rollup(rows.filter((row) => row.date >= start));
    const previousEnd = shiftUtcDate(end, -7);
    const previousStart = shiftUtcDate(end, -13);
    const latestStart = shiftUtcDate(end, -6);
    const previous = rollup(rows.filter(
      (row) => row.date >= previousStart && row.date <= previousEnd,
    ));
    const latest = rollup(rows.filter((row) => row.date >= latestStart));
    const sentimentIndex = (value) => value.classifiedMessages
      ? ((value.positiveMessages - value.negativeMessages) / value.classifiedMessages) * 100
      : null;
    const previousIndex = sentimentIndex(previous);
    const latestIndex = sentimentIndex(latest);
    const trendDelta = previous.classifiedMessages >= 5 && latest.classifiedMessages >= 5
      ? latestIndex - previousIndex
      : null;
    const trend = trendDelta === null
      ? 'insufficient'
      : trendDelta >= 5
        ? 'improving'
        : trendDelta <= -5
          ? 'declining'
          : 'stable';
    const minimumSample = 10;
    const hasSufficientSample = selected.analyzedMessages >= minimumSample;
    const sentimentCounts = [
      ['positive', selected.positiveMessages],
      ['neutral', selected.neutralMessages],
      ['negative', selected.negativeMessages],
    ];
    const dominantSentiment = hasSufficientSample && selected.classifiedMessages
      ? [...sentimentCounts].sort((left, right) => right[1] - left[1])[0][0]
      : null;
    return {
      period: { days: selectedDays, start, end },
      minimumSample,
      hasSufficientSample,
      analyzedMessages: selected.analyzedMessages,
      classifiedMessages: selected.classifiedMessages,
      undeterminedMessages: selected.undeterminedMessages,
      coveragePercent: trackedMessages
        ? Math.min(100, (selected.analyzedMessages / trackedMessages) * 100)
        : 0,
      classificationPercent: selected.analyzedMessages
        ? (selected.classifiedMessages / selected.analyzedMessages) * 100
        : 0,
      sentiment: {
        positive: selected.positiveMessages,
        neutral: selected.neutralMessages,
        negative: selected.negativeMessages,
        positivePercent: selected.classifiedMessages
          ? (selected.positiveMessages / selected.classifiedMessages) * 100
          : 0,
        neutralPercent: selected.classifiedMessages
          ? (selected.neutralMessages / selected.classifiedMessages) * 100
          : 0,
        negativePercent: selected.classifiedMessages
          ? (selected.negativeMessages / selected.classifiedMessages) * 100
          : 0,
        index: sentimentIndex(selected),
        dominant: dominantSentiment,
        trend,
        trendDelta,
      },
      signals: {
        profanity: selected.profanityMessages,
        fud: selected.fudMessages,
        spam: selected.spamMessages,
        scam: selected.scamMessages,
      },
      intent: {
        questions: selected.questionMessages,
        issues: selected.issueMessages,
        resolutions: selected.resolvedMessages,
      },
      topics: Object.entries(selected.topics)
        .map(([key, messages]) => ({ key, messages: Number(messages) }))
        .sort((left, right) => right.messages - left.messages),
      analysisVersion: selected.analysisVersion,
    };
  }

  listContentRiskMembers(guildId, days = 7, now = new Date(), limit = 5) {
    const [start, end] = this.dateRange(
      Math.max(1, Math.min(30, Number(days) || 7)),
      now,
    );
    return this.database.prepare(`
      WITH rollup AS (
        SELECT user_id AS userId,
               SUM(analyzed_messages) AS analyzedMessages,
               SUM(negative_messages) AS negativeMessages,
               SUM(profanity_messages) AS profanityMessages,
               SUM(fud_messages) AS fudMessages,
               SUM(spam_messages) AS spamMessages,
               SUM(scam_messages) AS scamMessages,
               MAX(analysis_version) AS analysisVersion,
               MAX(metric_date) AS latestDate
        FROM daily_member_content_metrics
        WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
        GROUP BY user_id
      )
      SELECT *,
             (
               scamMessages * 6
               + fudMessages * 4
               + spamMessages * 3
               + profanityMessages
               + negativeMessages * 0.5
             ) AS riskScore
      FROM rollup
      WHERE scamMessages + fudMessages + spamMessages > 0
         OR profanityMessages >= 3
         OR (
           negativeMessages >= 3
           AND negativeMessages * 1.0 / MAX(1, analyzedMessages) >= 0.6
         )
      ORDER BY riskScore DESC, latestDate DESC, userId
      LIMIT ?
    `).all(
      guildId,
      start,
      end,
      Math.max(1, Math.min(25, Number(limit) || 5)),
    ).map((row) => {
      const values = Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          key === 'userId' || key === 'latestDate' ? value : Number(value),
        ]),
      );
      const level = values.scamMessages >= 1 || values.fudMessages >= 2
        ? 'urgent'
        : values.fudMessages >= 1
          || values.spamMessages >= 1
          || values.negativeMessages >= 5
          ? 'elevated'
          : 'watch';
      return {
        ...values,
        level,
        negativePercent: values.analyzedMessages
          ? (values.negativeMessages / values.analyzedMessages) * 100
          : 0,
      };
    });
  }

  getMemberAnalytics(guildId, userId, days = 30, now = new Date()) {
    const profile = this.getMemberProfile(guildId, userId);
    if (!profile) return null;
    const selectedDays = Math.max(1, Math.min(365, Number(days) || 30));
    const [start, end] = this.dateRange(selectedDays, now);
    const dailyRows = this.database.prepare(`
      SELECT metric_date AS date, messages, voice_seconds AS voiceSeconds,
             activities_json AS activitiesJson
      FROM daily_user_metrics
      WHERE guild_id = ? AND user_id = ? AND metric_date BETWEEN ? AND ?
      ORDER BY metric_date
    `).all(guildId, userId, start, end);
    const dailyByDate = new Map(dailyRows.map((row) => [row.date, row]));
    const daily = [...includedDays(selectedDays, now)].sort().map((date) => {
      const row = dailyByDate.get(date);
      return {
        date,
        messages: Number(row?.messages ?? 0),
        voiceSeconds: Number(row?.voiceSeconds ?? 0),
      };
    });
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      messages: 0,
      voiceSeconds: 0,
    }));
    for (const row of this.database.prepare(`
      SELECT hour_utc AS hour, SUM(messages) AS messages,
             SUM(voice_seconds) AS voiceSeconds
      FROM daily_user_hourly_metrics
      WHERE guild_id = ? AND user_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY hour_utc
      ORDER BY hour_utc
    `).all(guildId, userId, start, end)) {
      hours[row.hour] = {
        hour: Number(row.hour),
        messages: Number(row.messages),
        voiceSeconds: Number(row.voiceSeconds),
      };
    }
    const activities = {};
    for (const row of dailyRows) mergeMap(activities, parseJson(row.activitiesJson));
    const channels = this.database.prepare(`
      SELECT channel_id AS channelId, first_posted_at AS firstPostedAt,
             last_posted_at AS lastPostedAt, message_count AS messageCount
      FROM member_channels
      WHERE guild_id = ? AND user_id = ?
      ORDER BY message_count DESC, last_posted_at DESC
    `).all(guildId, userId);
    const retained = this.database.prepare(`
      SELECT COALESCE(SUM(messages), 0) AS messages,
             COALESCE(SUM(voice_seconds), 0) AS voiceSeconds,
             MIN(metric_date) AS firstDate, MAX(metric_date) AS lastDate,
             COUNT(*) AS recordedDays
      FROM daily_user_metrics
      WHERE guild_id = ? AND user_id = ?
    `).get(guildId, userId);
    const totals = daily.reduce((result, row) => ({
      messages: result.messages + row.messages,
      voiceSeconds: result.voiceSeconds + row.voiceSeconds,
      activeDays: result.activeDays + (row.messages || row.voiceSeconds ? 1 : 0),
      messageDays: result.messageDays + (row.messages ? 1 : 0),
      voiceDays: result.voiceDays + (row.voiceSeconds ? 1 : 0),
    }), {
      messages: 0,
      voiceSeconds: 0,
      activeDays: 0,
      messageDays: 0,
      voiceDays: 0,
    });
    let longestStreak = 0;
    let currentStreak = 0;
    for (const row of daily) {
      currentStreak = row.messages || row.voiceSeconds ? currentStreak + 1 : 0;
      longestStreak = Math.max(longestStreak, currentStreak);
    }
    const activeDays = daily.filter((row) => row.messages || row.voiceSeconds);
    const bestMessageDay = [...daily].sort((left, right) => right.messages - left.messages)[0];
    const bestVoiceDay = [...daily].sort((left, right) => right.voiceSeconds - left.voiceSeconds)[0];
    const peakMessageHour = [...hours].sort((left, right) => right.messages - left.messages)[0];
    const peakVoiceHour = [...hours].sort((left, right) => right.voiceSeconds - left.voiceSeconds)[0];
    return {
      ...profile,
      period: { days: selectedDays, start, end },
      daily,
      hours,
      channels,
      activities: Object.entries(activities)
        .map(([name, seconds]) => ({ name, seconds: Number(seconds) }))
        .sort((left, right) => right.seconds - left.seconds),
      totals,
      retained: {
        messages: Number(retained.messages),
        voiceSeconds: Number(retained.voiceSeconds),
        firstDate: retained.firstDate,
        lastDate: retained.lastDate,
        recordedDays: Number(retained.recordedDays),
      },
      longestStreak,
      currentStreak,
      bestMessageDay: bestMessageDay?.messages ? bestMessageDay : null,
      bestVoiceDay: bestVoiceDay?.voiceSeconds ? bestVoiceDay : null,
      peakMessageHour: peakMessageHour?.messages ? peakMessageHour : null,
      peakVoiceHour: peakVoiceHour?.voiceSeconds ? peakVoiceHour : null,
      averageMessagesPerActiveDay: activeDays.length
        ? totals.messages / activeDays.length
        : 0,
      averageVoiceSecondsPerActiveDay: activeDays.length
        ? totals.voiceSeconds / activeDays.length
        : 0,
      content: this.getMemberContentAnalytics(
        guildId,
        userId,
        selectedDays,
        now,
        totals.messages,
      ),
    };
  }

  countMemberProfiles(guildId) {
    return Number(this.database.prepare(`
      SELECT COUNT(*) AS count FROM guild_members WHERE guild_id = ?
    `).get(guildId).count);
  }

  queryMemberAudience(guildId, criteria = {}) {
    const periodA = criteria.periodA ?? {};
    const periodB = criteria.periodB ?? {};
    const member = criteria.member ?? {};
    const comparison = criteria.comparison ?? {};
    const date = (value, fallback) => (
      /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? value : fallback
    );
    const today = new Date().toISOString().slice(0, 10);
    const query = {
      periodA: {
        ...periodA,
        from: date(periodA.from, today),
        to: date(periodA.to, today),
      },
      periodB: {
        ...periodB,
        from: date(periodB.from, today),
        to: date(periodB.to, today),
      },
      member: {
        state: ['all', 'active', 'left'].includes(member.state) ? member.state : 'active',
        role: String(member.role ?? ''),
        joinedFrom: date(member.joinedFrom, null),
        joinedTo: date(member.joinedTo, null),
      },
      comparison,
      sort: criteria.sort,
      direction: criteria.direction === 'asc' ? 'ASC' : 'DESC',
      limit: Math.max(1, Math.min(25_000, Math.round(Number(criteria.limit) || 25))),
      offset: Math.max(0, Math.round(Number(criteria.offset) || 0)),
      asOf: date(criteria.asOf, today),
    };
    const baseFilters = ['gm.guild_id = ?'];
    const baseValues = [guildId];
    if (query.member.state === 'active') baseFilters.push('gm.left_at IS NULL');
    if (query.member.state === 'left') baseFilters.push('gm.left_at IS NOT NULL');
    if (query.member.role) {
      baseFilters.push(`
        EXISTS (
          SELECT 1 FROM json_each(gm.current_roles_json)
          WHERE json_each.value = ?
        )
      `);
      baseValues.push(query.member.role);
    }
    if (query.member.joinedFrom) {
      baseFilters.push('SUBSTR(gm.first_seen, 1, 10) >= ?');
      baseValues.push(query.member.joinedFrom);
    }
    if (query.member.joinedTo) {
      baseFilters.push('SUBSTR(gm.first_seen, 1, 10) <= ?');
      baseValues.push(query.member.joinedTo);
    }
    const metricFilters = [];
    const metricValues = [];
    const addThreshold = (field, operator, value, multiplier = 1) => {
      if (value === null || value === undefined || value === '') return;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) return;
      metricFilters.push(`${field} ${operator} ?`);
      metricValues.push(number * multiplier);
    };
    for (const [prefix, period] of [['a', query.periodA], ['b', query.periodB]]) {
      addThreshold(`${prefix}_messages`, '>=', period.minMessages);
      addThreshold(`${prefix}_messages`, '<=', period.maxMessages);
      addThreshold(`${prefix}_voice_seconds`, '>=', period.minVoiceMinutes, 60);
      addThreshold(`${prefix}_voice_seconds`, '<=', period.maxVoiceMinutes, 60);
      addThreshold(`${prefix}_active_days`, '>=', period.minActiveDays);
      addThreshold(`${prefix}_active_days`, '<=', period.maxActiveDays);
    }
    if (
      comparison.maxBPercentOfA !== null
      && comparison.maxBPercentOfA !== undefined
      && Number.isFinite(Number(comparison.maxBPercentOfA))
    ) {
      metricFilters.push('a_messages > 0 AND (b_messages * 100.0 / a_messages) <= ?');
      metricValues.push(Math.max(0, Number(comparison.maxBPercentOfA)));
    }
    if (
      comparison.minBPercentOfA !== null
      && comparison.minBPercentOfA !== undefined
      && Number.isFinite(Number(comparison.minBPercentOfA))
    ) {
      metricFilters.push('a_messages > 0 AND (b_messages * 100.0 / a_messages) >= ?');
      metricValues.push(Math.max(0, Number(comparison.minBPercentOfA)));
    }
    const commonSql = `
      WITH period_a AS (
        SELECT user_id,
               SUM(messages) AS messages,
               SUM(voice_seconds) AS voice_seconds,
               SUM(CASE WHEN messages > 0 OR voice_seconds > 0 THEN 1 ELSE 0 END)
                 AS active_days
        FROM daily_user_metrics
        WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
        GROUP BY user_id
      ),
      period_b AS (
        SELECT user_id,
               SUM(messages) AS messages,
               SUM(voice_seconds) AS voice_seconds,
               SUM(CASE WHEN messages > 0 OR voice_seconds > 0 THEN 1 ELSE 0 END)
                 AS active_days
        FROM daily_user_metrics
        WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
        GROUP BY user_id
      ),
      audience AS (
        SELECT gm.guild_id, gm.user_id, gm.first_seen, gm.last_message_at,
               gm.message_count, gm.left_at, gm.current_roles_json,
               COALESCE(a.messages, 0) AS a_messages,
               COALESCE(a.voice_seconds, 0) AS a_voice_seconds,
               COALESCE(a.active_days, 0) AS a_active_days,
               COALESCE(b.messages, 0) AS b_messages,
               COALESCE(b.voice_seconds, 0) AS b_voice_seconds,
               COALESCE(b.active_days, 0) AS b_active_days
        FROM guild_members gm
        LEFT JOIN period_a a ON a.user_id = gm.user_id
        LEFT JOIN period_b b ON b.user_id = gm.user_id
        WHERE ${baseFilters.join(' AND ')}
      )
    `;
    const values = [
      guildId,
      query.periodA.from,
      query.periodA.to,
      guildId,
      query.periodB.from,
      query.periodB.to,
      ...baseValues,
      ...metricValues,
    ];
    const finalWhere = metricFilters.length ? metricFilters.join(' AND ') : '1 = 1';
    const total = Number(this.database.prepare(`
      ${commonSql}
      SELECT COUNT(*) AS count FROM audience WHERE ${finalWhere}
    `).get(...values).count);
    const sortExpression = {
      aMessages: 'a_messages',
      bMessages: 'b_messages',
      messageChange: '(b_messages - a_messages)',
      aVoice: 'a_voice_seconds',
      bVoice: 'b_voice_seconds',
      aActiveDays: 'a_active_days',
      bActiveDays: 'b_active_days',
      lastMessage: 'COALESCE(last_message_at, first_seen)',
      joined: 'first_seen',
      lifetimeMessages: 'message_count',
    }[query.sort] ?? 'a_messages';
    const rows = this.database.prepare(`
      ${commonSql}
      SELECT * FROM audience
      WHERE ${finalWhere}
      ORDER BY ${sortExpression} ${query.direction}, user_id ASC
      LIMIT ? OFFSET ?
    `).all(...values, query.limit, query.offset).map((row) => {
      const aMessages = Number(row.a_messages);
      const bMessages = Number(row.b_messages);
      const lastMessageDate = row.last_message_at?.slice(0, 10);
      const daysSilent = lastMessageDate
        ? Math.max(0, Math.floor(
          (new Date(`${query.asOf}T00:00:00.000Z`)
            - new Date(`${lastMessageDate}T00:00:00.000Z`)) / 86_400_000,
        ))
        : null;
      return {
        guildId: row.guild_id,
        userId: row.user_id,
        firstSeen: row.first_seen,
        lastMessageAt: row.last_message_at,
        lifetimeMessages: Number(row.message_count),
        leftAt: row.left_at,
        currentRoles: parseJson(row.current_roles_json, []),
        periodA: {
          messages: aMessages,
          voiceSeconds: Number(row.a_voice_seconds),
          activeDays: Number(row.a_active_days),
        },
        periodB: {
          messages: bMessages,
          voiceSeconds: Number(row.b_voice_seconds),
          activeDays: Number(row.b_active_days),
        },
        messageChange: bMessages - aMessages,
        messageChangePercent: aMessages
          ? ((bMessages - aMessages) / aMessages) * 100
          : bMessages
            ? null
            : 0,
        daysSilent,
      };
    });
    return {
      total,
      rows,
      truncated: query.offset + rows.length < total,
    };
  }

  listMemberProfilesPage(guildId, {
    limit = 25,
    offset = 0,
    role = '',
    state = 'all',
    minMessages = 0,
    lastSince = null,
    sort = 'messages',
    direction = 'desc',
  } = {}) {
    const filters = ['gm.guild_id = ?'];
    const values = [guildId];
    if (state === 'active') filters.push('gm.left_at IS NULL');
    if (state === 'left') filters.push('gm.left_at IS NOT NULL');
    if (Number(minMessages) > 0) {
      filters.push('gm.message_count >= ?');
      values.push(Math.max(0, Math.round(Number(minMessages))));
    }
    if (lastSince) {
      filters.push('gm.last_message_at >= ?');
      values.push(toIso(lastSince));
    }
    if (role) {
      filters.push(`
        EXISTS (
          SELECT 1 FROM json_each(gm.current_roles_json)
          WHERE json_each.value = ?
        )
      `);
      values.push(String(role));
    }
    const sortExpression = {
      messages: 'gm.message_count',
      joined: 'COALESCE(gm.first_seen, gm.created_at)',
      lastMessage: 'COALESCE(gm.last_message_at, gm.first_seen, gm.created_at)',
      channels: 'channel_count',
    }[sort] ?? 'gm.message_count';
    const sortDirection = direction === 'asc' ? 'ASC' : 'DESC';
    const where = filters.join(' AND ');
    const total = Number(this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM guild_members gm
      WHERE ${where}
    `).get(...values).count);
    const rows = this.database.prepare(`
      SELECT gm.guild_id, gm.user_id, gm.first_seen, gm.last_message_at,
             gm.message_count, gm.left_at, gm.current_roles_json,
             (
               SELECT COUNT(*) FROM member_channels mc
               WHERE mc.guild_id = gm.guild_id AND mc.user_id = gm.user_id
             ) AS channel_count
      FROM guild_members gm
      WHERE ${where}
      ORDER BY ${sortExpression} ${sortDirection}, gm.user_id ASC
      LIMIT ? OFFSET ?
    `).all(
      ...values,
      Math.max(1, Math.min(100, Number(limit) || 25)),
      Math.max(0, Number(offset) || 0),
    ).map((member) => ({
      guildId: member.guild_id,
      userId: member.user_id,
      firstSeen: member.first_seen,
      lastMessageAt: member.last_message_at,
      messageCount: Number(member.message_count),
      leftAt: member.left_at,
      currentRoles: parseJson(member.current_roles_json, []),
      channelCount: Number(member.channel_count),
      channelsPostedIn: [],
      roleHistory: [],
    }));
    return { total, rows };
  }

  listMemberProfiles(guildId, limit = 25, { includeRoleHistory = true } = {}) {
    const selected = this.database.prepare(`
      SELECT guild_id, user_id, first_seen, last_message_at, message_count,
             left_at, current_roles_json
      FROM guild_members
      WHERE guild_id = ?
      ORDER BY message_count DESC, COALESCE(last_message_at, first_seen, created_at) DESC
      LIMIT ?
    `).all(guildId, Math.max(1, Math.min(100_000, Number(limit) || 25)));
    if (!selected.length) return [];

    const profiles = new Map(selected.map((member) => [member.user_id, {
      guildId: member.guild_id,
      userId: member.user_id,
      firstSeen: member.first_seen,
      lastMessageAt: member.last_message_at,
      messageCount: member.message_count,
      leftAt: member.left_at,
      currentRoles: parseJson(member.current_roles_json, []),
      channelsPostedIn: [],
      roleHistory: [],
    }]));
    const userIds = [...profiles.keys()];
    for (let offset = 0; offset < userIds.length; offset += 500) {
      const batch = userIds.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(', ');
      for (const row of this.database.prepare(`
        SELECT user_id, channel_id FROM member_channels
        WHERE guild_id = ? AND user_id IN (${placeholders})
        ORDER BY user_id, first_posted_at
      `).all(guildId, ...batch)) {
        profiles.get(row.user_id)?.channelsPostedIn.push(row.channel_id);
      }
      if (!includeRoleHistory) continue;
      for (const row of this.database.prepare(`
        SELECT user_id, role_id AS roleId, granted_at AS grantedAt,
               removed_at AS removedAt, source
        FROM role_history
        WHERE guild_id = ? AND user_id IN (${placeholders})
        ORDER BY user_id, granted_at
      `).all(guildId, ...batch)) {
        profiles.get(row.user_id)?.roleHistory.push({
          roleId: row.roleId,
          grantedAt: row.grantedAt,
          removedAt: row.removedAt,
          source: row.source,
        });
      }
    }
    return [...profiles.values()];
  }

  async recordAuditEvent({
    guildId,
    actorId,
    action,
    targetType = null,
    targetId = null,
    details = {},
    createdAt = new Date(),
  }) {
    this.database.prepare(`
      INSERT INTO audit_events(
        guild_id, actor_id, action, target_type, target_id, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      guildId,
      actorId,
      action,
      targetType,
      targetId,
      JSON.stringify(details),
      toIso(createdAt),
    );
  }

  listAuditEvents(guildId, limit = 100) {
    return this.database.prepare(`
      SELECT id, guild_id AS guildId, actor_id AS actorId, action,
             target_type AS targetType, target_id AS targetId,
             details_json AS detailsJson, created_at AS createdAt
      FROM audit_events
      WHERE guild_id = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(guildId, Math.max(1, Math.min(500, limit))).map((row) => ({
      ...row,
      details: parseJson(row.detailsJson),
    }));
  }

  async pruneRetention(now = new Date()) {
    const configuredDays = (name, fallback) => {
      const value = Number(process.env[name]);
      if (value === 0) return 0;
      return Number.isFinite(value) ? Math.max(30, Math.min(3_650, Math.round(value))) : fallback;
    };
    const metricDays = configuredDays('METRIC_RETENTION_DAYS', 365);
    const auditDays = configuredDays('AUDIT_RETENTION_DAYS', 365);
    const leftMemberDays = configuredDays('LEFT_MEMBER_RETENTION_DAYS', 365);
    const result = {
      daily: 0,
      content: 0,
      queue: 0,
      reviewEvidence: 0,
      engagement: 0,
      audit: 0,
      leftMembers: 0,
    };

    transaction(this.database, () => {
      result.queue = Number(this.database.prepare(`
        DELETE FROM content_analysis_queue WHERE expires_at < ?
      `).run(toIso(now)).changes);
      result.reviewEvidence = Number(this.database.prepare(`
        DELETE FROM content_member_review_evidence WHERE expires_at < ?
      `).run(toIso(now)).changes);
      if (metricDays) {
        const cutoff = new Date(now);
        cutoff.setUTCDate(cutoff.getUTCDate() - metricDays);
        const metricDate = utcDay(cutoff);
        result.content += Number(this.database.prepare(`
          DELETE FROM daily_content_metrics WHERE metric_date < ?
        `).run(metricDate).changes);
        result.content += Number(this.database.prepare(`
          DELETE FROM daily_content_summaries WHERE summary_date < ?
        `).run(metricDate).changes);
        result.content += Number(this.database.prepare(`
          DELETE FROM weekly_content_summaries WHERE period_end < ?
        `).run(metricDate).changes);
        result.content += Number(this.database.prepare(`
          DELETE FROM content_trend_cards WHERE trend_date < ?
        `).run(metricDate).changes);
        result.content += Number(this.database.prepare(`
          DELETE FROM content_discovery_runs WHERE discovery_date < ?
        `).run(metricDate).changes);
        result.content += Number(this.database.prepare(`
          DELETE FROM content_emerging_topics WHERE discovery_date < ?
        `).run(metricDate).changes);
        for (const table of [
          'daily_content_health',
          'content_topic_contributors',
          'content_question_tracker',
          'content_response_times',
          'content_message_fingerprints',
          'content_domain_occurrences',
          'content_reacted_messages',
          'daily_member_content_metrics',
        ]) {
          result.content += Number(this.database.prepare(`
            DELETE FROM ${table} WHERE metric_date < ?
          `).run(metricDate).changes);
        }
        result.daily += Number(this.database.prepare(`
          DELETE FROM daily_user_hourly_metrics WHERE metric_date < ?
        `).run(metricDate).changes);
        result.daily += Number(this.database.prepare(`
          DELETE FROM daily_user_metrics WHERE metric_date < ?
        `).run(metricDate).changes);
        result.daily += Number(this.database.prepare(`
          DELETE FROM daily_channel_metrics WHERE metric_date < ?
        `).run(metricDate).changes);
        result.daily += Number(this.database.prepare(`
          DELETE FROM daily_metrics WHERE metric_date < ?
        `).run(metricDate).changes);
        result.engagement += Number(this.database.prepare(`
          DELETE FROM announcement_reaction_events WHERE event_date < ?
        `).run(metricDate).changes);
        result.engagement += Number(this.database.prepare(`
          DELETE FROM scheduled_event_interest_events WHERE event_date < ?
        `).run(metricDate).changes);
        result.engagement += Number(this.database.prepare(`
          DELETE FROM announcement_posts
          WHERE substr(published_at, 1, 10) < ?
        `).run(metricDate).changes);
        result.engagement += Number(this.database.prepare(`
          DELETE FROM scheduled_events
          WHERE scheduled_start_at IS NOT NULL
            AND substr(scheduled_start_at, 1, 10) < ?
            AND status NOT IN ('1', '2', 'SCHEDULED', 'ACTIVE')
        `).run(metricDate).changes);
      }
      if (auditDays) {
        const cutoff = new Date(now.getTime() - auditDays * 86_400_000).toISOString();
        result.audit = Number(this.database.prepare(`
          DELETE FROM audit_events WHERE created_at < ?
        `).run(cutoff).changes);
      }
      if (leftMemberDays) {
        const cutoff = new Date(now.getTime() - leftMemberDays * 86_400_000).toISOString();
        this.database.prepare(`
          DELETE FROM daily_member_content_metrics
          WHERE (guild_id, user_id) IN (
            SELECT guild_id, user_id FROM guild_members
            WHERE left_at IS NOT NULL AND left_at < ?
          )
        `).run(cutoff);
        result.leftMembers = Number(this.database.prepare(`
          DELETE FROM guild_members WHERE left_at IS NOT NULL AND left_at < ?
        `).run(cutoff).changes);
      }
    });
    return result;
  }

  queryReadOnly(sql, limit = 250) {
    const query = String(sql ?? '').trim().replace(/;$/, '').trim();
    if (!query) throw new Error('Enter a SQL query.');
    if (!/^(select|with|explain)\b/i.test(query)) {
      throw new Error('Only SELECT, WITH, and EXPLAIN queries are allowed.');
    }
    if (/;|--|\/\*|\*\/|\b(insert|update|delete|replace|create|drop|alter|attach|detach|vacuum|pragma|reindex|analyze|begin|commit|rollback|savepoint|release)\b/i.test(query)) {
      throw new Error('This workspace is read-only.');
    }
    const rows = this.database.prepare(query).all().slice(0, limit);
    const normalized = rows.map((row) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value]),
    ));
    return {
      columns: normalized.length ? Object.keys(normalized[0]) : [],
      rows: normalized,
      truncated: rows.length === limit,
      limit,
    };
  }

  async recordMessage(guildId, userId, channelId, date = new Date()) {
    const timestamp = toIso(date);
    const day = utcDay(date);
    const hour = new Date(date).getUTCHours();
    transaction(this.database, () => {
      this.ensureDay(guildId, date);
      this.database.prepare(`
        UPDATE daily_metrics SET messages = messages + 1
        WHERE guild_id = ? AND metric_date = ?
      `).run(guildId, day);
      this.database.prepare(`
        INSERT INTO daily_user_metrics(guild_id, metric_date, user_id, messages)
        VALUES (?, ?, ?, 1)
        ON CONFLICT(guild_id, metric_date, user_id) DO UPDATE SET
          messages = messages + 1
      `).run(guildId, day, userId);
      this.database.prepare(`
        INSERT INTO daily_user_hourly_metrics(
          guild_id, metric_date, user_id, hour_utc, messages
        ) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(guild_id, metric_date, user_id, hour_utc) DO UPDATE SET
          messages = messages + 1
      `).run(guildId, day, userId, hour);
      this.database.prepare(`
        INSERT INTO daily_channel_metrics(guild_id, metric_date, channel_id, messages)
        VALUES (?, ?, ?, 1)
        ON CONFLICT(guild_id, metric_date, channel_id) DO UPDATE SET
          messages = messages + 1
      `).run(guildId, day, channelId);
      this.database.prepare(`
        INSERT INTO guild_members(
          guild_id, user_id, last_message_at, message_count,
          current_roles_json, created_at, updated_at
        ) VALUES (?, ?, ?, 1, '[]', ?, ?)
        ON CONFLICT(guild_id, user_id) DO UPDATE SET
          last_message_at = excluded.last_message_at,
          message_count = message_count + 1,
          updated_at = excluded.updated_at
      `).run(guildId, userId, timestamp, timestamp, timestamp);
      this.database.prepare(`
        INSERT INTO member_channels(
          guild_id, user_id, channel_id, first_posted_at, last_posted_at, message_count
        ) VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(guild_id, user_id, channel_id) DO UPDATE SET
          last_posted_at = excluded.last_posted_at,
          message_count = message_count + 1
      `).run(guildId, userId, channelId, timestamp, timestamp);
    });
  }

  async recordContentAnalysis(
    guildId,
    channelId,
    analysis,
    date = new Date(),
    {
      messageId = null,
      userId = null,
      replyToMessageId = null,
      domains = [],
    } = {},
  ) {
    const day = utcDay(date);
    const timestamp = toIso(date);
    const topics = [...new Set(analysis.topics ?? [])];
    const flags = new Set(analysis.flags ?? []);
    const analysisVersion = Number.isInteger(analysis.analysisVersion)
      && analysis.analysisVersion > 0
      ? analysis.analysisVersion
      : 1;
    const sentiment = ['positive', 'neutral', 'negative'].includes(analysis.sentiment)
      ? analysis.sentiment
      : 'neutral';
    const issueState = ['issue', 'resolved', 'question'].includes(analysis.issueState)
      ? analysis.issueState
      : 'none';
    const classified = analysis.classificationStatus === 'classified'
      || (!analysis.classificationStatus && analysis.language !== 'und');
    const messageHash = messageId ? stableHash(guildId, messageId) : null;
    const authorHash = userId ? stableHash(guildId, userId) : null;
    const contentHash = messageHash && String(analysis.normalized ?? '').length >= 8
      ? stableHash(guildId, analysis.normalized)
      : null;
    const domainHashes = [...new Set(
      domains.map((domain) => String(domain ?? '').trim().toLocaleLowerCase('en'))
        .filter(Boolean)
        .map((domain) => stableHash(guildId, domain)),
    )];
    const increment = this.database.prepare(`
      INSERT INTO daily_content_metrics(
        guild_id, metric_date, channel_id, topic_key, messages,
        positive_messages, neutral_messages, negative_messages,
        issue_messages, resolved_messages, question_messages, sentiment_score,
        analysis_version
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, metric_date, channel_id, topic_key) DO UPDATE SET
        messages = messages + 1,
        positive_messages = positive_messages + excluded.positive_messages,
        neutral_messages = neutral_messages + excluded.neutral_messages,
        negative_messages = negative_messages + excluded.negative_messages,
        issue_messages = issue_messages + excluded.issue_messages,
        resolved_messages = resolved_messages + excluded.resolved_messages,
        question_messages = question_messages + excluded.question_messages,
        sentiment_score = sentiment_score + excluded.sentiment_score,
        analysis_version = MAX(analysis_version, excluded.analysis_version)
    `);
    transaction(this.database, () => {
      if (userId) {
        const existing = this.database.prepare(`
          SELECT topics_json FROM daily_member_content_metrics
          WHERE guild_id = ? AND metric_date = ? AND user_id = ?
        `).get(guildId, day, userId);
        const memberTopics = parseJson(existing?.topics_json);
        for (const topic of topics) memberTopics[topic] = (memberTopics[topic] ?? 0) + 1;
        this.database.prepare(`
          INSERT INTO daily_member_content_metrics(
            guild_id, metric_date, user_id, analyzed_messages,
            classified_messages, positive_messages, neutral_messages,
            negative_messages, undetermined_messages, sentiment_score,
            question_messages, issue_messages, resolved_messages,
            profanity_messages, fud_messages, spam_messages, scam_messages,
            topics_json, analysis_version
          ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(guild_id, metric_date, user_id) DO UPDATE SET
            analyzed_messages = analyzed_messages + 1,
            classified_messages = classified_messages + excluded.classified_messages,
            positive_messages = positive_messages + excluded.positive_messages,
            neutral_messages = neutral_messages + excluded.neutral_messages,
            negative_messages = negative_messages + excluded.negative_messages,
            undetermined_messages = undetermined_messages + excluded.undetermined_messages,
            sentiment_score = sentiment_score + excluded.sentiment_score,
            question_messages = question_messages + excluded.question_messages,
            issue_messages = issue_messages + excluded.issue_messages,
            resolved_messages = resolved_messages + excluded.resolved_messages,
            profanity_messages = profanity_messages + excluded.profanity_messages,
            fud_messages = fud_messages + excluded.fud_messages,
            spam_messages = spam_messages + excluded.spam_messages,
            scam_messages = scam_messages + excluded.scam_messages,
            topics_json = excluded.topics_json,
            analysis_version = MAX(analysis_version, excluded.analysis_version)
        `).run(
          guildId,
          day,
          userId,
          classified ? 1 : 0,
          classified && sentiment === 'positive' ? 1 : 0,
          classified && sentiment === 'neutral' ? 1 : 0,
          classified && sentiment === 'negative' ? 1 : 0,
          classified ? 0 : 1,
          classified ? Number(analysis.sentimentScore) || 0 : 0,
          issueState === 'question' ? 1 : 0,
          issueState === 'issue' ? 1 : 0,
          issueState === 'resolved' ? 1 : 0,
          flags.has('profanity') ? 1 : 0,
          flags.has('fud') ? 1 : 0,
          flags.has('spam') ? 1 : 0,
          flags.has('scam') ? 1 : 0,
          JSON.stringify(memberTopics),
          analysisVersion,
        );
      }
      for (const topicKey of ['__all__', ...topics]) {
        increment.run(
          guildId,
          day,
          channelId,
          topicKey,
          sentiment === 'positive' ? 1 : 0,
          sentiment === 'neutral' ? 1 : 0,
          sentiment === 'negative' ? 1 : 0,
          issueState === 'issue' ? 1 : 0,
          issueState === 'resolved' ? 1 : 0,
          issueState === 'question' ? 1 : 0,
          Number(analysis.sentimentScore) || 0,
          analysisVersion,
        );
        if (authorHash) {
          this.database.prepare(`
            INSERT OR IGNORE INTO content_topic_contributors(
              guild_id, metric_date, channel_id, topic_key, author_hash
            ) VALUES (?, ?, ?, ?, ?)
          `).run(guildId, day, channelId, topicKey, authorHash);
        }
      }

      let repeatedMessages = 0;
      let repeatedDomains = 0;
      if (messageHash && authorHash && contentHash) {
        const existing = this.database.prepare(`
          SELECT 1 FROM content_message_fingerprints
          WHERE guild_id = ? AND metric_date = ? AND channel_id = ?
            AND content_hash = ? AND message_hash <> ?
          LIMIT 1
        `).get(guildId, day, channelId, contentHash, messageHash);
        repeatedMessages = existing ? 1 : 0;
        this.database.prepare(`
          INSERT OR IGNORE INTO content_message_fingerprints(
            guild_id, message_hash, metric_date, channel_id, content_hash, author_hash
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(guildId, messageHash, day, channelId, contentHash, authorHash);
      }
      if (messageHash && authorHash) {
        for (const domainHash of domainHashes) {
          const existing = this.database.prepare(`
            SELECT 1 FROM content_domain_occurrences
            WHERE guild_id = ? AND metric_date = ? AND channel_id = ?
              AND domain_hash = ? AND message_hash <> ?
            LIMIT 1
          `).get(guildId, day, channelId, domainHash, messageHash);
          if (existing) repeatedDomains += 1;
          this.database.prepare(`
            INSERT OR IGNORE INTO content_domain_occurrences(
              guild_id, message_hash, metric_date, channel_id, domain_hash, author_hash
            ) VALUES (?, ?, ?, ?, ?, ?)
          `).run(guildId, messageHash, day, channelId, domainHash, authorHash);
        }
      }
      this.database.prepare(`
        INSERT INTO daily_content_health(
          guild_id, metric_date, channel_id, tracked_messages, tracked_questions,
          spam_messages, scam_messages, repeated_messages, repeated_domains
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, metric_date, channel_id) DO UPDATE SET
          tracked_messages = tracked_messages + excluded.tracked_messages,
          tracked_questions = tracked_questions + excluded.tracked_questions,
          spam_messages = spam_messages + excluded.spam_messages,
          scam_messages = scam_messages + excluded.scam_messages,
          repeated_messages = repeated_messages + excluded.repeated_messages,
          repeated_domains = repeated_domains + excluded.repeated_domains
      `).run(
        guildId,
        day,
        channelId,
        messageHash && authorHash ? 1 : 0,
        issueState === 'question' && messageHash && authorHash ? 1 : 0,
        flags.has('spam') ? 1 : 0,
        flags.has('scam') ? 1 : 0,
        repeatedMessages,
        repeatedDomains,
      );

      if (replyToMessageId && authorHash) {
        const repliedToHash = stableHash(guildId, replyToMessageId);
        const question = this.database.prepare(`
          SELECT metric_date AS metricDate, channel_id AS channelId,
                 author_hash AS authorHash, created_at AS createdAt
          FROM content_question_tracker
          WHERE guild_id = ? AND message_hash = ?
        `).get(guildId, repliedToHash);
        if (question && question.authorHash !== authorHash) {
          const responseSeconds = Math.max(
            0,
            Math.round((new Date(timestamp).getTime() - new Date(question.createdAt).getTime()) / 1_000),
          );
          this.database.prepare(`
            INSERT INTO content_response_times(
              guild_id, metric_date, channel_id, response_seconds
            ) VALUES (?, ?, ?, ?)
          `).run(guildId, question.metricDate, question.channelId, responseSeconds);
          this.database.prepare(`
            DELETE FROM content_question_tracker
            WHERE guild_id = ? AND message_hash = ?
          `).run(guildId, repliedToHash);
        }
      }
      if (issueState === 'question' && messageHash && authorHash) {
        this.database.prepare(`
          INSERT OR IGNORE INTO content_question_tracker(
            guild_id, message_hash, metric_date, channel_id, author_hash, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(guildId, messageHash, day, channelId, authorHash, timestamp);
      }
    });
  }

  async recordContentReaction({
    guildId,
    messageId,
    channelId,
    messageCreatedAt = new Date(),
  }) {
    const day = utcDay(messageCreatedAt);
    const messageHash = stableHash(guildId, messageId);
    let recorded = false;
    transaction(this.database, () => {
      const analyzed = this.database.prepare(`
        SELECT 1 FROM daily_content_metrics
        WHERE guild_id = ? AND metric_date = ? AND channel_id = ?
          AND topic_key = '__all__'
      `).get(guildId, day, channelId);
      if (!analyzed) return;
      const firstReaction = this.database.prepare(`
        INSERT OR IGNORE INTO content_reacted_messages(
          guild_id, message_hash, metric_date, channel_id
        ) VALUES (?, ?, ?, ?)
      `).run(guildId, messageHash, day, channelId).changes;
      this.database.prepare(`
        INSERT INTO daily_content_health(
          guild_id, metric_date, channel_id, reactions, reacted_messages
        ) VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(guild_id, metric_date, channel_id) DO UPDATE SET
          reactions = reactions + 1,
          reacted_messages = reacted_messages + excluded.reacted_messages
      `).run(guildId, day, channelId, firstReaction ? 1 : 0);
      recorded = true;
    });
    return recorded;
  }

  contentReportForRange(guildId, startDate, endDate) {
    const definitions = new Map(
      this.listTopicDefinitions(guildId, { includeDisabled: true })
        .map((topic) => [topic.key, topic]),
    );
    const rows = this.database.prepare(`
      SELECT topic_key AS topicKey,
             SUM(messages) AS messages,
             SUM(positive_messages) AS positiveMessages,
             SUM(neutral_messages) AS neutralMessages,
             SUM(negative_messages) AS negativeMessages,
             SUM(issue_messages) AS issueMessages,
             SUM(resolved_messages) AS resolvedMessages,
             SUM(question_messages) AS questionMessages,
             SUM(sentiment_score) AS sentimentScore,
             MAX(analysis_version) AS analysisVersion
      FROM daily_content_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY topic_key
      ORDER BY messages DESC, topic_key
    `).all(guildId, startDate, endDate);
    const normalizeMetric = (row) => ({
      key: row.topicKey,
      label: row.topicKey === '__all__'
        ? 'All analyzed messages'
        : definitions.get(row.topicKey)?.label ?? row.topicKey,
      messages: Number(row.messages),
      positiveMessages: Number(row.positiveMessages),
      neutralMessages: Number(row.neutralMessages),
      negativeMessages: Number(row.negativeMessages),
      issueMessages: Number(row.issueMessages),
      resolvedMessages: Number(row.resolvedMessages),
      questionMessages: Number(row.questionMessages),
      averageSentiment: row.messages ? Number(row.sentimentScore) / Number(row.messages) : 0,
      analysisVersion: Number(row.analysisVersion) || 1,
    });
    const metrics = rows.map(normalizeMetric);
    const overall = metrics.find((metric) => metric.key === '__all__') ?? normalizeMetric({
      topicKey: '__all__',
      messages: 0,
      positiveMessages: 0,
      neutralMessages: 0,
      negativeMessages: 0,
      issueMessages: 0,
      resolvedMessages: 0,
      questionMessages: 0,
      sentimentScore: 0,
      analysisVersion: 1,
    });
    const dailyRows = this.database.prepare(`
      SELECT metric_date AS date,
             SUM(messages) AS messages,
             SUM(positive_messages) AS positiveMessages,
             SUM(neutral_messages) AS neutralMessages,
             SUM(negative_messages) AS negativeMessages,
             SUM(issue_messages) AS issueMessages,
             SUM(resolved_messages) AS resolvedMessages,
             SUM(question_messages) AS questionMessages,
             SUM(sentiment_score) AS sentimentScore,
             MAX(analysis_version) AS analysisVersion
      FROM daily_content_metrics
      WHERE guild_id = ? AND topic_key = '__all__'
        AND metric_date BETWEEN ? AND ?
      GROUP BY metric_date
      ORDER BY metric_date
    `).all(guildId, startDate, endDate).map((row) => ({
      ...row,
      messages: Number(row.messages),
      positiveMessages: Number(row.positiveMessages),
      neutralMessages: Number(row.neutralMessages),
      negativeMessages: Number(row.negativeMessages),
      issueMessages: Number(row.issueMessages),
      resolvedMessages: Number(row.resolvedMessages),
      questionMessages: Number(row.questionMessages),
      averageSentiment: row.messages ? Number(row.sentimentScore) / Number(row.messages) : 0,
      analysisVersion: Number(row.analysisVersion) || 1,
      sentimentScore: undefined,
    }));
    const channels = this.database.prepare(`
      SELECT channel_id AS channelId,
             SUM(messages) AS messages,
             SUM(negative_messages) AS negativeMessages,
             SUM(issue_messages) AS issueMessages,
             SUM(resolved_messages) AS resolvedMessages,
             SUM(question_messages) AS questionMessages,
             SUM(sentiment_score) AS sentimentScore,
             MAX(analysis_version) AS analysisVersion
      FROM daily_content_metrics
      WHERE guild_id = ? AND topic_key = '__all__'
        AND metric_date BETWEEN ? AND ?
      GROUP BY channel_id
      ORDER BY messages DESC, channel_id
    `).all(guildId, startDate, endDate).map((row) => ({
      channelId: row.channelId,
      messages: Number(row.messages),
      negativeMessages: Number(row.negativeMessages),
      issueMessages: Number(row.issueMessages),
      resolvedMessages: Number(row.resolvedMessages),
      questionMessages: Number(row.questionMessages),
      averageSentiment: row.messages ? Number(row.sentimentScore) / Number(row.messages) : 0,
      analysisVersion: Number(row.analysisVersion) || 1,
    }));
    const contributorRows = this.database.prepare(`
      SELECT topic_key AS topicKey, COUNT(DISTINCT author_hash) AS contributors
      FROM content_topic_contributors
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY topic_key
    `).all(guildId, startDate, endDate);
    const contributorsByTopic = new Map(
      contributorRows.map((row) => [row.topicKey, Number(row.contributors)]),
    );
    overall.uniqueContributors = contributorsByTopic.get('__all__') ?? 0;
    for (const topic of metrics) {
      topic.uniqueContributors = contributorsByTopic.get(topic.key) ?? 0;
      topic.resolutionRate = topic.issueMessages
        ? topic.resolvedMessages / topic.issueMessages
        : 0;
    }

    const healthRows = this.database.prepare(`
      SELECT metric_date AS date, channel_id AS channelId,
             tracked_messages AS trackedMessages,
             tracked_questions AS trackedQuestions,
             spam_messages AS spamMessages, scam_messages AS scamMessages,
             repeated_messages AS repeatedMessages,
             repeated_domains AS repeatedDomains,
             reactions, reacted_messages AS reactedMessages
      FROM daily_content_health
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
    `).all(guildId, startDate, endDate).map((row) => ({
      ...row,
      trackedMessages: Number(row.trackedMessages),
      trackedQuestions: Number(row.trackedQuestions),
      spamMessages: Number(row.spamMessages),
      scamMessages: Number(row.scamMessages),
      repeatedMessages: Number(row.repeatedMessages),
      repeatedDomains: Number(row.repeatedDomains),
      reactions: Number(row.reactions),
      reactedMessages: Number(row.reactedMessages),
    }));
    const responseRows = this.database.prepare(`
      SELECT metric_date AS date, channel_id AS channelId,
             response_seconds AS responseSeconds
      FROM content_response_times
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
    `).all(guildId, startDate, endDate);
    const dailyContributors = new Map(this.database.prepare(`
      SELECT metric_date AS date, COUNT(DISTINCT author_hash) AS contributors
      FROM content_topic_contributors
      WHERE guild_id = ? AND topic_key = '__all__'
        AND metric_date BETWEEN ? AND ?
      GROUP BY metric_date
    `).all(guildId, startDate, endDate)
      .map((row) => [row.date, Number(row.contributors)]));
    const channelContributors = new Map(this.database.prepare(`
      SELECT channel_id AS channelId, COUNT(DISTINCT author_hash) AS contributors
      FROM content_topic_contributors
      WHERE guild_id = ? AND topic_key = '__all__'
        AND metric_date BETWEEN ? AND ?
      GROUP BY channel_id
    `).all(guildId, startDate, endDate)
      .map((row) => [row.channelId, Number(row.contributors)]));
    const sumHealth = (selected) => selected.reduce((result, row) => ({
      trackedMessages: result.trackedMessages + row.trackedMessages,
      trackedQuestions: result.trackedQuestions + row.trackedQuestions,
      spamMessages: result.spamMessages + row.spamMessages,
      scamMessages: result.scamMessages + row.scamMessages,
      repeatedMessages: result.repeatedMessages + row.repeatedMessages,
      repeatedDomains: result.repeatedDomains + row.repeatedDomains,
      reactions: result.reactions + row.reactions,
      reactedMessages: result.reactedMessages + row.reactedMessages,
    }), {
      trackedMessages: 0,
      trackedQuestions: 0,
      spamMessages: 0,
      scamMessages: 0,
      repeatedMessages: 0,
      repeatedDomains: 0,
      reactions: 0,
      reactedMessages: 0,
    });
    const buildHealth = (metric, health, responses, uniqueContributors) => {
      const answeredQuestions = Math.min(health.trackedQuestions, responses.length);
      const unansweredQuestions = Math.max(0, health.trackedQuestions - answeredQuestions);
      return {
        ...health,
        uniqueContributors,
        answeredQuestions,
        unansweredQuestions,
        unansweredQuestionRate: health.trackedQuestions
          ? unansweredQuestions / health.trackedQuestions
          : 0,
        medianFirstResponseSeconds: median(responses),
        reactionRate: health.trackedMessages
          ? health.reactedMessages / health.trackedMessages
          : 0,
        reactionsPerMessage: health.trackedMessages
          ? health.reactions / health.trackedMessages
          : 0,
        coverageRate: metric.messages ? health.trackedMessages / metric.messages : 0,
        issueResolutionRate: metric.issueMessages
          ? metric.resolvedMessages / metric.issueMessages
          : 0,
      };
    };
    const health = buildHealth(
      overall,
      sumHealth(healthRows),
      responseRows.map((row) => Number(row.responseSeconds)),
      overall.uniqueContributors,
    );
    for (const row of dailyRows) {
      row.health = buildHealth(
        row,
        sumHealth(healthRows.filter((entry) => entry.date === row.date)),
        responseRows
          .filter((entry) => entry.date === row.date)
          .map((entry) => Number(entry.responseSeconds)),
        dailyContributors.get(row.date) ?? 0,
      );
    }
    for (const row of channels) {
      row.health = buildHealth(
        row,
        sumHealth(healthRows.filter((entry) => entry.channelId === row.channelId)),
        responseRows
          .filter((entry) => entry.channelId === row.channelId)
          .map((entry) => Number(entry.responseSeconds)),
        channelContributors.get(row.channelId) ?? 0,
      );
    }
    return {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      guildId,
      startDate,
      endDate,
      overall,
      health,
      trends: this.listContentTrendCards(guildId, 100, {
        startDate,
        endDate,
      }),
      emergingTopics: this.listEmergingTopics(guildId, 100, {
        startDate,
        endDate,
      }),
      topics: metrics.filter((metric) => metric.key !== '__all__'),
      daily: dailyRows,
      channels,
    };
  }

  contentReport(guildId, days, now = new Date()) {
    const [start, end] = this.dateRange(days, now);
    return this.contentReportForRange(guildId, start, end);
  }

  contentTrendSeries(guildId, startDate, endDate) {
    const definitions = new Map(
      this.listTopicDefinitions(guildId, { includeDisabled: true })
        .map((topic) => [topic.key, topic.label]),
    );
    const metricRows = this.database.prepare(`
      SELECT metric_date AS date, topic_key AS topicKey,
             SUM(messages) AS messages,
             SUM(negative_messages) AS negativeMessages,
             SUM(issue_messages) AS issueMessages,
             SUM(question_messages) AS questionMessages,
             COUNT(DISTINCT channel_id) AS channels
      FROM daily_content_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY metric_date, topic_key
      ORDER BY metric_date, topic_key
    `).all(guildId, startDate, endDate);
    const contributorRows = this.database.prepare(`
      SELECT metric_date AS date, topic_key AS topicKey,
             COUNT(DISTINCT author_hash) AS contributors
      FROM content_topic_contributors
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY metric_date, topic_key
    `).all(guildId, startDate, endDate);
    const contributors = new Map(contributorRows.map((row) => [
      `${row.date}:${row.topicKey}`,
      Number(row.contributors),
    ]));
    const byDate = new Map();
    for (const row of metricRows) {
      const values = byDate.get(row.date) ?? [];
      values.push({
        key: row.topicKey,
        label: row.topicKey === '__all__'
          ? 'All analyzed messages'
          : definitions.get(row.topicKey) ?? row.topicKey,
        messages: Number(row.messages),
        negativeMessages: Number(row.negativeMessages),
        issueMessages: Number(row.issueMessages),
        questionMessages: Number(row.questionMessages),
        contributors: contributors.get(`${row.date}:${row.topicKey}`) ?? 0,
        channels: Number(row.channels),
      });
      byDate.set(row.date, values);
    }
    const series = [];
    for (
      let date = startDate;
      date <= endDate;
      date = shiftUtcDate(date, 1)
    ) {
      const metrics = byDate.get(date) ?? [];
      const overall = metrics.find((row) => row.key === '__all__') ?? {
        key: '__all__',
        label: 'All analyzed messages',
        messages: 0,
        negativeMessages: 0,
        issueMessages: 0,
        questionMessages: 0,
        contributors: 0,
        channels: 0,
      };
      series.push({
        date,
        overall,
        topics: metrics.filter((row) => row.key !== '__all__'),
      });
    }
    return series;
  }

  saveContentTrendCards(guildId, trendDate, cards) {
    const timestamp = new Date().toISOString();
    transaction(this.database, () => {
      this.database.prepare(`
        DELETE FROM content_trend_cards
        WHERE guild_id = ? AND trend_date = ?
      `).run(guildId, trendDate);
      const insert = this.database.prepare(`
        INSERT INTO content_trend_cards(
          guild_id, trend_date, signal_key, card_json, created_at
        ) VALUES (?, ?, ?, ?, ?)
      `);
      for (const card of cards) {
        insert.run(
          guildId,
          trendDate,
          String(card.signalKey).slice(0, 120),
          JSON.stringify(card),
          timestamp,
        );
      }
    });
    return this.listContentTrendCards(guildId, Math.max(1, cards.length), {
      startDate: trendDate,
      endDate: trendDate,
    });
  }

  listContentTrendCards(guildId, limit = 50, {
    startDate = null,
    endDate = null,
  } = {}) {
    const clauses = ['guild_id = ?'];
    const values = [guildId];
    if (startDate) {
      clauses.push('trend_date >= ?');
      values.push(startDate);
    }
    if (endDate) {
      clauses.push('trend_date <= ?');
      values.push(endDate);
    }
    values.push(Math.max(1, Math.min(500, Number(limit) || 50)));
    return this.database.prepare(`
      SELECT trend_date AS trendDate, signal_key AS signalKey,
             card_json AS cardJson, created_at AS createdAt
      FROM content_trend_cards
      WHERE ${clauses.join(' AND ')}
      ORDER BY trend_date DESC, signal_key
      LIMIT ?
    `).all(...values).map((row) => ({
      ...parseJson(row.cardJson),
      trendDate: row.trendDate,
      signalKey: row.signalKey,
      createdAt: row.createdAt,
    }));
  }

  saveContentDiscovery(guildId, discoveryDate, clusters, {
    method = 'tfidf_nmf',
    inputMessages = 0,
    documentCount = 0,
  } = {}) {
    const timestamp = new Date().toISOString();
    transaction(this.database, () => {
      this.database.prepare(`
        DELETE FROM content_emerging_topics
        WHERE guild_id = ? AND discovery_date = ?
      `).run(guildId, discoveryDate);
      this.database.prepare(`
        INSERT INTO content_discovery_runs(
          guild_id, discovery_date, method, input_messages, document_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, discovery_date) DO UPDATE SET
          method = excluded.method,
          input_messages = excluded.input_messages,
          document_count = excluded.document_count,
          created_at = excluded.created_at
      `).run(
        guildId,
        discoveryDate,
        method,
        Math.max(0, Number(inputMessages) || 0),
        Math.max(0, Number(documentCount) || 0),
        timestamp,
      );
      const insert = this.database.prepare(`
        INSERT INTO content_emerging_topics(
          guild_id, discovery_date, cluster_key, label, keywords_json,
          document_count, message_count, contributor_count, channel_count,
          confidence, method, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const cluster of clusters) {
        insert.run(
          guildId,
          discoveryDate,
          String(cluster.clusterKey).slice(0, 64),
          String(cluster.label).slice(0, 160),
          JSON.stringify((cluster.keywords ?? []).slice(0, 8)),
          Math.max(0, Number(cluster.documentCount) || 0),
          Math.max(0, Number(cluster.messageCount) || 0),
          Math.max(0, Number(cluster.contributorCount) || 0),
          Math.max(0, Number(cluster.channelCount) || 0),
          Math.max(0, Math.min(1, Number(cluster.confidence) || 0)),
          String(cluster.method ?? method).slice(0, 40),
          timestamp,
        );
      }
    });
    return this.listEmergingTopics(guildId, Math.max(1, clusters.length), {
      startDate: discoveryDate,
      endDate: discoveryDate,
    });
  }

  getContentDiscoveryRun(guildId, discoveryDate) {
    return this.database.prepare(`
      SELECT guild_id AS guildId, discovery_date AS discoveryDate, method,
             input_messages AS inputMessages, document_count AS documentCount,
             created_at AS createdAt
      FROM content_discovery_runs
      WHERE guild_id = ? AND discovery_date = ?
    `).get(guildId, discoveryDate) ?? null;
  }

  listEmergingTopics(guildId, limit = 50, {
    startDate = null,
    endDate = null,
  } = {}) {
    const clauses = ['guild_id = ?'];
    const values = [guildId];
    if (startDate) {
      clauses.push('discovery_date >= ?');
      values.push(startDate);
    }
    if (endDate) {
      clauses.push('discovery_date <= ?');
      values.push(endDate);
    }
    values.push(Math.max(1, Math.min(500, Number(limit) || 50)));
    const rows = this.database.prepare(`
      SELECT discovery_date AS discoveryDate, cluster_key AS clusterKey, label,
             keywords_json AS keywordsJson, document_count AS documentCount,
             message_count AS messageCount,
             contributor_count AS contributorCount,
             channel_count AS channelCount, confidence, method, created_at AS createdAt
      FROM content_emerging_topics
      WHERE ${clauses.join(' AND ')}
      ORDER BY discovery_date DESC, message_count DESC, cluster_key
      LIMIT ?
    `).all(...values);
    const history = new Map(this.database.prepare(`
      SELECT cluster_key AS clusterKey, MIN(discovery_date) AS firstSeenDate,
             MAX(discovery_date) AS lastSeenDate,
             COUNT(DISTINCT discovery_date) AS daysSeen,
             SUM(message_count) AS lifetimeMessages
      FROM content_emerging_topics
      WHERE guild_id = ?
      GROUP BY cluster_key
    `).all(guildId).map((row) => [row.clusterKey, row]));
    return rows.map((row) => ({
      ...row,
      keywords: parseJson(row.keywordsJson, []),
      documentCount: Number(row.documentCount),
      messageCount: Number(row.messageCount),
      contributorCount: Number(row.contributorCount),
      channelCount: Number(row.channelCount),
      confidence: Number(row.confidence),
      firstSeenDate: history.get(row.clusterKey)?.firstSeenDate ?? row.discoveryDate,
      lastSeenDate: history.get(row.clusterKey)?.lastSeenDate ?? row.discoveryDate,
      daysSeen: Number(history.get(row.clusterKey)?.daysSeen) || 1,
      lifetimeMessages: Number(history.get(row.clusterKey)?.lifetimeMessages)
        || Number(row.messageCount),
    }));
  }

  async queueContentExcerpt({
    guildId,
    messageId,
    authorHash,
    channelId,
    topics = [],
    sentiment = 'neutral',
    issueState = 'none',
    analysisVersion = 1,
    ciphertext,
    iv,
    authTag,
    createdAt = new Date(),
    expiresAt,
  }) {
    const created = toIso(createdAt);
    this.database.prepare(`
      INSERT OR IGNORE INTO content_analysis_queue(
        guild_id, message_id, author_hash, metric_date, channel_id, topics_json,
        sentiment, issue_state, analysis_version, ciphertext, iv, auth_tag,
        created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      guildId,
      messageId,
      authorHash,
      utcDay(createdAt),
      channelId,
      JSON.stringify(topics),
      sentiment,
      issueState,
      Number.isInteger(analysisVersion) && analysisVersion > 0 ? analysisVersion : 1,
      ciphertext,
      iv,
      authTag,
      created,
      toIso(expiresAt),
    );
  }

  async recordMemberReviewEvidence({
    guildId,
    userId,
    messageId,
    channelId,
    sentiment = 'neutral',
    sentimentScore = 0,
    flags = [],
    topics = [],
    issueState = 'none',
    evidence = {},
    analysisVersion = 1,
    ciphertext,
    iv,
    authTag,
    createdAt = new Date(),
    expiresAt,
  }) {
    if (!guildId || !userId || !messageId || !channelId || !expiresAt) return false;
    return Boolean(this.database.prepare(`
      INSERT OR IGNORE INTO content_member_review_evidence(
        guild_id, user_id, message_hash, channel_id, sentiment,
        sentiment_score, flags_json, topics_json, issue_state, evidence_json,
        analysis_version, ciphertext, iv, auth_tag, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      guildId,
      userId,
      stableHash(guildId, messageId),
      channelId,
      ['positive', 'negative'].includes(sentiment) ? sentiment : 'neutral',
      Number(sentimentScore) || 0,
      JSON.stringify([...new Set(flags.map(String))]),
      JSON.stringify([...new Set(topics.map(String))]),
      ['issue', 'resolved', 'question'].includes(issueState) ? issueState : 'none',
      JSON.stringify(evidence && typeof evidence === 'object' ? evidence : {}),
      Number.isInteger(analysisVersion) && analysisVersion > 0 ? analysisVersion : 1,
      ciphertext,
      iv,
      authTag,
      toIso(createdAt),
      toIso(expiresAt),
    ).changes);
  }

  listMemberReviewEvidence(guildId, userId, limit = 20) {
    return this.database.prepare(`
      SELECT id, channel_id AS channelId, sentiment,
             sentiment_score AS sentimentScore, flags_json AS flagsJson,
             topics_json AS topicsJson, issue_state AS issueState,
             evidence_json AS evidenceJson, analysis_version AS analysisVersion,
             ciphertext, iv, auth_tag AS authTag, created_at AS createdAt,
             expires_at AS expiresAt
      FROM content_member_review_evidence
      WHERE guild_id = ? AND user_id = ? AND expires_at >= ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(
      guildId,
      userId,
      toIso(new Date()),
      Math.max(1, Math.min(50, Number(limit) || 20)),
    ).map((row) => ({
      ...row,
      sentimentScore: Number(row.sentimentScore),
      flags: parseJson(row.flagsJson, []),
      topics: parseJson(row.topicsJson, []),
      evidence: parseJson(row.evidenceJson),
    }));
  }

  async purgeExpiredMemberReviewEvidence(now = new Date()) {
    return Number(this.database.prepare(`
      DELETE FROM content_member_review_evidence WHERE expires_at < ?
    `).run(toIso(now)).changes);
  }

  listContentQueue(guildId, metricDate, limit = 200) {
    return this.database.prepare(`
      SELECT id, channel_id AS channelId, topics_json AS topicsJson,
             author_hash AS authorHash, sentiment, issue_state AS issueState,
             analysis_version AS analysisVersion, ciphertext, iv,
             auth_tag AS authTag, created_at AS createdAt
      FROM content_analysis_queue
      WHERE guild_id = ? AND metric_date = ?
      ORDER BY
        CASE WHEN issue_state IN ('issue', 'resolved') THEN 0 ELSE 1 END,
        id
      LIMIT ?
    `).all(guildId, metricDate, Math.max(1, Math.min(2_000, Number(limit) || 200)))
      .map((row) => ({
        ...row,
        topics: parseJson(row.topicsJson, []),
      }));
  }

  async deleteContentQueueEntries(ids) {
    const selected = [...new Set(ids.map(Number).filter(Number.isInteger))];
    if (!selected.length) return 0;
    return Number(this.database.prepare(`
      DELETE FROM content_analysis_queue
      WHERE id IN (${selected.map(() => '?').join(', ')})
    `).run(...selected).changes);
  }

  async purgeExpiredContentQueue(now = new Date()) {
    return Number(this.database.prepare(`
      DELETE FROM content_analysis_queue WHERE expires_at < ?
    `).run(toIso(now)).changes);
  }

  saveDailyContentSummary(guildId, summaryDate, summary, {
    source = 'heuristic',
    model = null,
    inputMessages = 0,
  } = {}) {
    const timestamp = new Date().toISOString();
    this.database.prepare(`
      INSERT INTO daily_content_summaries(
        guild_id, summary_date, source, model, input_messages, summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, summary_date) DO UPDATE SET
        source = excluded.source,
        model = excluded.model,
        input_messages = excluded.input_messages,
        summary_json = excluded.summary_json,
        created_at = excluded.created_at
    `).run(
      guildId,
      summaryDate,
      source,
      model,
      inputMessages,
      JSON.stringify(summary),
      timestamp,
    );
    return this.getDailyContentSummary(guildId, summaryDate);
  }

  getDailyContentSummary(guildId, summaryDate) {
    const row = this.database.prepare(`
      SELECT guild_id AS guildId, summary_date AS summaryDate, source, model,
             input_messages AS inputMessages, summary_json AS summaryJson,
             created_at AS createdAt
      FROM daily_content_summaries
      WHERE guild_id = ? AND summary_date = ?
    `).get(guildId, summaryDate);
    return row ? { ...row, summary: parseJson(row.summaryJson) } : null;
  }

  listDailyContentSummaries(guildId, limit = 14, {
    startDate = null,
    endDate = null,
  } = {}) {
    const clauses = ['guild_id = ?'];
    const values = [guildId];
    if (startDate) {
      clauses.push('summary_date >= ?');
      values.push(startDate);
    }
    if (endDate) {
      clauses.push('summary_date <= ?');
      values.push(endDate);
    }
    values.push(Math.max(1, Math.min(365, Number(limit) || 14)));
    return this.database.prepare(`
      SELECT guild_id AS guildId, summary_date AS summaryDate, source, model,
             input_messages AS inputMessages, summary_json AS summaryJson,
             created_at AS createdAt
      FROM daily_content_summaries
      WHERE ${clauses.join(' AND ')}
      ORDER BY summary_date DESC
      LIMIT ?
    `).all(...values).map((row) => ({
      ...row,
      summary: parseJson(row.summaryJson),
    }));
  }

  saveWeeklyContentSummary(guildId, periodStart, periodEnd, summary, {
    source = 'heuristic',
    model = null,
  } = {}) {
    const timestamp = new Date().toISOString();
    this.database.prepare(`
      INSERT INTO weekly_content_summaries(
        guild_id, period_start, period_end, source, model, summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, period_end) DO UPDATE SET
        period_start = excluded.period_start,
        source = excluded.source,
        model = excluded.model,
        summary_json = excluded.summary_json,
        created_at = excluded.created_at
    `).run(
      guildId,
      periodStart,
      periodEnd,
      source,
      model,
      JSON.stringify(summary),
      timestamp,
    );
    return this.getWeeklyContentSummary(guildId, periodEnd);
  }

  getWeeklyContentSummary(guildId, periodEnd) {
    const row = this.database.prepare(`
      SELECT guild_id AS guildId, period_start AS periodStart,
             period_end AS periodEnd, source, model, summary_json AS summaryJson,
             created_at AS createdAt, published_at AS publishedAt
      FROM weekly_content_summaries
      WHERE guild_id = ? AND period_end = ?
    `).get(guildId, periodEnd);
    return row ? { ...row, summary: parseJson(row.summaryJson) } : null;
  }

  listWeeklyContentSummaries(guildId, limit = 12) {
    return this.database.prepare(`
      SELECT guild_id AS guildId, period_start AS periodStart,
             period_end AS periodEnd, source, model, summary_json AS summaryJson,
             created_at AS createdAt, published_at AS publishedAt
      FROM weekly_content_summaries
      WHERE guild_id = ?
      ORDER BY period_end DESC
      LIMIT ?
    `).all(guildId, Math.max(1, Math.min(104, Number(limit) || 12))).map((row) => ({
      ...row,
      summary: parseJson(row.summaryJson),
    }));
  }

  async markWeeklyContentSummaryPublished(guildId, periodEnd, publishedAt = new Date()) {
    this.database.prepare(`
      UPDATE weekly_content_summaries SET published_at = ?
      WHERE guild_id = ? AND period_end = ?
    `).run(toIso(publishedAt), guildId, periodEnd);
  }

  async recordVoice(guildId, userId, channelId, seconds, date = new Date()) {
    const amount = Math.max(0, Math.round(seconds));
    if (!amount) return;
    const day = utcDay(date);
    const hour = new Date(date).getUTCHours();
    transaction(this.database, () => {
      this.ensureDay(guildId, date);
      this.database.prepare(`
        UPDATE daily_metrics SET voice_seconds = voice_seconds + ?
        WHERE guild_id = ? AND metric_date = ?
      `).run(amount, guildId, day);
      this.database.prepare(`
        INSERT INTO daily_user_metrics(guild_id, metric_date, user_id, voice_seconds)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(guild_id, metric_date, user_id) DO UPDATE SET
          voice_seconds = voice_seconds + excluded.voice_seconds
      `).run(guildId, day, userId, amount);
      this.database.prepare(`
        INSERT INTO daily_user_hourly_metrics(
          guild_id, metric_date, user_id, hour_utc, voice_seconds
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, metric_date, user_id, hour_utc) DO UPDATE SET
          voice_seconds = voice_seconds + excluded.voice_seconds
      `).run(guildId, day, userId, hour, amount);
      this.database.prepare(`
        INSERT INTO daily_channel_metrics(guild_id, metric_date, channel_id, voice_seconds)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(guild_id, metric_date, channel_id) DO UPDATE SET
          voice_seconds = voice_seconds + excluded.voice_seconds
      `).run(guildId, day, channelId, amount);
    });
  }

  async recordStatus(guildId, status, seconds, date = new Date()) {
    const day = this.ensureDay(guildId, date);
    const row = this.database.prepare(`
      SELECT statuses_json FROM daily_metrics WHERE guild_id = ? AND metric_date = ?
    `).get(guildId, day);
    const statuses = parseJson(row.statuses_json);
    statuses[status ?? 'offline'] = (statuses[status ?? 'offline'] ?? 0) + Math.max(0, Math.round(seconds));
    this.database.prepare(`
      UPDATE daily_metrics SET statuses_json = ? WHERE guild_id = ? AND metric_date = ?
    `).run(JSON.stringify(statuses), guildId, day);
  }

  async recordActivity(guildId, userId, activity, seconds, date = new Date()) {
    const amount = Math.max(0, Math.round(seconds));
    if (!amount) return;
    const day = this.ensureDay(guildId, date);
    transaction(this.database, () => {
      const daily = this.database.prepare(`
        SELECT activities_json FROM daily_metrics WHERE guild_id = ? AND metric_date = ?
      `).get(guildId, day);
      const activities = parseJson(daily.activities_json);
      activities[activity] = (activities[activity] ?? 0) + amount;
      this.database.prepare(`
        UPDATE daily_metrics SET activities_json = ? WHERE guild_id = ? AND metric_date = ?
      `).run(JSON.stringify(activities), guildId, day);

      const user = this.database.prepare(`
        SELECT activities_json FROM daily_user_metrics
        WHERE guild_id = ? AND metric_date = ? AND user_id = ?
      `).get(guildId, day, userId);
      const userActivities = parseJson(user?.activities_json);
      userActivities[activity] = (userActivities[activity] ?? 0) + amount;
      this.database.prepare(`
        INSERT INTO daily_user_metrics(guild_id, metric_date, user_id, activities_json)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(guild_id, metric_date, user_id) DO UPDATE SET
          activities_json = excluded.activities_json
      `).run(guildId, day, userId, JSON.stringify(userActivities));
    });
  }

  async recordMemberCount(guildId, count, date = new Date()) {
    const day = this.ensureDay(guildId, date);
    this.database.prepare(`
      UPDATE daily_metrics SET member_count = ? WHERE guild_id = ? AND metric_date = ?
    `).run(count, guildId, day);
  }

  async recordJoin(guildId, date = new Date()) {
    const day = this.ensureDay(guildId, date);
    this.database.prepare(`
      UPDATE daily_metrics SET joins = joins + 1 WHERE guild_id = ? AND metric_date = ?
    `).run(guildId, day);
  }

  async recordLeave(guildId, date = new Date()) {
    const day = this.ensureDay(guildId, date);
    this.database.prepare(`
      UPDATE daily_metrics SET leaves = leaves + 1 WHERE guild_id = ? AND metric_date = ?
    `).run(guildId, day);
  }

  dateRange(days, now = new Date()) {
    const dates = [...includedDays(days, now)].sort();
    return [dates[0], dates.at(-1)];
  }

  summary(guildId, days, now = new Date()) {
    const [start, end] = this.dateRange(days, now);
    const result = EMPTY_SUMMARY();
    const totals = this.database.prepare(`
      SELECT COALESCE(SUM(messages), 0) AS messages,
             COALESCE(SUM(joins), 0) AS joins,
             COALESCE(SUM(leaves), 0) AS leaves,
             COALESCE(SUM(voice_seconds), 0) AS voice_seconds
      FROM daily_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
    `).get(guildId, start, end);
    result.messages = totals.messages;
    result.joins = totals.joins;
    result.leaves = totals.leaves;
    result.voiceSeconds = totals.voice_seconds;

    for (const row of this.database.prepare(`
      SELECT user_id, SUM(messages) AS messages, SUM(voice_seconds) AS voice_seconds
      FROM daily_user_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY user_id
    `).all(guildId, start, end)) {
      if (row.messages) result.users[row.user_id] = row.messages;
      if (row.voice_seconds) result.voiceUsers[row.user_id] = row.voice_seconds;
    }
    for (const row of this.database.prepare(`
      SELECT channel_id, SUM(messages) AS messages, SUM(voice_seconds) AS voice_seconds
      FROM daily_channel_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      GROUP BY channel_id
    `).all(guildId, start, end)) {
      if (row.messages) result.channels[row.channel_id] = row.messages;
      if (row.voice_seconds) result.voiceChannels[row.channel_id] = row.voice_seconds;
    }
    for (const row of this.database.prepare(`
      SELECT statuses_json, activities_json, member_count
      FROM daily_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      ORDER BY metric_date
    `).all(guildId, start, end)) {
      mergeMap(result.statuses, parseJson(row.statuses_json));
      mergeMap(result.activities, parseJson(row.activities_json));
      if (row.member_count !== null) result.memberCount = row.member_count;
    }
    for (const row of this.database.prepare(`
      SELECT user_id, activities_json FROM daily_user_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
    `).all(guildId, start, end)) {
      mergeMap((result.activityUsers[row.user_id] ??= {}), parseJson(row.activities_json));
    }
    return result;
  }

  dailySeries(guildId, days, now = new Date()) {
    const rows = new Map(this.database.prepare(`
      SELECT * FROM daily_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
    `).all(guildId, ...this.dateRange(days, now)).map((row) => [row.metric_date, row]));
    return [...includedDays(days, now)].sort().map((date) => {
      const row = rows.get(date);
      const users = {};
      const voiceUsers = {};
      const activityUsers = {};
      for (const user of this.database.prepare(`
        SELECT user_id, messages, voice_seconds, activities_json
        FROM daily_user_metrics WHERE guild_id = ? AND metric_date = ?
      `).all(guildId, date)) {
        if (user.messages) users[user.user_id] = user.messages;
        if (user.voice_seconds) voiceUsers[user.user_id] = user.voice_seconds;
        const activities = parseJson(user.activities_json);
        if (Object.keys(activities).length) activityUsers[user.user_id] = activities;
      }
      const channels = {};
      const voiceChannels = {};
      for (const channel of this.database.prepare(`
        SELECT channel_id, messages, voice_seconds
        FROM daily_channel_metrics WHERE guild_id = ? AND metric_date = ?
      `).all(guildId, date)) {
        if (channel.messages) channels[channel.channel_id] = channel.messages;
        if (channel.voice_seconds) voiceChannels[channel.channel_id] = channel.voice_seconds;
      }
      return {
        date,
        messages: row?.messages ?? 0,
        joins: row?.joins ?? 0,
        leaves: row?.leaves ?? 0,
        users,
        channels,
        voiceSeconds: row?.voice_seconds ?? 0,
        voiceUsers,
        voiceChannels,
        statuses: parseJson(row?.statuses_json),
        activities: parseJson(row?.activities_json),
        activityUsers,
        memberCount: row?.member_count ?? null,
      };
    });
  }

  customEventSeries(guildId, definition, days, now = new Date()) {
    const [start, end] = this.dateRange(days, now);
    const dates = [...includedDays(days, now)].sort();
    if (definition.type === 'first_messages') {
      const values = new Map(this.database.prepare(`
        SELECT first_message_date AS date, COUNT(*) AS value
        FROM (
          SELECT SUBSTR(MIN(first_posted_at), 1, 10) AS first_message_date
          FROM member_channels
          WHERE guild_id = ?
          GROUP BY user_id
        )
        WHERE first_message_date BETWEEN ? AND ?
        GROUP BY first_message_date
      `).all(guildId, start, end).map((row) => [row.date, Number(row.value)]));
      return dates.map((date) => ({ date, value: values.get(date) ?? 0 }));
    }
    if (definition.type === 'role_grants') {
      if (!definition.roleId) return dates.map((date) => ({ date, value: 0 }));
      const values = new Map(this.database.prepare(`
        SELECT SUBSTR(granted_at, 1, 10) AS date, COUNT(*) AS value
        FROM role_history
        WHERE guild_id = ? AND role_id = ?
          AND SUBSTR(granted_at, 1, 10) BETWEEN ? AND ?
        GROUP BY SUBSTR(granted_at, 1, 10)
      `).all(
        guildId,
        definition.roleId,
        start,
        end,
      ).map((row) => [row.date, Number(row.value)]));
      return dates.map((date) => ({ date, value: values.get(date) ?? 0 }));
    }
    return this.dailySeries(guildId, days, now).map((day) => {
      let value = 0;
      if (definition.type === 'messages') {
        value = definition.channelId
          ? day.channels?.[definition.channelId] ?? 0
          : day.messages;
      } else if (definition.type === 'voice_minutes') {
        value = (definition.channelId
          ? day.voiceChannels?.[definition.channelId] ?? 0
          : day.voiceSeconds) / 60;
      } else if (definition.type === 'joins') value = day.joins;
      else if (definition.type === 'leaves') value = day.leaves;
      else if (definition.type === 'active_members') {
        value = new Set([
          ...Object.keys(day.users ?? {}),
          ...Object.keys(day.voiceUsers ?? {}),
        ]).size;
      }
      return { date: day.date, value };
    });
  }

  onboardingFunnel(
    guildId,
    days,
    {
      roleId = '',
      activationWindowDays = 7,
      now = new Date(),
    } = {},
  ) {
    const [start, end] = this.dateRange(days, now);
    const members = this.database.prepare(`
      SELECT members.user_id AS userId, members.first_seen AS firstSeen,
             (
               SELECT MIN(channels.first_posted_at)
               FROM member_channels AS channels
               WHERE channels.guild_id = members.guild_id
                 AND channels.user_id = members.user_id
             ) AS firstMessageAt,
             (
               SELECT MIN(metrics.metric_date)
               FROM daily_user_metrics AS metrics
               WHERE metrics.guild_id = members.guild_id
                 AND metrics.user_id = members.user_id
                 AND metrics.voice_seconds > 0
             ) AS firstVoiceDate,
             (
               SELECT MIN(history.granted_at)
               FROM role_history AS history
               WHERE history.guild_id = members.guild_id
                 AND history.user_id = members.user_id
                 AND history.role_id = ?
             ) AS verifiedAt
      FROM guild_members AS members
      WHERE members.guild_id = ?
        AND SUBSTR(members.first_seen, 1, 10) BETWEEN ? AND ?
    `).all(roleId || '__no_role__', guildId, start, end);
    const windowMs = Math.max(1, Number(activationWindowDays) || 7) * 86_400_000;
    const withinWindow = (firstSeen, milestone) => (
      Boolean(firstSeen && milestone)
      && new Date(milestone).getTime() >= new Date(firstSeen).getTime()
      && new Date(milestone).getTime() - new Date(firstSeen).getTime() <= windowMs
    );
    const activityDates = new Map();
    for (const row of this.database.prepare(`
      SELECT user_id AS userId, metric_date AS date
      FROM daily_user_metrics
      WHERE guild_id = ? AND (messages > 0 OR voice_seconds > 0)
    `).all(guildId)) {
      const values = activityDates.get(row.userId) ?? new Set();
      values.add(row.date);
      activityDates.set(row.userId, values);
    }
    const eligibleD7 = members.filter((member) => (
      member.firstSeen
      && shiftUtcDate(utcDay(new Date(member.firstSeen)), 7) <= end
    ));
    const retainedD7 = eligibleD7.filter((member) => (
      activityDates.get(member.userId)?.has(
        shiftUtcDate(utcDay(new Date(member.firstSeen)), 7),
      )
    ));
    return {
      period: { start, end },
      activationWindowDays,
      roleId,
      joined: members.length,
      verified: roleId
        ? members.filter((member) => withinWindow(member.firstSeen, member.verifiedAt)).length
        : null,
      firstMessage: members.filter(
        (member) => withinWindow(member.firstSeen, member.firstMessageAt),
      ).length,
      firstVoice: members.filter((member) => withinWindow(
        member.firstSeen,
        member.firstVoiceDate
          ? `${member.firstVoiceDate}T23:59:59.999Z`
          : null,
      )).length,
      activated: members.filter((member) => (
        withinWindow(member.firstSeen, member.firstMessageAt)
        || withinWindow(
          member.firstSeen,
          member.firstVoiceDate
            ? `${member.firstVoiceDate}T23:59:59.999Z`
            : null,
        )
      )).length,
      d7Eligible: eligibleD7.length,
      retainedD7: retainedD7.length,
    };
  }

  kpiMemberInputs(guildId, currentPeriodStart) {
    const activity = new Map(this.database.prepare(`
      SELECT user_id,
             MIN(CASE WHEN voice_seconds > 0 THEN metric_date END) AS first_voice_date,
             MAX(CASE WHEN messages > 0 OR voice_seconds > 0 THEN metric_date END) AS last_active_date,
             MAX(CASE
               WHEN metric_date < ? AND (messages > 0 OR voice_seconds > 0)
               THEN metric_date
             END) AS previous_active_date
      FROM daily_user_metrics
      WHERE guild_id = ?
      GROUP BY user_id
    `).all(currentPeriodStart, guildId).map((row) => [row.user_id, row]));

    return this.database.prepare(`
      SELECT members.user_id AS userId,
             members.first_seen AS firstSeen,
             members.left_at AS leftAt,
             MIN(channels.first_posted_at) AS firstMessageAt
      FROM guild_members AS members
      LEFT JOIN member_channels AS channels
        ON channels.guild_id = members.guild_id
       AND channels.user_id = members.user_id
      WHERE members.guild_id = ?
      GROUP BY members.user_id, members.first_seen, members.left_at
    `).all(guildId).map((member) => {
      const memberActivity = activity.get(member.userId);
      const firstVoiceAt = memberActivity?.first_voice_date
        ? `${memberActivity.first_voice_date}T23:59:59.999Z`
        : null;
      const contributions = [member.firstMessageAt, firstVoiceAt].filter(Boolean).sort();
      return {
        ...member,
        firstContributionAt: contributions[0] ?? null,
        lastActiveDate: memberActivity?.last_active_date ?? null,
        previousActiveDate: memberActivity?.previous_active_date ?? null,
      };
    });
  }

  kpiReport(guildId, days = 30, now = new Date()) {
    const rangeDays = Math.max(1, Math.min(365, Math.round(Number(days) || 30)));
    const end = utcDay(now);
    const start = shiftUtcDate(end, -(rangeDays - 1));
    const previousStart = shiftUtcDate(start, -rangeDays);
    const dataStart = [previousStart, shiftUtcDate(end, -29)].sort()[0];
    const dailyRows = this.database.prepare(`
      SELECT metric_date AS date, user_id AS userId,
             messages, voice_seconds AS voiceSeconds
      FROM daily_user_metrics
      WHERE guild_id = ? AND metric_date BETWEEN ? AND ?
      ORDER BY metric_date, user_id
    `).all(guildId, dataStart, end);
    return calculateKpiReport({
      guildId,
      days: rangeDays,
      now,
      members: this.kpiMemberInputs(guildId, start),
      dailyRows,
      settings: this.getSettings(guildId).kpis,
    });
  }

  listKpiMembers(guildId, segment = 'atRisk', now = new Date()) {
    const settings = this.getSettings(guildId).kpis;
    const currentStart = shiftUtcDate(utcDay(now), -(settings.activeWindowDays - 1));
    const segments = classifyKpiMembers(
      this.kpiMemberInputs(guildId, currentStart),
      now,
      settings,
    );
    const selected = Object.hasOwn(segments, segment) ? segments[segment] : segments.atRisk;
    return selected
      .map((member) => ({
        userId: member.userId,
        firstSeen: member.firstSeen,
        firstContributionAt: member.firstContributionAt,
        lastActiveDate: member.lastActiveDate,
        inactiveDays: member.inactiveDays ?? null,
        segment,
      }))
      .sort((left, right) => (
        (right.inactiveDays ?? Number.MAX_SAFE_INTEGER)
        - (left.inactiveDays ?? Number.MAX_SAFE_INTEGER)
      ));
  }

  archiveWeeklySnapshot(guildId, now = new Date()) {
    const { weekStart, weekEnd } = previousIsoWeek(now);
    const report = this.kpiReport(
      guildId,
      7,
      new Date(`${weekEnd}T23:59:59.999Z`),
    );
    this.database.prepare(`
      INSERT OR IGNORE INTO weekly_kpi_snapshots(
        guild_id, week_start, week_end, snapshot_json, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      guildId,
      weekStart,
      weekEnd,
      JSON.stringify(report),
      new Date().toISOString(),
    );
    return this.getWeeklySnapshot(guildId, weekStart);
  }

  getWeeklySnapshot(guildId, weekStart) {
    const row = this.database.prepare(`
      SELECT guild_id AS guildId, week_start AS weekStart, week_end AS weekEnd,
             snapshot_json AS snapshotJson, created_at AS createdAt
      FROM weekly_kpi_snapshots
      WHERE guild_id = ? AND week_start = ?
    `).get(guildId, weekStart);
    return row ? {
      guildId: row.guildId,
      weekStart: row.weekStart,
      weekEnd: row.weekEnd,
      createdAt: row.createdAt,
      report: parseJson(row.snapshotJson),
    } : null;
  }

  listWeeklySnapshots(guildId, limit = 12) {
    return this.database.prepare(`
      SELECT guild_id AS guildId, week_start AS weekStart, week_end AS weekEnd,
             snapshot_json AS snapshotJson, created_at AS createdAt
      FROM weekly_kpi_snapshots
      WHERE guild_id = ?
      ORDER BY week_start DESC
      LIMIT ?
    `).all(guildId, Math.max(1, Math.min(104, Number(limit) || 12))).map((row) => ({
      guildId: row.guildId,
      weekStart: row.weekStart,
      weekEnd: row.weekEnd,
      createdAt: row.createdAt,
      report: parseJson(row.snapshotJson),
    }));
  }

  archiveDailySnapshot(guildId, now = new Date()) {
    const snapshotDate = shiftUtcDate(utcDay(now), -1);
    const report = this.kpiReport(
      guildId,
      30,
      new Date(`${snapshotDate}T23:59:59.999Z`),
    );
    this.database.prepare(`
      INSERT OR IGNORE INTO daily_kpi_snapshots(
        guild_id, snapshot_date, snapshot_json, created_at
      ) VALUES (?, ?, ?, ?)
    `).run(
      guildId,
      snapshotDate,
      JSON.stringify(report),
      new Date().toISOString(),
    );
    return this.getDailySnapshot(guildId, snapshotDate);
  }

  getDailySnapshot(guildId, snapshotDate) {
    const row = this.database.prepare(`
      SELECT guild_id AS guildId, snapshot_date AS snapshotDate,
             snapshot_json AS snapshotJson, created_at AS createdAt
      FROM daily_kpi_snapshots
      WHERE guild_id = ? AND snapshot_date = ?
    `).get(guildId, snapshotDate);
    return row ? {
      guildId: row.guildId,
      snapshotDate: row.snapshotDate,
      createdAt: row.createdAt,
      report: parseJson(row.snapshotJson),
    } : null;
  }

  listDailySnapshots(guildId, limit = 90) {
    return this.database.prepare(`
      SELECT guild_id AS guildId, snapshot_date AS snapshotDate,
             snapshot_json AS snapshotJson, created_at AS createdAt
      FROM daily_kpi_snapshots
      WHERE guild_id = ?
      ORDER BY snapshot_date DESC
      LIMIT ?
    `).all(guildId, Math.max(1, Math.min(365, Number(limit) || 90))).map((row) => ({
      guildId: row.guildId,
      snapshotDate: row.snapshotDate,
      createdAt: row.createdAt,
      report: parseJson(row.snapshotJson),
    }));
  }

  async forgetUser(guildId, userId) {
    const linked = this.database.prepare(`
      SELECT COALESCE(SUM(messages), 0) + COALESCE(SUM(voice_seconds), 0) AS total
      FROM daily_user_metrics WHERE guild_id = ? AND user_id = ?
    `).get(guildId, userId).total;
    const authorHash = createHash('sha256')
      .update(`${guildId}:${userId}`)
      .digest('hex');
    transaction(this.database, () => {
      this.database.prepare(`
        DELETE FROM content_analysis_queue
        WHERE guild_id = ? AND author_hash = ?
      `).run(guildId, authorHash);
      for (const table of [
        'content_topic_contributors',
        'content_question_tracker',
        'content_message_fingerprints',
        'content_domain_occurrences',
      ]) {
        this.database.prepare(`
          DELETE FROM ${table}
          WHERE guild_id = ? AND author_hash = ?
        `).run(guildId, authorHash);
      }
      for (const table of [
        'announcement_reactions',
        'announcement_reaction_events',
        'scheduled_event_interest',
        'scheduled_event_interest_events',
      ]) {
        this.database.prepare(`
          DELETE FROM ${table}
          WHERE guild_id = ? AND user_hash = ?
        `).run(guildId, authorHash);
      }
      this.database.prepare(`
        DELETE FROM daily_member_content_metrics WHERE guild_id = ? AND user_id = ?
      `).run(guildId, userId);
      this.database.prepare(`
        DELETE FROM content_member_review_evidence WHERE guild_id = ? AND user_id = ?
      `).run(guildId, userId);
      this.database.prepare(`
        DELETE FROM daily_user_hourly_metrics WHERE guild_id = ? AND user_id = ?
      `).run(guildId, userId);
      this.database.prepare(`
        DELETE FROM daily_user_metrics WHERE guild_id = ? AND user_id = ?
      `).run(guildId, userId);
      this.database.prepare(`
        DELETE FROM guild_members WHERE guild_id = ? AND user_id = ?
      `).run(guildId, userId);
    });
    return linked;
  }

  exportGuild(guildId, days, now = new Date()) {
    return {
      schema_version: 4,
      generatedAt: now.toISOString(),
      guildId,
      days,
      summary: this.summary(guildId, days, now),
      daily: this.dailySeries(guildId, days, now),
      kpis: this.kpiReport(guildId, days, now),
      content: this.contentReport(guildId, days, now),
      engagement: this.engagementReport(guildId, days, now),
    };
  }

  async save() {}

  async backup(targetPath) {
    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
    securePath(dirname(targetPath), 0o700);
    // VACUUM INTO produces a consistent backup copy and works across all
    // node:sqlite versions (the standalone backup() export only exists on
    // newer Node releases). It requires the destination not to pre-exist.
    rmSync(targetPath, { force: true });
    this.database.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}'`);
    const backupCopy = new DatabaseSync(targetPath, { timeout: 5_000 });
    try {
      backupCopy.exec(`
        DELETE FROM content_analysis_queue;
        DELETE FROM content_member_review_evidence;
        VACUUM;
      `);
    } finally {
      backupCopy.close();
    }
    securePath(targetPath, 0o600);
  }

  close() {
    this.database?.close();
  }
}
