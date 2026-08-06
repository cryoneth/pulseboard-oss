import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  analyzeContent,
  encryptContent,
  extractLinkDomains,
} from '../src/content-analysis.js';
import { SqliteStatsStore } from '../src/sqlite-store.js';

test('imports legacy aggregates exactly once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const legacyPath = join(directory, 'stats.json');
  const databasePath = join(directory, 'stats.sqlite');
  await writeFile(legacyPath, JSON.stringify({
    version: 2,
    guilds: {
      guild: {
        settings: { lookback: 30 },
        days: {
          '2026-07-23': {
            messages: 2,
            joins: 1,
            leaves: 0,
            users: { alice: 2 },
            channels: { general: 2 },
            voiceSeconds: 60,
            voiceUsers: { alice: 60 },
            voiceChannels: { lounge: 60 },
            statuses: { online: 30 },
            activities: { Game: 20 },
            activityUsers: { alice: { Game: 20 } },
            memberCount: 10,
          },
        },
      },
    },
  }));

  const first = new SqliteStatsStore(databasePath, { jsonImportPath: legacyPath });
  await first.load();
  assert.equal(first.summary('guild', 1, new Date('2026-07-23T12:00:00Z')).messages, 2);
  assert.equal(first.getMemberProfile('guild', 'alice').messageCount, 2);
  assert.equal(first.getSettings('guild').lookback, 30);
  first.close();

  const second = new SqliteStatsStore(databasePath, { jsonImportPath: legacyPath });
  await second.load();
  assert.equal(second.summary('guild', 1, new Date('2026-07-23T12:00:00Z')).messages, 2);
  assert.equal(second.getMemberProfile('guild', 'alice').messageCount, 2);
  second.close();
});

test('persists member activity, channel breadth, and role history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const joined = new Date('2026-07-01T10:00:00Z');

  await store.syncMember('guild', 'alice', {
    firstSeen: joined,
    currentRoles: ['guild', 'flux'],
    observedAt: new Date('2026-07-23T10:00:00Z'),
    source: 'test',
  });
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-07-23T10:05:00Z'));
  await store.recordMessage('guild', 'alice', 'projects', new Date('2026-07-23T10:06:00Z'));
  await store.syncMember('guild', 'alice', {
    firstSeen: joined,
    currentRoles: ['guild', 'insider'],
    observedAt: new Date('2026-07-23T11:00:00Z'),
    source: 'test',
  });

  const profile = store.getMemberProfile('guild', 'alice');
  assert.equal(profile.firstSeen, joined.toISOString());
  assert.equal(profile.lastMessageAt, '2026-07-23T10:06:00.000Z');
  assert.equal(profile.messageCount, 2);
  assert.deepEqual(profile.channelsPostedIn, ['general', 'projects']);
  assert.deepEqual(profile.currentRoles, ['insider']);
  assert.equal(profile.roleHistory.length, 2);
  assert.equal(profile.roleHistory.find((entry) => entry.roleId === 'flux').removedAt, '2026-07-23T11:00:00.000Z');
  assert.equal(profile.roleHistory.find((entry) => entry.roleId === 'insider').removedAt, null);
  assert.equal(store.countMemberProfiles('guild'), 1);
  const listed = store.listMemberProfiles('guild', 10);
  assert.deepEqual(listed[0].channelsPostedIn, ['general', 'projects']);
  assert.equal(listed[0].roleHistory.length, 2);
  assert.deepEqual(
    store.listMemberProfiles('guild', 10, { includeRoleHistory: false })[0].roleHistory,
    [],
  );
  store.close();
});

