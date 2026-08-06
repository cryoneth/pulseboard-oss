import 'dotenv/config';
import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
} from 'discord.js';
import { runAnalyticsAlerts } from './analytics-alerts.js';
import { createServer as createProbeServer } from 'node:net';
import { join, resolve } from 'node:path';
import { createContentIntelligence } from './content-reports.js';
import {
  isAnnouncementChannelCandidate,
  reactionEmojiKey,
  scheduledEventRecord,
} from './engagement.js';
import { startDashboard } from './dashboard.js';
import { handleInteraction } from './interactions.js';
import {
  applyStatroles,
  flushSessions,
  handlePresenceUpdate,
  handleVoiceUpdate,
  initializeSessions,
  updateCounters,
} from './services.js';
import { isStrongSecret, parseDiscordIds } from './security.js';
import { SqliteStatsStore } from './sqlite-store.js';

process.umask(0o077);

const { DISCORD_TOKEN } = process.env;
if (!DISCORD_TOKEN) throw new Error('Set DISCORD_TOKEN in .env before starting the bot.');

async function verifyDashboardPort() {
  if (!isStrongSecret(process.env.DASHBOARD_TOKEN)) return;
  const host = process.env.DASHBOARD_HOST ?? '127.0.0.1';
  const configuredPort = Number(process.env.DASHBOARD_PORT ?? 3000);
  const port = Number.isInteger(configuredPort)
    && configuredPort > 0
    && configuredPort <= 65_535
    ? configuredPort
    : 3000;
  await new Promise((resolvePromise, rejectPromise) => {
    const probe = createProbeServer();
    probe.unref();
    probe.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        rejectPromise(new Error(
          `Dashboard port ${host}:${port} is already in use. `
          + 'Stop the existing Pulseboard or choose another DASHBOARD_PORT.',
        ));
      } else {
        rejectPromise(error);
      }
    });
    probe.listen(port, host, () => probe.close(resolvePromise));
  });
}

try {
  await verifyDashboardPort();
} catch (error) {
  console.error(`Pulseboard startup blocked: ${error.message}`);
  process.exit(78);
}

const store = new SqliteStatsStore(
  resolve(process.env.DATABASE_FILE ?? './data/pulseboard.sqlite'),
  { jsonImportPath: resolve(process.env.STATS_FILE ?? './data/stats.json') },
);
await store.load();
await store.pruneRetention();
const contentIntelligence = createContentIntelligence({ store });

const backupDirectory = resolve(process.env.DATABASE_BACKUP_DIR ?? './data/backups');
async function backupStore() {
  const filename = `pulseboard-${new Date().toISOString().slice(0, 10)}.sqlite`;
  await store.backup(join(backupDirectory, filename));
}
await backupStore();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    ...(contentIntelligence.enabled
      ? [GatewayIntentBits.MessageContent]
      : []),
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildPresences,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.GuildScheduledEvent],
});

let dashboard;
let shuttingDown = false;

