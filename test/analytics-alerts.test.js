import assert from 'node:assert/strict';
import test from 'node:test';
import { runAnalyticsAlerts } from '../src/analytics-alerts.js';

test('publishes due analytics alerts once within the configured cooldown', async () => {
  const sent = [];
  const audits = [];
  const guildId = '123456789012345678';
  const channelId = '223456789012345678';
  let settings = {
    analytics: {
      alertChannelId: channelId,
      alertCooldownHours: 24,
      alertLastTriggered: {},
      alertRules: [{
        id: 'message-drop',
        name: 'Message activity dropped',
        metric: 'messages',
        operator: 'change_below',
        threshold: -20,
        enabled: true,
      }],
    },
  };
  const channel = {
    isTextBased: () => true,
    async send(payload) {
      sent.push(payload);
    },
  };
  const guild = {
    id: guildId,
    name: 'Public Community',
    memberCount: 50,
    channels: { cache: new Map([[channelId, channel]]) },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const store = {
    getSettings: () => settings,
    summary: () => ({
      messages: 70,
      voiceSeconds: 0,
      joins: 0,
      leaves: 0,
    }),
    kpiReport: () => ({
      engagement: { activeMembers: 10, meaningfulMembers: 4 },
      activation: { rate: 50 },
      retention: [],
      segments: { atRisk: 2 },
      audience: { wau: 10, mau: 20, wauMauStickiness: 50 },
      comparisons: [{ label: 'Messages', changePercent: -30 }],
    }),
    async updateSettings(_guildId, patch) {
      settings = { ...settings, ...patch };
    },
    async recordAuditEvent(event) {
      audits.push(event);
    },
  };
  const now = new Date('2026-07-27T12:00:00.000Z');

  const first = await runAnalyticsAlerts(client, store, now);
  const second = await runAnalyticsAlerts(
    client,
    store,
    new Date('2026-07-27T13:00:00.000Z'),
  );

  assert.equal(first[0].status, 'published');
  assert.equal(second[0].status, 'no_due_alerts');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Message activity dropped/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  assert.equal(audits[0].action, 'analytics.alert_published');
});