test('tracks announcement reactions and scheduled-event interest by post and day', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const guildId = '123456789012345678';
  const channelId = '223456789012345678';
  const messageId = '323456789012345678';
  const eventId = '423456789012345678';
  const publishedAt = new Date('2026-07-27T09:00:00Z');
  await store.updateSettings(guildId, {
    engagement: {
      announcementChannelIds: [channelId, channelId, 'invalid'],
      trackScheduledEvents: false,
    },
  });
  assert.deepEqual(store.getSettings(guildId).engagement, {
    announcementChannelIds: [channelId],
    trackScheduledEvents: false,
  });

  await store.recordAnnouncementPost({ guildId, channelId, messageId, publishedAt });
  assert.equal(await store.recordAnnouncementReaction({
    guildId,
    channelId,
    messageId,
    userId: 'alice',
    emojiKey: 'unicode:🔥',
    emojiName: '🔥',
    occurredAt: new Date('2026-07-27T10:00:00Z'),
    publishedAt,
  }), true);
  assert.equal(await store.recordAnnouncementReaction({
    guildId,
    channelId,
    messageId,
    userId: 'alice',
    emojiKey: 'unicode:🔥',
    emojiName: '🔥',
    occurredAt: new Date('2026-07-27T10:01:00Z'),
    publishedAt,
  }), false);
  await store.recordAnnouncementReaction({
    guildId,
    channelId,
    messageId,
    userId: 'bob',
    emojiKey: 'unicode:✅',
    emojiName: '✅',
    occurredAt: new Date('2026-07-28T10:00:00Z'),
    publishedAt,
  });
  await store.recordAnnouncementReaction({
    guildId,
    channelId,
    messageId,
    userId: 'alice',
    emojiKey: 'unicode:🔥',
    emojiName: '🔥',
    action: 'remove',
    occurredAt: new Date('2026-07-28T11:00:00Z'),
    publishedAt,
  });

  await store.recordScheduledEvent({
    guildId,
    eventId,
    name: 'Community call',
    scheduledStartAt: new Date('2026-07-30T18:00:00Z'),
    status: 'SCHEDULED',
    entityType: 'VOICE',
    userCount: 5,
    observedAt: new Date('2026-07-27T08:00:00Z'),
  });
  await store.recordScheduledEventInterest({
    guildId,
    eventId,
    userId: 'alice',
    occurredAt: new Date('2026-07-27T12:00:00Z'),
  });
  await store.recordScheduledEventInterest({
    guildId,
    eventId,
    userId: 'alice',
    action: 'remove',
    occurredAt: new Date('2026-07-28T12:00:00Z'),
  });

  const report = store.engagementReport(guildId, 3, new Date('2026-07-29T12:00:00Z'));
  assert.equal(report.totals.posts, 1);
  assert.equal(report.totals.reactionAdds, 2);
  assert.equal(report.totals.reactionRemoves, 1);
  assert.equal(report.totals.uniqueReactors, 2);
  assert.equal(report.totals.reactionReach, 1);
  assert.equal(report.posts[0].reactions, 1);
  assert.equal(report.posts[0].uniqueReactors, 1);
  assert.deepEqual(report.posts[0].emojis, [{
    key: 'unicode:✅',
    name: '✅',
    count: 1,
  }]);
  assert.equal(report.totals.interestAdds, 1);
  assert.equal(report.totals.interestRemoves, 1);
  assert.equal(report.events[0].currentInterest, 5);
  assert.equal(report.daily.find((day) => day.date === '2026-07-28').reactionRemoves, 1);
  store.close();
});

test('persists analytics settings and derives custom events and onboarding milestones', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-analytics-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const joined = new Date('2026-07-01T10:00:00Z');

  await store.syncMember('guild', 'alice', {
    firstSeen: joined,
    currentRoles: [],
    observedAt: joined,
  });
  await store.recordMessage(
    'guild',
    'alice',
    'general',
    new Date('2026-07-02T10:00:00Z'),
  );
  await store.syncMember('guild', 'alice', {
    firstSeen: joined,
    currentRoles: ['verified'],
    observedAt: new Date('2026-07-03T10:00:00Z'),
  });
  await store.recordVoice(
    'guild',
    'alice',
    'lounge',
    300,
    new Date('2026-07-04T10:00:00Z'),
  );
  await store.recordMessage(
    'guild',
    'alice',
    'general',
    new Date('2026-07-08T10:00:00Z'),
  );
  await store.updateSettings('guild', {
    analytics: {
      forecastDays: 21,
      customEvents: [{
        id: 'verified-members',
        name: 'Verified members',
        type: 'role_grants',
        roleId: '123456789012345678',
      }],
    },
  });

  assert.equal(store.getSettings('guild').analytics.forecastDays, 21);
  assert.equal(
    store.customEventSeries(
      'guild',
      { type: 'first_messages' },
      10,
      new Date('2026-07-10T12:00:00Z'),
    ).find((point) => point.date === '2026-07-02').value,
    1,
  );
  assert.equal(
    store.customEventSeries(
      'guild',
      { type: 'role_grants', roleId: 'verified' },
      10,
      new Date('2026-07-10T12:00:00Z'),
    ).find((point) => point.date === '2026-07-03').value,
    1,
  );
  const funnel = store.onboardingFunnel('guild', 10, {
    roleId: 'verified',
    activationWindowDays: 7,
    now: new Date('2026-07-10T12:00:00Z'),
  });
  assert.equal(funnel.joined, 1);
  assert.equal(funnel.verified, 1);
  assert.equal(funnel.firstMessage, 1);
  assert.equal(funnel.firstVoice, 1);
  assert.equal(funnel.activated, 1);
  assert.equal(funnel.d7Eligible, 1);
  assert.equal(funnel.retainedD7, 1);
  store.close();
});

