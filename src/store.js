import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { normalizeAnalyticsSettings } from './dashboard-analytics.js';
import {
  DEFAULT_ENGAGEMENT_SETTINGS,
  normalizeEngagementSettings,
} from './engagement.js';
import { normalizeKpiSettings } from './kpis.js';

const DEFAULT_SETTINGS = () => ({
  lookback: 7,
  excludedChannels: [],
  excludedMembers: [],
  excludedRoles: [],
  statroles: [],
  counters: [],
  engagement: { ...DEFAULT_ENGAGEMENT_SETTINGS },
  kpis: normalizeKpiSettings(),
  analytics: normalizeAnalyticsSettings(),
});

const EMPTY_DATA = () => ({ version: 2, guilds: {} });

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function includedDays(days, now = new Date()) {
  const result = new Set();
  const cursor = new Date(now);
  cursor.setUTCHours(0, 0, 0, 0);
  for (let index = 0; index < days; index += 1) {
    result.add(utcDay(cursor));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return result;
}

function emptyDay() {
  return {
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
  };
}

function hydrateDay(record = {}) {
  return Object.assign(emptyDay(), record);
}

function add(map, key, amount) {
  if (!key || !Number.isFinite(amount) || amount <= 0) return;
  map[key] = (map[key] ?? 0) + amount;
}

function mergeMap(target, source = {}) {
  for (const [key, value] of Object.entries(source)) add(target, key, value);
}

export class StatsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = EMPTY_DATA();
    this.saveChain = Promise.resolve();
  }

  async load() {
    try {
      this.data = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (![1, 2].includes(this.data.version) || typeof this.data.guilds !== 'object') {
        throw new Error('Unsupported stats data format');
      }
      if (this.data.version === 1) {
        this.data.version = 2;
        for (const guild of Object.values(this.data.guilds)) {
          guild.settings = DEFAULT_SETTINGS();
          for (const [date, record] of Object.entries(guild.days ?? {})) {
            guild.days[date] = hydrateDay(record);
          }
        }
        await this.save();
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(dirname(this.filePath), { recursive: true });
      await this.save();
    }
  }

  guild(guildId) {
    const guild = (this.data.guilds[guildId] ??= { days: {}, settings: DEFAULT_SETTINGS() });
    guild.settings = Object.assign(DEFAULT_SETTINGS(), guild.settings);
    guild.settings.kpis = normalizeKpiSettings(guild.settings.kpis);
    guild.settings.analytics = normalizeAnalyticsSettings(guild.settings.analytics);
    guild.settings.engagement = normalizeEngagementSettings(guild.settings.engagement);
    return guild;
  }

  day(guildId, date = new Date()) {
    const guild = this.guild(guildId);
    const key = utcDay(date);
    guild.days[key] = hydrateDay(guild.days[key]);
    return guild.days[key];
  }

  getSettings(guildId) {
    return this.guild(guildId).settings;
  }

  updateSettings(guildId, patch) {
    Object.assign(this.guild(guildId).settings, patch);
    this.guild(guildId).settings.kpis = normalizeKpiSettings(this.guild(guildId).settings.kpis);
    this.guild(guildId).settings.analytics = normalizeAnalyticsSettings(
      this.guild(guildId).settings.analytics,
    );
    this.guild(guildId).settings.engagement = normalizeEngagementSettings(
      this.guild(guildId).settings.engagement,
    );
    return this.save();
  }

  isExcluded(guildId, { channelId, userId, roleIds = [] } = {}) {
    const settings = this.getSettings(guildId);
    return (
      (channelId && settings.excludedChannels.includes(channelId)) ||
      (userId && settings.excludedMembers.includes(userId)) ||
      roleIds.some((roleId) => settings.excludedRoles.includes(roleId))
    );
  }

  recordMessage(guildId, userId, channelId, date = new Date()) {
    const day = this.day(guildId, date);
    day.messages += 1;
    add(day.users, userId, 1);
    add(day.channels, channelId, 1);
    return this.save();
  }

  recordVoice(guildId, userId, channelId, seconds, date = new Date()) {
    const amount = Math.max(0, Math.round(seconds));
    if (!amount) return Promise.resolve();
    const day = this.day(guildId, date);
    day.voiceSeconds += amount;
    add(day.voiceUsers, userId, amount);
    add(day.voiceChannels, channelId, amount);
    return this.save();
  }

  recordStatus(guildId, status, seconds, date = new Date()) {
    add(this.day(guildId, date).statuses, status ?? 'offline', Math.round(seconds));
    return this.save();
  }

  recordActivity(guildId, userId, activity, seconds, date = new Date()) {
    const day = this.day(guildId, date);
    add(day.activities, activity, Math.round(seconds));
    const userActivities = (day.activityUsers[userId] ??= {});
    add(userActivities, activity, Math.round(seconds));
    return this.save();
  }

  recordMemberCount(guildId, count, date = new Date()) {
    this.day(guildId, date).memberCount = count;
    return this.save();
  }

  recordJoin(guildId, date = new Date()) {
    this.day(guildId, date).joins += 1;
    return this.save();
  }

  recordLeave(guildId, date = new Date()) {
    this.day(guildId, date).leaves += 1;
    return this.save();
  }

  summary(guildId, days, now = new Date()) {
    const wanted = includedDays(days, now);
    const totals = {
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
    };
    const records = this.data.guilds[guildId]?.days ?? {};

    for (const [date, rawRecord] of Object.entries(records).sort(([a], [b]) => a.localeCompare(b))) {
      if (!wanted.has(date)) continue;
      const record = hydrateDay(rawRecord);
      totals.messages += record.messages;
      totals.joins += record.joins;
      totals.leaves += record.leaves;
      totals.voiceSeconds += record.voiceSeconds;
      if (record.memberCount !== null) totals.memberCount = record.memberCount;
      mergeMap(totals.users, record.users);
      mergeMap(totals.channels, record.channels);
      mergeMap(totals.voiceUsers, record.voiceUsers);
      mergeMap(totals.voiceChannels, record.voiceChannels);
      mergeMap(totals.statuses, record.statuses);
      mergeMap(totals.activities, record.activities);
      for (const [userId, activities] of Object.entries(record.activityUsers)) {
        mergeMap((totals.activityUsers[userId] ??= {}), activities);
      }
    }
    return totals;
  }

  dailySeries(guildId, days, now = new Date()) {
    const dates = [...includedDays(days, now)].sort();
    const records = this.data.guilds[guildId]?.days ?? {};
    return dates.map((date) => ({ date, ...hydrateDay(records[date]) }));
  }

  customEventSeries(guildId, definition, days, now = new Date()) {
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

  onboardingFunnel() {
    return null;
  }

  forgetUser(guildId, userId) {
    const records = this.data.guilds[guildId]?.days ?? {};
    let removed = 0;
    for (const record of Object.values(records)) {
      removed += (record.users?.[userId] ?? 0) + (record.voiceUsers?.[userId] ?? 0);
      delete record.users?.[userId];
      delete record.voiceUsers?.[userId];
      delete record.activityUsers?.[userId];
    }
    return this.save().then(() => removed);
  }

  exportGuild(guildId, days, now = new Date()) {
    return {
      generatedAt: now.toISOString(),
      guildId,
      days,
      summary: this.summary(guildId, days, now),
      daily: this.dailySeries(guildId, days, now),
    };
  }

  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    this.saveChain = this.saveChain.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.tmp`;
      await writeFile(temporaryPath, snapshot, 'utf8');
      await rename(temporaryPath, this.filePath);
    });
    return this.saveChain;
  }
}

export { DEFAULT_SETTINGS, includedDays, utcDay };
