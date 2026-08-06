import { evaluateAlertRules } from './dashboard-analytics.js';

const HOUR_MS = 3_600_000;

async function runGuildAlerts(guild, store, now) {
  const settings = store.getSettings(guild.id);
  const analytics = settings.analytics;
  if (!analytics.alertChannelId || !analytics.alertRules.some((rule) => rule.enabled)) {
    return null;
  }
  const channel = guild.channels.cache.get(analytics.alertChannelId);
  if (!channel?.isTextBased?.() || typeof channel.send !== 'function') {
    return { guildId: guild.id, status: 'invalid_channel' };
  }
  const summary = store.summary(guild.id, 7, now);
  const report = store.kpiReport(guild.id, 7, now);
  const evaluations = evaluateAlertRules(analytics.alertRules, {
    summary,
    report,
    memberCount: guild.memberCount,
  });
  const due = evaluations.filter((evaluation) => {
    if (!evaluation.triggered) return false;
    const last = new Date(analytics.alertLastTriggered[evaluation.id] ?? 0).getTime();
    return !Number.isFinite(last)
      || now.getTime() - last >= analytics.alertCooldownHours * HOUR_MS;
  });
  if (!due.length) return { guildId: guild.id, status: 'no_due_alerts' };

  const lines = due.map((evaluation) => `• **${evaluation.name}** — ${evaluation.message}`);
  await channel.send({
    content: [
      `⚠️ **Pulseboard analytics alert — ${guild.name}**`,
      ...lines,
      'Open the private dashboard for the full drill-down.',
    ].join('\n').slice(0, 1_900),
    allowedMentions: { parse: [] },
  });
  const alertLastTriggered = { ...analytics.alertLastTriggered };
  for (const evaluation of due) alertLastTriggered[evaluation.id] = now.toISOString();
  await store.updateSettings(guild.id, {
    analytics: { ...analytics, alertLastTriggered },
  });
  await store.recordAuditEvent?.({
    guildId: guild.id,
    actorId: 'pulseboard-system',
    action: 'analytics.alert_published',
    targetType: 'channel',
    targetId: analytics.alertChannelId,
    details: { ruleIds: due.map((evaluation) => evaluation.id) },
  });
  return {
    guildId: guild.id,
    status: 'published',
    ruleIds: due.map((evaluation) => evaluation.id),
  };
}

export async function runAnalyticsAlerts(client, store, now = new Date()) {
  const results = [];
  for (const guild of client.guilds.cache.values()) {
    try {
      const result = await runGuildAlerts(guild, store, now);
      if (result) results.push(result);
    } catch (error) {
      console.error(`Could not evaluate analytics alerts for ${guild.id}:`, error.message);
      results.push({ guildId: guild.id, status: 'error' });
    }
  }
  return results;
}