test('privacy removal deletes member links but preserves anonymous totals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const date = new Date('2026-07-23T10:00:00Z');
  await store.recordMessage('guild', 'alice', 'general', date);
  await store.recordVoice('guild', 'alice', 'lounge', 60, date);
  await store.recordContentAnalysis(
    'guild',
    'general',
    analyzeContent('The deposit is broken.'),
    date,
    { messageId: 'content-message', userId: 'alice' },
  );
  await store.queueContentExcerpt({
    guildId: 'guild',
    messageId: 'message',
    authorHash: createHash('sha256').update('guild:alice').digest('hex'),
    channelId: 'general',
    ...encryptContent('temporary excerpt', Buffer.alloc(32, 4)),
    createdAt: date,
    expiresAt: new Date('2026-07-25T10:00:00Z'),
  });
  const removed = await store.forgetUser('guild', 'alice');

  assert.equal(removed, 61);
  assert.equal(store.getMemberProfile('guild', 'alice'), null);
  const summary = store.summary('guild', 1, date);
  assert.equal(summary.messages, 1);
  assert.equal(summary.voiceSeconds, 60);
  assert.equal(summary.users.alice, undefined);
  assert.equal(summary.voiceUsers.alice, undefined);
  assert.equal(store.listContentQueue('guild', '2026-07-23').length, 0);
  assert.equal(
    store.database.prepare(`
      SELECT COUNT(*) AS count FROM daily_user_hourly_metrics
      WHERE guild_id = ? AND user_id = ?
    `).get('guild', 'alice').count,
    0,
  );
  assert.equal(
    store.database.prepare(`
      SELECT COUNT(*) AS count FROM daily_member_content_metrics
      WHERE guild_id = ? AND user_id = ?
    `).get('guild', 'alice').count,
    0,
  );
  store.close();
});

test('SQL workspace permits reads and blocks writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await store.recordMessage('guild', 'alice', 'general');

  const result = store.queryReadOnly('SELECT user_id, message_count FROM guild_members');
  assert.deepEqual(result.columns, ['user_id', 'message_count']);
  assert.equal(result.rows[0].user_id, 'alice');
  assert.throws(
    () => store.queryReadOnly("DELETE FROM guild_members WHERE user_id = 'alice'"),
    /Only SELECT/,
  );
  assert.throws(
    () => store.queryReadOnly('WITH target AS (SELECT 1) UPDATE guild_members SET message_count = 0'),
    /read-only/,
  );
  assert.equal(store.getMemberProfile('guild', 'alice').messageCount, 1);
  store.close();
});