function isTemporaryDiscordConnectionError(error) {
  const temporaryCodes = new Set([
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_SOCKET',
    'ETIMEDOUT',
    'ECONNRESET',
    'EAI_AGAIN',
    'ENETUNREACH',
    'ENOTFOUND',
  ]);
  if (temporaryCodes.has(error?.code)) return true;
  return Array.isArray(error?.errors)
    && error.errors.some((nestedError) => temporaryCodes.has(nestedError?.code));
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Stats bot is online as ${readyClient.user.tag}.`);
  const allowedRoleCount = parseDiscordIds(process.env.BOT_ALLOWED_ROLE_IDS).size;
  const adminRoleCount = parseDiscordIds(process.env.BOT_ADMIN_ROLE_IDS).size;
  console.log(
    `Command policy: Discord Administrators + ${allowedRoleCount} approved user role(s); ${adminRoleCount} additional bot-admin role(s).`,
  );
  for (const guild of client.guilds.cache.values()) {
    try {
      const members = await guild.members.fetch();
      await Promise.all([...members.values()]
        .filter((member) => !member.user.bot)
        .map((member) => store.syncMember(guild.id, member.id, {
          firstSeen: member.joinedAt,
          currentRoles: [...member.roles.cache.keys()],
          source: 'startup_sync',
        })));
    } catch (error) {
      console.error(`Could not synchronize members for ${guild.id}:`, error.message);
    }
    try {
      store.archiveDailySnapshot(guild.id);
      store.archiveWeeklySnapshot(guild.id);
    } catch (error) {
      console.error(`Could not archive KPIs for ${guild.id}:`, error.message);
    }
    if (store.getSettings(guild.id).engagement.trackScheduledEvents) {
      try {
        const events = await guild.scheduledEvents.fetch({ withUserCount: true });
        await Promise.all([...events.values()].map((event) => (
          store.recordScheduledEvent(scheduledEventRecord(event))
        )));
      } catch (error) {
        console.error(`Could not synchronize scheduled events for ${guild.id}:`, error.message);
      }
    }
  }
  initializeSessions(client, store);
  dashboard = startDashboard({
    client,
    store,
    host: process.env.DASHBOARD_HOST ?? '127.0.0.1',
    port: Number(process.env.DASHBOARD_PORT ?? 3000),
    token: process.env.DASHBOARD_TOKEN,
    contentIntelligence,
  });
  setTimeout(() => updateCounters(client, store).catch(console.error), 10_000);
  setTimeout(() => applyStatroles(client, store).catch(console.error), 20_000);
  setTimeout(() => contentIntelligence.runDueJobs(client).catch(console.error), 30_000);
  setTimeout(() => runAnalyticsAlerts(client, store).catch(console.error), 40_000);
});

client.on(Events.MessageCreate, (message) => {
  if (tracksAnnouncement(message.guildId, message.channelId)) {
    store.recordAnnouncementPost({
      guildId: message.guildId,
      messageId: message.id,
      channelId: message.channelId,
      publishedAt: message.createdAt ?? new Date(),
    }).catch(console.error);
  }
  if (!message.guildId || message.author.bot || message.webhookId) return;
  const roles = message.member?.roles?.cache ? [...message.member.roles.cache.keys()] : [];
  if (store.isExcluded(message.guildId, { channelId: message.channelId, userId: message.author.id, roleIds: roles })) return;
  const createdAt = message.createdAt ?? new Date();
  Promise.all([
    store.recordMessage(message.guildId, message.author.id, message.channelId, createdAt),
    contentIntelligence.analyzeMessage({
      guildId: message.guildId,
      messageId: message.id,
      userId: message.author.id,
      channelId: message.channelId,
      content: message.content,
      replyToMessageId: message.reference?.messageId ?? null,
      createdAt,
    }),
  ]).catch(console.error);
});

function tracksAnnouncement(guildId, channelId) {
  if (!guildId || !channelId) return false;
  const { announcementChannelIds } = store.getSettings(guildId).engagement;
  if (announcementChannelIds.length) return announcementChannelIds.includes(channelId);
  return isAnnouncementChannelCandidate(client.channels.cache.get(channelId));
}

async function recordAnnouncementReaction(reaction, user, action) {
  const guildId = reaction.message.guildId;
  const channelId = reaction.message.channelId;
  if (user.bot || !tracksAnnouncement(guildId, channelId)) return;
  await store.recordAnnouncementReaction({
    guildId,
    messageId: reaction.message.id,
    channelId,
    userId: user.id,
    emojiKey: reactionEmojiKey(reaction.emoji),
    emojiName: reaction.emoji.name,
    reactionType: reaction.burst ? 1 : 0,
    action,
    publishedAt: reaction.message.createdAt ?? new Date(),
  });
}

client.on(Events.MessageReactionAdd, (reaction, user) => {
  Promise.all([
    recordAnnouncementReaction(reaction, user, 'add'),
    (
      !user.bot
      && reaction.message.guildId
      && !reaction.message.author?.bot
      && contentIntelligence.canAnalyzeChannel(reaction.message.channelId)
    )
      ? contentIntelligence.recordReaction({
        guildId: reaction.message.guildId,
        messageId: reaction.message.id,
        channelId: reaction.message.channelId,
        messageCreatedAt: reaction.message.createdAt ?? new Date(),
      })
      : Promise.resolve(),
  ]).catch(console.error);
});

client.on(Events.MessageReactionRemove, (reaction, user) => {
  recordAnnouncementReaction(reaction, user, 'remove').catch(console.error);
});

client.on(Events.MessageReactionRemoveAll, (message) => {
  if (!tracksAnnouncement(message.guildId, message.channelId)) return;
  store.removeAnnouncementReactions({
    guildId: message.guildId,
    messageId: message.id,
    channelId: message.channelId,
  }).catch(console.error);
});

client.on(Events.MessageReactionRemoveEmoji, (reaction) => {
  const { message } = reaction;
  if (!tracksAnnouncement(message.guildId, message.channelId)) return;
  store.removeAnnouncementReactions({
    guildId: message.guildId,
    messageId: message.id,
    channelId: message.channelId,
    emojiKey: reactionEmojiKey(reaction.emoji),
  }).catch(console.error);
});

client.on(Events.MessageDelete, (message) => {
  if (!message.guildId) return;
  store.markAnnouncementPostDeleted(message.guildId, message.id).catch(console.error);
});

function scheduledEventsEnabled(guildId) {
  return Boolean(guildId && store.getSettings(guildId).engagement.trackScheduledEvents);
}

client.on(Events.GuildScheduledEventCreate, (event) => {
  if (!scheduledEventsEnabled(event.guildId)) return;
  store.recordScheduledEvent(scheduledEventRecord(event)).catch(console.error);
});

client.on(Events.GuildScheduledEventUpdate, (_oldEvent, event) => {
  if (!scheduledEventsEnabled(event.guildId)) return;
  store.recordScheduledEvent(scheduledEventRecord(event)).catch(console.error);
});

client.on(Events.GuildScheduledEventDelete, (event) => {
  if (!scheduledEventsEnabled(event.guildId)) return;
  store.recordScheduledEvent({
    ...scheduledEventRecord(event),
    deleted: true,
  }).catch(console.error);
});

client.on(Events.GuildScheduledEventUserAdd, (event, user) => {
  if (user.bot || !scheduledEventsEnabled(event.guildId)) return;
  Promise.all([
    store.recordScheduledEvent(scheduledEventRecord(event)),
    store.recordScheduledEventInterest({
      guildId: event.guildId,
      eventId: event.id,
      userId: user.id,
      action: 'add',
    }),
  ]).catch(console.error);
});

client.on(Events.GuildScheduledEventUserRemove, (event, user) => {
  if (user.bot || !scheduledEventsEnabled(event.guildId)) return;
  Promise.all([
    store.recordScheduledEvent(scheduledEventRecord(event)),
    store.recordScheduledEventInterest({
      guildId: event.guildId,
      eventId: event.id,
      userId: user.id,
      action: 'remove',
    }),
  ]).catch(console.error);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  handleVoiceUpdate(oldState, newState, store).catch(console.error);
});

client.on(Events.PresenceUpdate, (oldPresence, newPresence) => {
  handlePresenceUpdate(oldPresence, newPresence, store).catch(console.error);
});

client.on(Events.GuildMemberAdd, (member) => {
  if (!member.user.bot) {
    store.syncMember(member.guild.id, member.id, {
      firstSeen: member.joinedAt,
      currentRoles: [...member.roles.cache.keys()],
      source: 'member_join',
    }).catch(console.error);
    store.recordJoin(member.guild.id).catch(console.error);
  }
  store.recordMemberCount(member.guild.id, member.guild.memberCount).catch(console.error);
});

client.on(Events.GuildMemberRemove, (member) => {
  if (!member.user.bot) {
    store.markMemberLeft(member.guild.id, member.id).catch(console.error);
    store.recordLeave(member.guild.id).catch(console.error);
  }
  store.recordMemberCount(member.guild.id, member.guild.memberCount).catch(console.error);
});

client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  if (newMember.user.bot) return;
  store.syncMember(newMember.guild.id, newMember.id, {
    firstSeen: newMember.joinedAt,
    currentRoles: [...newMember.roles.cache.keys()],
    source: 'member_update',
  }).catch(console.error);
});

client.on(Events.InteractionCreate, (interaction) => {
  handleInteraction(interaction, store).catch(console.error);
});

client.on(Events.Error, (error) => {
  console.error('Discord client error:', error);
});

const flushTimer = setInterval(() => flushSessions(store).catch(console.error), 5 * 60_000);
const counterTimer = setInterval(() => updateCounters(client, store).catch(console.error), 5 * 60_000);
const statroleTimer = setInterval(() => applyStatroles(client, store).catch(console.error), 10 * 60_000);
const contentReportTimer = setInterval(
  () => contentIntelligence.runDueJobs(client).catch(console.error),
  15 * 60_000,
);
const analyticsAlertTimer = setInterval(
  () => runAnalyticsAlerts(client, store).catch(console.error),
  15 * 60_000,
);
const backupTimer = setInterval(async () => {
  try {
    await store.pruneRetention();
    for (const guild of client.guilds.cache.values()) {
      store.archiveDailySnapshot(guild.id);
      store.archiveWeeklySnapshot(guild.id);
    }
    await backupStore();
  } catch (error) {
    console.error(error);
  }
}, 24 * 60 * 60_000);

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; saving active sessions.`);
  clearInterval(flushTimer);
  clearInterval(counterTimer);
  clearInterval(statroleTimer);
  clearInterval(contentReportTimer);
  clearInterval(analyticsAlertTimer);
  clearInterval(backupTimer);
  try {
    await flushSessions(store);
    await store.save();
  } finally {
    dashboard?.close();
    try {
      await client.destroy();
    } finally {
      store.close();
    }
  }
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

try {
  await client.login(DISCORD_TOKEN);
} catch (error) {
  const temporary = isTemporaryDiscordConnectionError(error);
  if (temporary) {
    console.error('Discord could not be reached in time. Pulseboard will retry automatically.');
  } else {
    console.error(`Pulseboard could not connect to Discord: ${error?.message ?? error}`);
  }
  await shutdown('startup failure');
  process.exitCode = temporary ? 75 : 1;
}
