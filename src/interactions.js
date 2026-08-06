import {
  AttachmentBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { createChartSvg, createDailyCsv, formatDuration } from './presentation.js';
import {
  FixedWindowRateLimiter,
  interactionAccess,
  isStrongSecret,
  parseDiscordIds,
} from './security.js';

const PURPLE = 0x8b5cf6;
const GREEN = 0x2dd4bf;
const GOLD = 0xfbbf24;
const ADMIN_COMMANDS = new Set(['filter', 'statrole', 'counter', 'statsettings', 'diagnose', 'exportstats', 'dashboard', 'memberdata', 'kpis', 'weeklyreport']);
const PRIVACY_COMMANDS = new Set(['forgetme', 'statsinfo']);
const commandLimiter = new FixedWindowRateLimiter({ limit: 8, windowMs: 10_000 });
const expensiveCommandLimiter = new FixedWindowRateLimiter({ limit: 2, windowMs: 30_000 });

function replyOptions(content, ephemeral = false) {
  return typeof content === 'string' ? { content, ephemeral } : { ...content, ephemeral };
}

function topEntries(map, limit = 10) {
  return Object.entries(map ?? {}).sort(([, a], [, b]) => b - a).slice(0, limit);
}

function defaultDays(interaction, store) {
  return interaction.options.getInteger('days') ?? store.getSettings(interaction.guildId).lookback;
}

const kpiPercent = (value) => (
  value === null || value === undefined ? 'Not enough data' : `${value.toFixed(0)}%`
);

async function handleStats(interaction, store, days) {
  const user = interaction.options.getUser('member') ?? interaction.user;
  const summary = store.summary(interaction.guildId, days);
  const messages = summary.users[user.id] ?? 0;
  const voice = summary.voiceUsers[user.id] ?? 0;
  const activities = topEntries(summary.activityUsers[user.id], 3)
    .map(([name, seconds]) => `${name} (${formatDuration(seconds)})`)
    .join('\n') || 'No tracked activity';
  const messageRank = Object.entries(summary.users).sort(([, a], [, b]) => b - a).findIndex(([id]) => id === user.id) + 1;
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${user.displayName}'s activity`)
    .setThumbnail(user.displayAvatarURL())
    .setDescription(`Last ${days} day${days === 1 ? '' : 's'}`)
    .addFields(
      { name: 'Messages', value: messages.toLocaleString(), inline: true },
      { name: 'Voice time', value: formatDuration(voice), inline: true },
      { name: 'Message rank', value: messageRank ? `#${messageRank}` : 'No activity', inline: true },
      { name: 'Top activities', value: activities },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleChannelStats(interaction, store, days) {
  const channel = interaction.options.getChannel('channel') ?? interaction.channel;
  const summary = store.summary(interaction.guildId, days);
  const embed = new EmbedBuilder()
    .setColor(GREEN)
    .setTitle(`#${channel.name} activity`)
    .setDescription(`Last ${days} day${days === 1 ? '' : 's'}`)
    .addFields(
      { name: 'Messages', value: (summary.channels[channel.id] ?? 0).toLocaleString(), inline: true },
      { name: 'Voice time', value: formatDuration(summary.voiceChannels[channel.id] ?? 0), inline: true },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleLeaderboard(interaction, store, days) {
  const metric = interaction.options.getString('metric') ?? 'messages';
  const summary = store.summary(interaction.guildId, days);
  const values = metric === 'voice' ? summary.voiceUsers : summary.users;
  const lines = topEntries(values).map(([userId, value], index) =>
    `${index + 1}. <@${userId}> — **${metric === 'voice' ? formatDuration(value) : value.toLocaleString()}**`,
  );
  const embed = new EmbedBuilder()
    .setColor(GOLD)
    .setTitle(`${metric === 'voice' ? 'Voice' : 'Message'} leaderboard · ${days} days`)
    .setDescription(lines.join('\n') || 'No activity has been recorded for this period.');
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleServerStats(interaction, store, days) {
  const summary = store.summary(interaction.guildId, days);
  const topMessageChannel = topEntries(summary.channels, 1)[0];
  const topVoiceChannel = topEntries(summary.voiceChannels, 1)[0];
  const active = new Set([...Object.keys(summary.users), ...Object.keys(summary.voiceUsers)]).size;
  const embed = new EmbedBuilder()
    .setColor(GREEN)
    .setTitle(`${interaction.guild.name} · ${days}-day overview`)
    .addFields(
      { name: 'Messages', value: summary.messages.toLocaleString(), inline: true },
      { name: 'Voice time', value: formatDuration(summary.voiceSeconds), inline: true },
      { name: 'Active members', value: active.toLocaleString(), inline: true },
      { name: 'Joined', value: `+${summary.joins.toLocaleString()}`, inline: true },
      { name: 'Left', value: `-${summary.leaves.toLocaleString()}`, inline: true },
      { name: 'Net growth', value: (summary.joins - summary.leaves).toLocaleString(), inline: true },
      { name: 'Top message channel', value: topMessageChannel ? `<#${topMessageChannel[0]}>` : 'No activity', inline: true },
      { name: 'Top voice channel', value: topVoiceChannel ? `<#${topVoiceChannel[0]}>` : 'No activity', inline: true },
      { name: 'Current members', value: interaction.guild.memberCount.toLocaleString(), inline: true },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleKpis(interaction, store, days) {
  const report = store.kpiReport(interaction.guildId, days);
  const d7 = report.retention.find((item) => item.day === 7);
  const alertText = report.alerts.map((alert) => `⚠️ ${alert.message}`).join('\n')
    || 'No configured decline alerts.';
  const embed = new EmbedBuilder()
    .setColor(report.alerts.length ? GOLD : GREEN)
    .setTitle(`${interaction.guild.name} · community KPIs`)
    .setDescription(`${report.period.start} to ${report.period.end}\n${alertText}`)
    .addFields(
      {
        name: 'Meaningfully engaged',
        value: report.engagement.meaningfulMembers.toLocaleString(),
        inline: true,
      },
      {
        name: 'Activation',
        value: `${kpiPercent(report.activation.rate)} (${report.activation.activated}/${report.activation.eligible})`,
        inline: true,
      },
      {
        name: 'D7 retention',
        value: `${kpiPercent(d7?.rate)} (${d7?.retained ?? 0}/${d7?.eligible ?? 0})`,
        inline: true,
      },
      {
        name: 'DAU / WAU / MAU',
        value: `${report.audience.dau} / ${report.audience.wau} / ${report.audience.mau}`,
        inline: true,
      },
      {
        name: 'WAU / MAU',
        value: kpiPercent(report.audience.wauMauStickiness),
        inline: true,
      },
      {
        name: 'Reactivated',
        value: report.engagement.reactivatedMembers.toLocaleString(),
        inline: true,
      },
      {
        name: 'Lifecycle',
        value: `Active ${report.segments.active} · At risk ${report.segments.atRisk} · Dormant ${report.segments.dormant} · Churned ${report.segments.churned} · Never activated ${report.segments.neverActivated}`,
      },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleWeeklyReport(interaction, store) {
  const snapshot = await store.archiveWeeklySnapshot(interaction.guildId);
  const report = snapshot.report;
  const messageComparison = report.comparisons.find((item) => item.label === 'Messages');
  const engagedComparison = report.comparisons.find(
    (item) => item.label === 'Meaningfully engaged members',
  );
  const embed = new EmbedBuilder()
    .setColor(report.alerts.length ? GOLD : PURPLE)
    .setTitle(`${interaction.guild.name} · weekly KPI report`)
    .setDescription(`${snapshot.weekStart} to ${snapshot.weekEnd}\nImmutable snapshot archived ${new Date(snapshot.createdAt).toLocaleDateString('en-GB')}.`)
    .addFields(
      {
        name: 'Meaningfully engaged',
        value: `${report.engagement.meaningfulMembers}${engagedComparison?.changePercent === null ? '' : ` (${engagedComparison.changePercent >= 0 ? '+' : ''}${engagedComparison.changePercent.toFixed(0)}%)`}`,
        inline: true,
      },
      {
        name: 'Active members',
        value: report.engagement.activeMembers.toLocaleString(),
        inline: true,
      },
      {
        name: 'Messages',
        value: `${report.engagement.messages.toLocaleString()}${messageComparison?.changePercent === null ? '' : ` (${messageComparison.changePercent >= 0 ? '+' : ''}${messageComparison.changePercent.toFixed(0)}%)`}`,
        inline: true,
      },
      {
        name: 'Voice time',
        value: formatDuration(report.engagement.voiceSeconds),
        inline: true,
      },
      {
        name: 'WAU / MAU',
        value: kpiPercent(report.audience.wauMauStickiness),
        inline: true,
      },
      {
        name: 'Alerts',
        value: report.alerts.map((alert) => alert.message).join('\n') || 'None',
      },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleActivities(interaction, store, days) {
  const activities = topEntries(store.summary(interaction.guildId, days).activities);
  const lines = activities.map(([name, seconds], index) => `${index + 1}. **${name}** — ${formatDuration(seconds)}`);
  await interaction.reply({
    embeds: [new EmbedBuilder().setColor(PURPLE).setTitle(`Top activities · ${days} days`).setDescription(lines.join('\n') || 'No activities have been recorded.')],
    ephemeral: true,
  });
}

async function handleChart(interaction, store, days) {
  const metric = interaction.options.getString('metric', true);
  const series = store.dailySeries(interaction.guildId, days);
  const labels = { messages: 'Messages', voice: 'Voice time', joins: 'Member joins', leaves: 'Member leaves' };
  const svg = createChartSvg(series, metric, `${interaction.guild.name} · ${labels[metric]}`);
  await interaction.reply({
    content: `${labels[metric]} over the last ${days} day${days === 1 ? '' : 's'}`,
    files: [new AttachmentBuilder(Buffer.from(svg), { name: `${metric}-${days}-days.svg` })],
    ephemeral: true,
  });
}

async function handleExport(interaction, store, days) {
  const exported = store.exportGuild(interaction.guildId, days);
  const csv = createDailyCsv(exported.daily);
  await interaction.reply({
    content: `Private ${days}-day statistics export for **${interaction.guild.name}**.`,
    files: [
      new AttachmentBuilder(Buffer.from(csv), { name: `stats-${days}-days.csv` }),
      new AttachmentBuilder(Buffer.from(JSON.stringify(exported, null, 2)), { name: `stats-${days}-days.json` }),
    ],
    ephemeral: true,
  });
}

async function handleFilter(interaction, store) {
  const action = interaction.options.getString('action', true);
  const settings = store.getSettings(interaction.guildId);
  if (action === 'list') {
    const text = [
      `Channels: ${settings.excludedChannels.map((id) => `<#${id}>`).join(', ') || 'none'}`,
      `Members: ${settings.excludedMembers.map((id) => `<@${id}>`).join(', ') || 'none'}`,
      `Roles: ${settings.excludedRoles.map((id) => `<@&${id}>`).join(', ') || 'none'}`,
    ].join('\n');
    return interaction.reply(replyOptions(text, true));
  }
  const targets = [
    ['excludedChannels', interaction.options.getChannel('channel')],
    ['excludedMembers', interaction.options.getUser('member')],
    ['excludedRoles', interaction.options.getRole('role')],
  ].filter(([, target]) => target);
  if (targets.length !== 1) return interaction.reply(replyOptions('Choose exactly one channel, member, or role.', true));
  const [key, target] = targets[0];
  const values = new Set(settings[key]);
  if (action === 'add') values.add(target.id);
  else values.delete(target.id);
  await store.updateSettings(interaction.guildId, { [key]: [...values] });
  return interaction.reply(replyOptions(`${action === 'add' ? 'Excluded' : 'Included again'}: ${target}. This affects newly recorded data.`, true));
}

async function handleStatrole(interaction, store) {
  const action = interaction.options.getString('action', true);
  const settings = store.getSettings(interaction.guildId);
  if (action === 'list') {
    const lines = settings.statroles.map((rule) => `<@&${rule.roleId}> — ${rule.threshold} ${rule.metric === 'voice' ? 'voice minutes' : 'messages'} in ${rule.days} days`);
    return interaction.reply(replyOptions(lines.join('\n') || 'No activity roles configured.', true));
  }
  const role = interaction.options.getRole('role');
  if (!role) return interaction.reply(replyOptions('Choose a role.', true));
  if (action === 'remove') {
    await store.updateSettings(interaction.guildId, { statroles: settings.statroles.filter((rule) => rule.roleId !== role.id) });
    return interaction.reply(replyOptions(`Stopped managing ${role}. Existing assignments were left unchanged.`, true));
  }
  const metric = interaction.options.getString('metric');
  const threshold = interaction.options.getInteger('threshold');
  const days = interaction.options.getInteger('days') ?? settings.lookback;
  if (!metric || !threshold) return interaction.reply(replyOptions('Choose a metric and threshold.', true));
  if (!role.editable) return interaction.reply(replyOptions('I cannot manage that role. Move my bot role above it and ensure I have Manage Roles.', true));
  const rules = settings.statroles.filter((rule) => rule.roleId !== role.id);
  rules.push({ roleId: role.id, metric, threshold, days });
  await store.updateSettings(interaction.guildId, { statroles: rules });
  return interaction.reply(replyOptions(`Configured ${role}: ${threshold} ${metric === 'voice' ? 'voice minutes' : 'messages'} over ${days} days.`, true));
}

async function handleCounter(interaction, store) {
  const action = interaction.options.getString('action', true);
  const settings = store.getSettings(interaction.guildId);
  if (action === 'list') {
    const lines = settings.counters.map((counter) => `<#${counter.channelId}> — \`${counter.template}\``);
    return interaction.reply(replyOptions(lines.join('\n') || 'No live counters configured.', true));
  }
  const channel = interaction.options.getChannel('channel');
  if (!channel) return interaction.reply(replyOptions('Choose a channel.', true));
  if (action === 'remove') {
    await store.updateSettings(interaction.guildId, { counters: settings.counters.filter((counter) => counter.channelId !== channel.id) });
    return interaction.reply(replyOptions(`Stopped updating ${channel}.`, true));
  }
  const template = interaction.options.getString('template');
  if (!template) return interaction.reply(replyOptions('Enter a template. Available values: `{members}`, `{messages}`, `{voice}`, `{online}`.', true));
  if (!channel.manageable) return interaction.reply(replyOptions('I cannot rename that channel. Ensure I have Manage Channels.', true));
  const counters = settings.counters.filter((counter) => counter.channelId !== channel.id);
  counters.push({ channelId: channel.id, template });
  await store.updateSettings(interaction.guildId, { counters });
  return interaction.reply(replyOptions(`Configured ${channel} with template \`${template}\`.`, true));
}

async function handleSettings(interaction, store) {
  const lookback = interaction.options.getInteger('lookback');
  if (lookback) await store.updateSettings(interaction.guildId, { lookback });
  const settings = store.getSettings(interaction.guildId);
  return interaction.reply(replyOptions([
    `Default lookback: **${settings.lookback} days**`,
    `Filters: **${settings.excludedChannels.length} channels**, **${settings.excludedMembers.length} members**, **${settings.excludedRoles.length} roles**`,
    `Activity roles: **${settings.statroles.length}** · Live counters: **${settings.counters.length}**`,
  ].join('\n'), true));
}

async function handleDiagnose(interaction, store) {
  const me = interaction.guild.members.me;
  const checks = [
    ['View channels', me.permissions.has(PermissionFlagsBits.ViewChannel)],
    ['Send messages', me.permissions.has(PermissionFlagsBits.SendMessages)],
    ['Embed links', me.permissions.has(PermissionFlagsBits.EmbedLinks)],
    ['Attach files', me.permissions.has(PermissionFlagsBits.AttachFiles)],
    ['Manage roles (activity roles)', me.permissions.has(PermissionFlagsBits.ManageRoles)],
    ['Manage channels (live counters)', me.permissions.has(PermissionFlagsBits.ManageChannels)],
  ];
  const summary = store.summary(interaction.guildId, 1);
  const lines = checks.map(([name, passed]) => `${passed ? '✅' : '⚠️'} ${name}`);
  const allowedRoles = parseDiscordIds(process.env.BOT_ALLOWED_ROLE_IDS).size;
  const adminRoles = parseDiscordIds(process.env.BOT_ADMIN_ROLE_IDS).size;
  lines.push(
    '',
    `Today: ${summary.messages} messages · ${formatDuration(summary.voiceSeconds)} voice`,
    `Command access: administrators + **${allowedRoles} approved role${allowedRoles === 1 ? '' : 's'}**`,
    `Admin access: administrators + **${adminRoles} approved admin role${adminRoles === 1 ? '' : 's'}**`,
    `Dashboard: ${isStrongSecret(process.env.DASHBOARD_TOKEN) ? '✅ strong token configured' : '⚠️ disabled until a strong 32+ character token is configured'}`,
    `SQL Lab: ${process.env.DASHBOARD_SQL_ENABLED === 'true' ? '⚠️ enabled' : '✅ disabled'}`,
  );
  return interaction.reply(replyOptions(lines.join('\n'), true));
}

export async function handleInteraction(interaction, store) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  try {
    const access = interactionAccess(interaction, interaction.commandName, {
      adminCommands: ADMIN_COMMANDS,
      privacyCommands: PRIVACY_COMMANDS,
    });
    if (!access.allowed) {
      await store.recordAuditEvent?.({
        guildId: interaction.guildId,
        actorId: interaction.user.id,
        action: 'command.access_denied',
        targetType: 'command',
        targetId: interaction.commandName,
        details: { channelId: interaction.channelId, reason: access.reason },
      });
      return interaction.reply(replyOptions(access.reason, true));
    }

    const rateKey = `${interaction.guildId}:${interaction.user.id}`;
    const commandRate = commandLimiter.hit(rateKey);
    const expensiveRate = ['chart', 'exportstats'].includes(interaction.commandName)
      ? expensiveCommandLimiter.hit(`${rateKey}:${interaction.commandName}`)
      : { allowed: true };
    if (!commandRate.allowed || !expensiveRate.allowed) {
      const retryAfterMs = Math.max(commandRate.retryAfterMs ?? 0, expensiveRate.retryAfterMs ?? 0);
      return interaction.reply(replyOptions(
        `Please wait ${Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds before using Pulseboard again.`,
        true,
      ));
    }

    if (ADMIN_COMMANDS.has(interaction.commandName)) {
      await store.recordAuditEvent?.({
        guildId: interaction.guildId,
        actorId: interaction.user.id,
        action: `command.${interaction.commandName}`,
        targetType: 'command',
        targetId: interaction.commandName,
        details: { channelId: interaction.channelId, accessLevel: access.level },
      });
    }
    const days = defaultDays(interaction, store);
    if (interaction.commandName === 'stats') return handleStats(interaction, store, days);
    if (interaction.commandName === 'channelstats') return handleChannelStats(interaction, store, days);
    if (interaction.commandName === 'leaderboard') return handleLeaderboard(interaction, store, days);
    if (interaction.commandName === 'serverstats') return handleServerStats(interaction, store, days);
    if (interaction.commandName === 'kpis') return handleKpis(interaction, store, days);
    if (interaction.commandName === 'weeklyreport') return handleWeeklyReport(interaction, store);
    if (interaction.commandName === 'activities') return handleActivities(interaction, store, days);
    if (interaction.commandName === 'chart') return handleChart(interaction, store, days);
    if (interaction.commandName === 'exportstats') return handleExport(interaction, store, days);
    if (interaction.commandName === 'filter') return handleFilter(interaction, store);
    if (interaction.commandName === 'statrole') return handleStatrole(interaction, store);
    if (interaction.commandName === 'counter') return handleCounter(interaction, store);
    if (interaction.commandName === 'statsettings') return handleSettings(interaction, store);
    if (interaction.commandName === 'diagnose') return handleDiagnose(interaction, store);
    if (interaction.commandName === 'memberdata') {
      const user = interaction.options.getUser('member', true);
      const profile = store.getMemberProfile(interaction.guildId, user.id);
      if (!profile) return interaction.reply(replyOptions('No persistent record exists for that member yet.', true));
      const roles = profile.currentRoles.map((id) => `<@&${id}>`).join(', ') || 'none';
      return interaction.reply(replyOptions([
        `**${user.displayName}**`,
        `First seen: ${profile.firstSeen ? `<t:${Math.floor(new Date(profile.firstSeen).getTime() / 1000)}:F>` : 'unknown (predates tracking)'}`,
        `Last message: ${profile.lastMessageAt ? `<t:${Math.floor(new Date(profile.lastMessageAt).getTime() / 1000)}:R>` : 'none recorded'}`,
        `Lifetime messages: **${profile.messageCount.toLocaleString()}**`,
        `Channels posted in: **${profile.channelsPostedIn.length}**`,
        `Current roles: ${roles}`,
        `Role-history entries: **${profile.roleHistory.length}**`,
      ].join('\n'), true));
    }
    if (interaction.commandName === 'dashboard') {
      if (!isStrongSecret(process.env.DASHBOARD_TOKEN)) {
        return interaction.reply(replyOptions('The dashboard is disabled. Configure a strong `DASHBOARD_TOKEN` of at least 32 characters and restart the bot.', true));
      }
      const base = process.env.DASHBOARD_URL ?? `http://localhost:${process.env.DASHBOARD_PORT ?? 3000}`;
      return interaction.reply(replyOptions(`[Open the private dashboard](${base.replace(/\/$/, '')}/login)\nSign in using the dashboard token stored privately on the bot host. The token is never included in this Discord message.`, true));
    }
    if (interaction.commandName === 'forgetme') {
      const removed = await store.forgetUser(interaction.guildId, interaction.user.id);
      return interaction.reply(replyOptions(`Removed your identity from ${removed.toLocaleString()} member-linked activity units. Anonymous server totals remain.`, true));
    }
    if (interaction.commandName === 'statsinfo') {
      return interaction.reply(replyOptions('Tracks aggregate message counts, voice time, joins/leaves, presence, and named games/apps—never message contents. Use `/forgetme` to unlink your member data. Statistics are restricted to administrators and approved Pulseboard roles.', true));
    }
  } catch (error) {
    console.error('Interaction error:', error);
    const response = replyOptions('Something went wrong while processing that statistics command.', true);
    if (interaction.replied || interaction.deferred) await interaction.followUp(response);
    else await interaction.reply(response);
  }
}