test('records administrative audit events and applies all schema migrations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await store.recordAuditEvent({
    guildId: 'guild',
    actorId: 'admin',
    action: 'command.filter',
    targetType: 'channel',
    targetId: 'general',
    details: { change: 'exclude' },
    createdAt: new Date('2026-07-24T12:00:00Z'),
  });

  const events = store.listAuditEvents('guild');
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'command.filter');
  assert.equal(events[0].targetId, 'general');
  assert.equal(events[0].details.change, 'exclude');
  assert.equal(
    store.database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version,
    14,
  );
  const indexes = store.database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name IN (
      'idx_daily_user_member_range',
      'idx_daily_user_hourly_member_range'
    )
  `).all().map((row) => row.name).sort();
  assert.deepEqual(indexes, [
    'idx_daily_user_hourly_member_range',
    'idx_daily_user_member_range',
  ]);
  store.close();
});

test('builds a targeted member analytics profile with daily and hourly aggregates', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-member-analytics-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await store.syncMember('guild', 'alice', {
    firstSeen: new Date('2026-07-01T09:00:00Z'),
    currentRoles: ['verified'],
  });
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-07-23T10:15:00Z'));
  await store.recordMessage('guild', 'alice', 'support', new Date('2026-07-23T18:20:00Z'));
  await store.recordMessage('guild', 'alice', 'support', new Date('2026-07-23T18:25:00Z'));
  await store.recordVoice('guild', 'alice', 'lounge', 600, new Date('2026-07-23T18:30:00Z'));
  await store.recordActivity('guild', 'alice', 'Visual Studio Code', 900, new Date('2026-07-23T18:45:00Z'));

  const profile = store.getMemberAnalytics(
    'guild',
    'alice',
    7,
    new Date('2026-07-24T12:00:00Z'),
  );

  assert.equal(profile.totals.messages, 3);
  assert.equal(profile.totals.voiceSeconds, 600);
  assert.equal(profile.totals.activeDays, 1);
  assert.equal(profile.peakMessageHour.hour, 18);
  assert.equal(profile.peakMessageHour.messages, 2);
  assert.equal(profile.peakVoiceHour.hour, 18);
  assert.equal(profile.channels[0].channelId, 'support');
  assert.equal(profile.channels[0].messageCount, 2);
  assert.equal(profile.activities[0].name, 'Visual Studio Code');
  assert.equal(profile.activities[0].seconds, 900);
  assert.equal(profile.daily.length, 7);
  assert.equal(profile.longestStreak, 1);

  const queryPlan = store.database.prepare(`
    EXPLAIN QUERY PLAN
    SELECT metric_date, messages, voice_seconds
    FROM daily_user_metrics
    WHERE guild_id = ? AND user_id = ? AND metric_date BETWEEN ? AND ?
  `).all('guild', 'alice', '2026-07-18', '2026-07-24');
  assert.match(
    queryPlan.map((row) => row.detail).join(' '),
    /idx_daily_user_member_range/,
  );
  store.close();
});

test('builds thresholded member content insights from local aggregate heuristics', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-member-content-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  for (let index = 0; index < 5; index += 1) {
    const content = index === 0
      ? 'The fucking deposit is broken.'
      : index === 1
        ? 'Withdraw now, the deposit platform is going bankrupt and this is a problem.'
        : 'The deposit is broken and failed.';
    const date = new Date(`2026-07-${String(17 + index).padStart(2, '0')}T12:00:00Z`);
    await store.recordMessage('guild', 'alice', 'support', date);
    await store.recordContentAnalysis(
      'guild',
      'support',
      analyzeContent(content),
      date,
      { messageId: `negative-${index}`, userId: 'alice' },
    );
  }
  const early = store.getMemberContentAnalytics(
    'guild',
    'alice',
    30,
    new Date('2026-07-28T23:00:00Z'),
    5,
  );
  assert.equal(early.analyzedMessages, 5);
  assert.equal(early.hasSufficientSample, false);
  for (let index = 0; index < 5; index += 1) {
    const date = new Date(`2026-07-${String(24 + index).padStart(2, '0')}T12:00:00Z`);
    await store.recordMessage('guild', 'alice', 'support', date);
    await store.recordContentAnalysis(
      'guild',
      'support',
      analyzeContent('The deposit issue is fixed and working now, thanks.'),
      date,
      { messageId: `positive-${index}`, userId: 'alice' },
    );
  }

  const profile = store.getMemberAnalytics(
    'guild',
    'alice',
    30,
    new Date('2026-07-28T23:00:00Z'),
  );

  assert.equal(profile.content.analyzedMessages, 10);
  assert.equal(profile.content.hasSufficientSample, true);
  assert.equal(profile.content.sentiment.positive, 5);
  assert.equal(profile.content.sentiment.negative, 5);
  assert.equal(profile.content.sentiment.trend, 'improving');
  assert.equal(profile.content.signals.profanity, 1);
  assert.equal(profile.content.signals.fud, 1);
  assert.equal(profile.content.intent.issues, 5);
  assert.equal(profile.content.intent.resolutions, 5);
  assert.equal(profile.content.topics[0].key, 'deposits');
  assert.equal(profile.content.topics[0].messages, 10);
  assert.equal(profile.content.coveragePercent, 100);
  store.close();
});

test('ranks content-review members and expires encrypted evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-member-review-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const now = new Date();
  await store.syncMember('guild', 'alice', { observedAt: now });
  const analysis = analyzeContent('They will rug everyone.');
  await store.recordContentAnalysis('guild', 'general', analysis, now, {
    messageId: 'risk-message',
    userId: 'alice',
  });
  const encrypted = encryptContent('They will rug everyone.', Buffer.alloc(32, 4));
  await store.recordMemberReviewEvidence({
    guildId: 'guild',
    userId: 'alice',
    messageId: 'risk-message',
    channelId: 'general',
    sentiment: analysis.sentiment,
    sentimentScore: analysis.sentimentScore,
    flags: analysis.flags,
    evidence: analysis.evidence,
    analysisVersion: analysis.analysisVersion,
    ...encrypted,
    createdAt: now,
    expiresAt: new Date(now.getTime() + 3_600_000),
  });

  const risk = store.listContentRiskMembers('guild', 7, now);
  assert.equal(risk[0].userId, 'alice');
  assert.equal(risk[0].level, 'elevated');
  assert.equal(store.listMemberReviewEvidence('guild', 'alice').length, 1);
  assert.equal(
    await store.purgeExpiredMemberReviewEvidence(new Date(now.getTime() + 7_200_000)),
    1,
  );
  assert.equal(store.listMemberReviewEvidence('guild', 'alice').length, 0);
  await store.recordMemberReviewEvidence({
    guildId: 'guild',
    userId: 'alice',
    messageId: 'risk-message-2',
    channelId: 'general',
    sentiment: analysis.sentiment,
    flags: analysis.flags,
    evidence: analysis.evidence,
    ...encrypted,
    createdAt: now,
    expiresAt: new Date(now.getTime() + 3_600_000),
  });
  await store.forgetUser('guild', 'alice');
  assert.equal(
    store.database.prepare(`
      SELECT COUNT(*) AS count FROM content_member_review_evidence
    `).get().count,
    0,
  );
  store.close();
});

test('builds two-period member audiences with zero-activity and decline filters', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-audience-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await store.syncMember('guild', 'alice', {
    firstSeen: new Date('2026-04-01T00:00:00Z'),
    currentRoles: ['vip'],
  });
  await store.syncMember('guild', 'bob', {
    firstSeen: new Date('2026-06-01T00:00:00Z'),
  });
  await store.syncMember('guild', 'carol', {
    firstSeen: new Date('2026-03-01T00:00:00Z'),
  });
  const messages = async (userId, count, dates) => {
    for (let index = 0; index < count; index += 1) {
      await store.recordMessage(
        'guild',
        userId,
        'general',
        new Date(`${dates[index % dates.length]}T12:00:00Z`),
      );
    }
  };
  await messages('alice', 12, ['2026-05-02', '2026-05-03', '2026-05-04']);
  await store.recordVoice('guild', 'alice', 'voice', 120, new Date('2026-05-03T12:00:00Z'));
  await messages('bob', 6, ['2026-06-02', '2026-06-03']);
  await messages('carol', 20, ['2026-05-02', '2026-05-03']);
  await messages('carol', 5, ['2026-06-02']);

  const base = {
    periodA: { from: '2026-05-01', to: '2026-05-31' },
    periodB: { from: '2026-06-01', to: '2026-06-30' },
    member: { state: 'active', role: '', joinedFrom: null, joinedTo: null },
    comparison: {},
    asOf: '2026-06-30',
    limit: 25,
    offset: 0,
  };
  const lapsed = store.queryMemberAudience('guild', {
    ...base,
    periodA: { ...base.periodA, minMessages: 10 },
    periodB: { ...base.periodB, maxMessages: 0 },
  });
  assert.equal(lapsed.total, 1);
  assert.equal(lapsed.rows[0].userId, 'alice');
  assert.equal(lapsed.rows[0].periodA.messages, 12);
  assert.equal(lapsed.rows[0].periodA.voiceSeconds, 120);
  assert.equal(lapsed.rows[0].periodA.activeDays, 3);
  assert.equal(lapsed.rows[0].periodB.messages, 0);

  const declining = store.queryMemberAudience('guild', {
    ...base,
    periodA: { ...base.periodA, minMessages: 10 },
    comparison: { maxBPercentOfA: 25 },
    sort: 'aMessages',
    direction: 'desc',
  });
  assert.deepEqual(declining.rows.map((row) => row.userId), ['carol', 'alice']);
  assert.equal(declining.rows[0].messageChangePercent, -75);

  const reactivated = store.queryMemberAudience('guild', {
    ...base,
    periodA: { ...base.periodA, maxMessages: 0 },
    periodB: { ...base.periodB, minMessages: 5 },
  });
  assert.deepEqual(reactivated.rows.map((row) => row.userId), ['bob']);

  const roleFiltered = store.queryMemberAudience('guild', {
    ...base,
    member: { ...base.member, role: 'vip' },
  });
  assert.deepEqual(roleFiltered.rows.map((row) => row.userId), ['alice']);
  store.close();
});

test('paginates a 10,000-member directory without loading every profile', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-member-page-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  store.database.exec(`
    WITH RECURSIVE members(number) AS (
      SELECT 1
      UNION ALL
      SELECT number + 1 FROM members WHERE number < 10005
    )
    INSERT INTO guild_members(
      guild_id, user_id, message_count, current_roles_json, created_at, updated_at
    )
    SELECT
      'large-guild',
      printf('%020d', number),
      number,
      '[]',
      '2026-07-01T00:00:00.000Z',
      '2026-07-01T00:00:00.000Z'
    FROM members;
  `);

  const page = store.listMemberProfilesPage('large-guild', {
    limit: 25,
    offset: 9_975,
    sort: 'messages',
    direction: 'desc',
  });

  assert.equal(page.total, 10_005);
  assert.equal(page.rows.length, 25);
  assert.equal(page.rows[0].messageCount, 30);
  assert.equal(page.rows.at(-1).messageCount, 6);
  store.close();
});

test('records topic and sentiment aggregates without storing message text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-content-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const date = new Date('2026-07-24T12:00:00Z');
  const topics = store.listTopicDefinitions('guild');
  const analysis = analyzeContent(
    'My stop loss failed and I was charged a fee.',
    topics,
  );

  await store.recordContentAnalysis('guild', 'support', analysis, date);
  const report = store.contentReport('guild', 1, date);

  assert.equal(report.overall.messages, 1);
  assert.equal(report.overall.negativeMessages, 1);
  assert.equal(report.overall.issueMessages, 1);
  assert.equal(report.overall.analysisVersion, 4);
  assert.deepEqual(
    report.topics.map((topic) => topic.key).sort(),
    ['fees', 'stop_loss'],
  );
  const tables = store.queryReadOnly(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'message_content'
  `);
  assert.equal(tables.rows.length, 0);
  store.close();
});

test('records privacy-safe conversation health and contributor breadth', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-content-health-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const record = async ({
    id,
    user,
    content,
    createdAt,
    replyToMessageId = null,
  }) => store.recordContentAnalysis(
    'guild',
    'support',
    analyzeContent(content),
    createdAt,
    {
      messageId: id,
      userId: user,
      replyToMessageId,
      domains: extractLinkDomains(content),
    },
  );

  await record({
    id: 'question',
    user: 'alice',
    content: 'Can someone help with my withdrawal?',
    createdAt: new Date('2026-07-24T12:00:00Z'),
  });
  await record({
    id: 'reply',
    user: 'bob',
    content: 'I can help with that.',
    replyToMessageId: 'question',
    createdAt: new Date('2026-07-24T12:01:00Z'),
  });
  await record({
    id: 'link-1',
    user: 'carol',
    content: 'Read https://example.com/update',
    createdAt: new Date('2026-07-24T12:02:00Z'),
  });
  await record({
    id: 'link-2',
    user: 'dave',
    content: 'Read https://example.com/update',
    createdAt: new Date('2026-07-24T12:03:00Z'),
  });
  await record({
    id: 'scam',
    user: 'eve',
    content: 'Guaranteed returns if you share your seed phrase.',
    createdAt: new Date('2026-07-24T12:04:00Z'),
  });
  await store.recordContentReaction({
    guildId: 'guild',
    messageId: 'question',
    channelId: 'support',
    messageCreatedAt: new Date('2026-07-24T12:00:00Z'),
  });
  await store.recordContentReaction({
    guildId: 'guild',
    messageId: 'question',
    channelId: 'support',
    messageCreatedAt: new Date('2026-07-24T12:00:00Z'),
  });

  const report = store.contentReportForRange('guild', '2026-07-24', '2026-07-24');
  assert.equal(report.health.uniqueContributors, 5);
  assert.equal(report.health.trackedMessages, 5);
  assert.equal(report.health.coverageRate, 1);
  assert.equal(report.health.answeredQuestions, 1);
  assert.equal(report.health.unansweredQuestions, 0);
  assert.equal(report.health.medianFirstResponseSeconds, 60);
  assert.equal(report.health.reactions, 2);
  assert.equal(report.health.reactedMessages, 1);
  assert.equal(report.health.reactionRate, 0.2);
  assert.equal(report.health.repeatedMessages, 1);
  assert.equal(report.health.repeatedDomains, 1);
  assert.equal(report.health.scamMessages, 1);
  assert.equal(
    report.topics.find((topic) => topic.key === 'withdrawals').uniqueContributors,
    1,
  );
  const trendSeries = store.contentTrendSeries(
    'guild',
    '2026-07-24',
    '2026-07-24',
  );
  assert.equal(trendSeries[0].overall.messages, 5);
  assert.equal(trendSeries[0].overall.contributors, 5);
  assert.equal(
    trendSeries[0].topics.find((topic) => topic.key === 'withdrawals').messages,
    1,
  );
  store.saveContentTrendCards('guild', '2026-07-24', [{
    schemaVersion: 1,
    trendDate: '2026-07-24',
    signalKey: 'topic:withdrawals',
    signalLabel: 'Withdrawals',
    confidence: 0.8,
  }]);
  assert.equal(store.listContentTrendCards('guild')[0].confidence, 0.8);
  store.saveContentDiscovery('guild', '2026-07-24', [{
    clusterKey: 'execution-latency',
    label: 'execution · latency',
    keywords: ['execution', 'latency'],
    documentCount: 3,
    messageCount: 4,
    contributorCount: 3,
    channelCount: 2,
    confidence: 0.8,
    method: 'tfidf_nmf',
  }], { inputMessages: 4, documentCount: 3 });
  const emerging = store.listEmergingTopics('guild');
  assert.equal(emerging[0].label, 'execution · latency');
  assert.deepEqual(emerging[0].keywords, ['execution', 'latency']);
  assert.equal(store.getContentDiscoveryRun('guild', '2026-07-24').inputMessages, 4);

  await store.forgetUser('guild', 'alice');
  const afterDeletion = store.contentReportForRange(
    'guild',
    '2026-07-24',
    '2026-07-24',
  );
  assert.equal(afterDeletion.health.uniqueContributors, 4);
  assert.equal(
    afterDeletion.topics.find((topic) => topic.key === 'withdrawals').uniqueContributors,
    0,
  );
  store.close();
});

test('persists encrypted AI excerpts and immutable report inputs separately', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-content-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const createdAt = new Date('2026-07-24T12:00:00Z');
  const encrypted = encryptContent('redacted deposit issue', Buffer.alloc(32, 3));

  await store.queueContentExcerpt({
    guildId: 'guild',
    messageId: 'message',
    authorHash: 'author-hash',
    channelId: 'support',
    topics: ['deposits'],
    sentiment: 'negative',
    issueState: 'issue',
    ...encrypted,
    createdAt,
    expiresAt: new Date('2026-07-26T12:00:00Z'),
  });
  await store.recordMemberReviewEvidence({
    guildId: 'guild',
    userId: 'alice',
    messageId: 'review-message',
    channelId: 'support',
    sentiment: 'negative',
    flags: ['fud'],
    ...encrypted,
    createdAt,
    expiresAt: new Date('2030-07-26T12:00:00Z'),
  });

  const queued = store.listContentQueue('guild', '2026-07-24');
  assert.equal(queued.length, 1);
  assert.deepEqual(queued[0].topics, ['deposits']);
  assert.equal(queued[0].analysisVersion, 1);
  assert.notEqual(queued[0].ciphertext.toString('utf8'), 'redacted deposit issue');

  const backupPath = join(directory, 'backup.sqlite');
  await store.backup(backupPath);
  const backup = new SqliteStatsStore(backupPath);
  await backup.load();
  assert.equal(backup.listContentQueue('guild', '2026-07-24').length, 0);
  assert.equal(
    backup.database.prepare(`
      SELECT COUNT(*) AS count FROM content_member_review_evidence
    `).get().count,
    0,
  );
  backup.close();

  store.saveDailyContentSummary('guild', '2026-07-24', {
    headline: 'Deposits need attention',
  }, { source: 'ai', model: 'test-model', inputMessages: 1 });
  assert.equal(
    store.getDailyContentSummary('guild', '2026-07-24').summary.headline,
    'Deposits need attention',
  );

  assert.equal(await store.deleteContentQueueEntries([queued[0].id]), 1);
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 0);
  store.close();
});

test('prunes expired metrics, audit records, and departed member profiles', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-sqlite-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const previous = {
    metrics: process.env.METRIC_RETENTION_DAYS,
    audit: process.env.AUDIT_RETENTION_DAYS,
    left: process.env.LEFT_MEMBER_RETENTION_DAYS,
  };
  process.env.METRIC_RETENTION_DAYS = '30';
  process.env.AUDIT_RETENTION_DAYS = '30';
  process.env.LEFT_MEMBER_RETENTION_DAYS = '30';

  await store.recordMessage('guild', 'alice', 'general', new Date('2026-01-01T12:00:00Z'));
  await store.syncMember('guild', 'departed', {
    observedAt: new Date('2026-01-01T12:00:00Z'),
  });
  await store.markMemberLeft('guild', 'departed', new Date('2026-01-02T12:00:00Z'));
  await store.recordAuditEvent({
    guildId: 'guild',
    actorId: 'admin',
    action: 'old.event',
    createdAt: new Date('2026-01-01T12:00:00Z'),
  });
  store.saveContentTrendCards('guild', '2026-01-01', [{
    signalKey: 'issues',
    signalLabel: 'Reported issues',
    confidence: 0.8,
  }]);
  store.saveContentDiscovery('guild', '2026-01-01', [{
    clusterKey: 'old-topic',
    label: 'old topic',
    keywords: ['old', 'topic'],
    documentCount: 3,
    messageCount: 3,
    contributorCount: 3,
    channelCount: 1,
    confidence: 0.7,
  }]);

  const pruned = await store.pruneRetention(new Date('2026-07-24T12:00:00Z'));
  assert.ok(pruned.daily > 0);
  assert.equal(pruned.audit, 1);
  assert.equal(pruned.leftMembers, 1);
  assert.equal(store.getMemberProfile('guild', 'departed'), null);
  assert.equal(store.listContentTrendCards('guild').length, 0);
  assert.equal(store.listEmergingTopics('guild').length, 0);
  assert.equal(store.getContentDiscoveryRun('guild', '2026-01-01'), null);
  assert.equal(store.summary('guild', 365, new Date('2026-07-24T12:00:00Z')).messages, 0);

  for (const [key, value] of Object.entries(previous)) {
    const name = {
      metrics: 'METRIC_RETENTION_DAYS',
      audit: 'AUDIT_RETENTION_DAYS',
      left: 'LEFT_MEMBER_RETENTION_DAYS',
    }[key];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  store.close();
});
