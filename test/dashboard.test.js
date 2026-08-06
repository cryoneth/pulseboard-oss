import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createDashboardRequestHandler, renderDashboardPage } from '../src/dashboard.js';
import {
  audienceCsv,
  audienceExport,
  getMemberRows,
  kpiMembersCsv,
  membersCsv,
  renderAudiences,
  renderBoards,
  renderContent,
  renderControls,
  renderEngagement,
  renderAgent,
  renderExplore,
  renderKpis,
  renderMember,
  renderMembers,
  renderSql,
} from '../src/dashboard-ui.js';
import { SqliteStatsStore } from '../src/sqlite-store.js';
import { analyzeContent } from '../src/content-analysis.js';

async function request(handler, {
  method = 'GET',
  path = '/',
  headers = {},
  body = '',
} = {}) {
  const incoming = Readable.from(body ? [Buffer.from(body)] : []);
  incoming.method = method;
  incoming.url = path;
  incoming.headers = { host: 'localhost', ...headers };
  incoming.socket = { remoteAddress: '127.0.0.1' };

  return new Promise((resolve, reject) => {
    const response = {
      chunks: [],
      writeHead(status, responseHeaders) {
        this.status = status;
        this.headers = Object.fromEntries(
          Object.entries(responseHeaders).map(([key, value]) => [key.toLowerCase(), value]),
        );
      },
      write(responseBody = '') {
        this.chunks.push(Buffer.from(responseBody));
      },
      end(responseBody = '') {
        if (responseBody) this.write(responseBody);
        resolve({
          status: this.status,
          headers: this.headers,
          body: Buffer.concat(this.chunks).toString('utf8'),
        });
      },
    };
    Promise.resolve(handler(incoming, response)).catch(reject);
  });
}

test('dashboard renders statistics from SQLite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'discord-dashboard-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  await store.syncMember('123456789012345678', 'alice', {
    firstSeen: new Date('2026-07-01T12:00:00Z'),
    currentRoles: ['active'],
  });
  await store.recordMessage('123456789012345678', 'alice', 'general', now);
  await store.recordVoice('123456789012345678', 'alice', 'lounge', 90, now);
  const announcementChannelId = '223456789012345678';
  const announcementMessageId = '323456789012345678';
  const eventId = '423456789012345678';
  await store.recordAnnouncementReaction({
    guildId: '123456789012345678',
    channelId: announcementChannelId,
    messageId: announcementMessageId,
    userId: 'alice',
    emojiKey: 'unicode:🔥',
    emojiName: '🔥',
    occurredAt: now,
    publishedAt: now,
  });
  await store.recordScheduledEvent({
    guildId: '123456789012345678',
    eventId,
    name: 'Community call',
    scheduledStartAt: now,
    status: 'SCHEDULED',
    entityType: 'VOICE',
    userCount: 8,
  });
  await store.recordScheduledEventInterest({
    guildId: '123456789012345678',
    eventId,
    userId: 'alice',
    occurredAt: now,
  });
  await store.recordContentAnalysis(
    '123456789012345678',
    'general',
    analyzeContent('The deposit fee is a problem.'),
    now,
  );
  await store.recordContentAnalysis(
    '123456789012345678',
    'general',
    analyzeContent('This is a scam and the team will rug.'),
    now,
    { messageId: 'member-risk', userId: 'alice' },
  );
  for (let index = 0; index < 10; index += 1) {
    await store.recordContentAnalysis(
      '123456789012345678',
      'general',
      analyzeContent('The deposit completed successfully, thanks.'),
      now,
      { messageId: `member-content-${index}`, userId: 'alice' },
    );
  }
  store.saveContentDiscovery(
    '123456789012345678',
    today,
    [{
      clusterKey: 'lisbon-venue',
      label: 'lisbon · venue · central',
      keywords: ['lisbon', 'venue', 'central locations'],
      documentCount: 2,
      messageCount: 5,
      contributorCount: 2,
      channelCount: 2,
      confidence: 0.6,
      method: 'tfidf_nmf',
    }],
    { inputMessages: 5, documentCount: 2 },
  );
  store.saveDailyContentSummary('123456789012345678', '2026-07-26', {
    headline: 'Deposits led the day',
    summary: 'Two messages were analyzed with mixed overall sentiment.',
  });
  const guild = {
    id: '123456789012345678',
    name: 'Private Test Server',
    memberCount: 12,
    iconURL: () => null,
    members: {
      cache: new Map([['alice', {
        id: 'alice',
        displayName: 'Alice',
        displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/alice/avatar.webp',
      }]]),
    },
    channels: {
      cache: new Map([
        ['general', { id: 'general', name: 'general', isVoiceBased: () => false }],
        ['lounge', { id: 'lounge', name: 'lounge', isVoiceBased: () => true }],
        [announcementChannelId, {
          id: announcementChannelId,
          name: 'announcements',
          type: 0,
          isVoiceBased: () => false,
        }],
      ]),
    },
    roles: { cache: new Map([['active', { id: 'active', name: 'Active' }]]) },
  };
  const client = { guilds: { cache: new Map([[guild.id, guild]]) } };

  const html = renderDashboardPage(client, store, guild.id, 7);
  assert.match(html, /Private Test Server/);
  assert.match(html, /Daily command center/);
  assert.match(html, /Today at a glance/);
  assert.match(html, /Active today/);
  assert.match(html, /Alice/);
  assert.match(html, /<img class="memberavatar" src="https:\/\/cdn\.discordapp\.com\/avatars\/alice\/avatar\.webp" alt="">/);
  assert.match(html, /Community analytics/);
  assert.match(html, /class="navsvg"/);
  assert.match(html, /Pulseboard<\/strong><span>Analytics/);
  assert.match(html, /--primary:#52738b/);
  assert.doesNotMatch(html, /class="brandmark"/);
  assert.doesNotMatch(html, /(?:linear|conic|repeating-linear)-gradient/);
  assert.match(html, /title="Open the activation funnel"/);
  assert.match(html, /class="headercontrols"/);
  assert.match(html, /class="utilityrow"/);
  assert.match(html, /class="actionrow"/);
  assert.match(html, /class="field range-preset"/);
  assert.match(html, /class="field range-date"/);
  assert.match(html, /Live data/);
  assert.match(html, /Crisis command center/);
  assert.match(html, /Operational status/);
  assert.match(html, /Members requiring review/);
  assert.match(html, /Content-based crisis queue/);
  assert.match(html, /Response workflow/);
  assert.match(html, /Search members/);
  assert.match(html, /Export CSV/);
  assert.match(html, /pagefooter/);
  assert.match(html, /Private · SQLite connected/);
  assert.match(html, /Active/);
  assert.match(html, />1</);

  const filtered = getMemberRows(guild, store, new URLSearchParams('minMessages=1&role=active'));
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, 'Alice');
  assert.match(membersCsv(guild, store, new URLSearchParams()), /alice,Alice/);
  const membersHtml = renderMembers(client, store, guild.id, new URLSearchParams());
  assert.match(membersHtml, /Member Explorer/);
  assert.match(membersHtml, /<img class="memberavatar" src="https:\/\/cdn\.discordapp\.com\/avatars\/alice\/avatar\.webp" alt="">/);
  assert.match(membersHtml, /Top contributors/);
  assert.match(membersHtml, /class="actionrow" aria-hidden="true"/);
  assert.match(membersHtml, /view=member&amp;member=alice|view=member&member=alice/);
  assert.match(membersHtml, /Audience Builder/);
  const audienceParams = new URLSearchParams({
    aFrom: today,
    aTo: today,
    aMinMessages: '1',
    bFrom: today,
    bTo: today,
    bMinMessages: '1',
  });
  const audiencesHtml = renderAudiences(client, store, guild.id, audienceParams);
  assert.match(audiencesHtml, /Audience Builder/);
  assert.match(audiencesHtml, /Earlier period/);
  assert.match(audiencesHtml, /Recent period/);
  assert.match(audiencesHtml, /data-mode="simple"/);
  assert.match(audiencesHtml, /data-audience-mode-button="advanced"/);
  assert.match(audiencesHtml, /Active before, quiet now/);
  assert.match(audiencesHtml, /Build an audience in three steps/);
  assert.match(audiencesHtml, /Current query/);
  assert.match(audiencesHtml, /1 matching members/);
  assert.match(audiencesHtml, /Export CSV/);
  assert.match(audiencesHtml, /Alice/);
  const exportedAudience = audienceExport(guild, store, audienceParams);
  assert.equal(exportedAudience.totalMatches, 1);
  assert.equal(exportedAudience.members[0].discordUserId, 'alice');
  assert.match(audienceCsv(guild, store, audienceParams), /discord_user_id/);
  assert.match(audienceCsv(guild, store, audienceParams), /alice,Alice/);
  const onePeriodParams = new URLSearchParams({
    goal: 'active',
    bFrom: today,
    bTo: today,
    bMinMessages: '1',
    sort: 'bMessages',
  });
  const onePeriodHtml = renderAudiences(client, store, guild.id, onePeriodParams);
  assert.match(onePeriodHtml, /data-periods="single"/);
  assert.match(onePeriodHtml, /One selected period/);
  assert.match(
    onePeriodHtml,
    /<thead><tr><th>Member<\/th><th>Selected period<\/th>/,
  );
  const onePeriodExport = audienceExport(guild, store, onePeriodParams);
  assert.equal(onePeriodExport.criteria.goal.key, 'active');
  assert.equal(onePeriodExport.criteria.period.from, today);
  assert.equal(onePeriodExport.criteria.periodA, undefined);
  assert.equal(onePeriodExport.members[0].period.messages, 1);
  assert.doesNotMatch(
    audienceCsv(guild, store, onePeriodParams),
    /message_change/,
  );
  const consistentParams = new URLSearchParams(audienceParams);
  consistentParams.set('goal', 'core');
  const consistentHtml = renderAudiences(client, store, guild.id, consistentParams);
  assert.match(consistentHtml, /data-periods="compare"/);
  assert.match(consistentHtml, /Requires both periods to prove consistency/);
  const cohortParams = new URLSearchParams({
    goal: 'new_low',
    bFrom: today,
    bTo: today,
    bMaxMessages: '1',
  });
  assert.match(
    renderAudiences(client, store, guild.id, cohortParams),
    /data-periods="cohort"/,
  );
  const advancedAudienceParams = new URLSearchParams(audienceParams);
  advancedAudienceParams.set('mode', 'advanced');
  assert.match(
    renderAudiences(client, store, guild.id, advancedAudienceParams),
    /data-mode="advanced"/,
  );
  const memberHtml = renderMember(client, store, guild.id, 'alice', 30, {
    reviewEnabled: true,
    reviewRetentionHours: 24,
  });
  assert.match(memberHtml, /Individual member activity and membership profile/);
  assert.match(memberHtml, /Daily activity/);
  assert.match(memberHtml, /Time of day/);
  assert.match(memberHtml, /Channel history/);
  assert.match(memberHtml, /Tracked activities/);
  assert.match(memberHtml, /Role history/);
  assert.match(memberHtml, /Content insights/);
  assert.match(memberHtml, /Signals for review/);
  assert.match(memberHtml, /FUD-like language/);
  assert.match(memberHtml, /Scam solicitation/);
  assert.match(memberHtml, /Why was this member classified this way/);
  assert.match(memberHtml, /loaded only on request/i);
  assert.match(memberHtml, /local heuristic rules/i);
  assert.match(memberHtml, /90\.0m|1\.5m/);
  const kpiHtml = renderKpis(client, store, guild.id, 30);
  assert.match(kpiHtml, /Community KPIs/);
  assert.match(kpiHtml, /Activation funnel/);
  assert.match(kpiHtml, /Retention checkpoints/);
  assert.match(kpiHtml, /KPI sections/);
  assert.match(kpiHtml, /KPI scorecard/);
  assert.match(kpiHtml, /Activity over time/);
  assert.match(kpiHtml, /Audience reach/);
  assert.match(kpiHtml, /Period movement/);
  assert.match(kpiHtml, /Lifecycle distribution/);
  assert.match(kpiHtml, /Cohort performance/);
  assert.match(kpiHtml, /view=controls#onboarding-role">Configure verified role/);
  assert.match(kpiHtml, /data-tooltip=/);
  assert.match(kpiHtml, /class="measurementgrid"/);
  assert.match(kpiHtml, /class="comparisonchart"/);
  assert.match(kpiHtml, /class="lifecyclebar"/);
  assert.match(kpiHtml, /class="segmentgrid engagement-metrics mt-14"/);
  assert.match(kpiHtml, /class="segmentgrid lifecycle-segments mt-14"/);
  assert.match(kpiHtml, /class="lifecycle-dot active"/);
  assert.match(kpiHtml, /class="lifecycle-dot churned"/);
  for (const anchor of [
    'scorecard',
    'activity',
    'engagement',
    'activation',
    'retention',
    'lifecycle',
    'cohorts',
    'reports',
  ]) {
    assert.match(kpiHtml, new RegExp(`href="#${anchor}"`));
    assert.match(kpiHtml, new RegExp(`id="${anchor}"`));
  }
  assert.match(kpiMembersCsv(guild, store, 'active'), /alice,Alice,active/);
  const contentHtml = renderContent(client, store, guild.id, 7);
  assert.match(contentHtml, /Topics &amp; Sentiment/);
  assert.match(contentHtml, /Topic performance/);
  assert.match(contentHtml, /Conversation health/);
  assert.match(contentHtml, /Unanswered questions/);
  assert.match(contentHtml, /Unique contributors/);
  assert.match(contentHtml, /Detected trends/);
  assert.match(contentHtml, /Emerging topics/);
  assert.match(contentHtml, /class="emerging-topic-card"/);
  assert.match(contentHtml, /class="emerging-topic-title">lisbon · venue · central/);
  assert.match(contentHtml, /class="emerging-topic-keyword">central locations/);
  assert.match(contentHtml, /60% confidence/);
  assert.match(contentHtml, /class="item row between daily-report-row"/);
  assert.match(contentHtml, /class="daily-report-copy"><strong>2026-07-26 · Deposits led the day/);
  assert.match(contentHtml, /Deposits/);
  assert.match(contentHtml, /Topic definitions/);
  for (const anchor of [
    'summary',
    'health',
    'trends',
    'emerging',
    'topics',
    'daily',
    'weekly',
    'definitions',
  ]) {
    assert.match(contentHtml, new RegExp(`href="#${anchor}"`));
    assert.match(contentHtml, new RegExp(`id="${anchor}"`));
  }
  const engagementHtml = renderEngagement(client, store, guild.id, 30);
  assert.match(engagementHtml, /Announcement performance/);
  assert.match(engagementHtml, /Scheduled-event interest/);
  assert.match(engagementHtml, /Community call/);
  assert.match(engagementHtml, /announcements/);
  assert.match(engagementHtml, /Unique reactors/);
  assert.match(engagementHtml, /8/);
  const controlsHtml = renderControls(client, store, guild.id);
  assert.match(controlsHtml, /Activity roles/);
  assert.match(controlsHtml, /id="onboarding-role"/);
  assert.match(controlsHtml, /id="onboarding-role-select"/);
  assert.match(controlsHtml, /Settings sections/);
  assert.match(controlsHtml, /Lifecycle and “at-risk” rules/);
  assert.match(controlsHtml, /At risk through day/);
  assert.match(controlsHtml, /Custom dashboards/);
  assert.match(controlsHtml, /Custom metrics/);
  assert.match(controlsHtml, /Custom events/);
  assert.match(controlsHtml, /Custom alerts/);
  assert.match(controlsHtml, /Announcement and event tracking/);
  assert.match(controlsHtml, /#announcements/);
  const boardsHtml = renderBoards(client, store, guild.id, new URLSearchParams('days=30'));
  assert.match(boardsHtml, /Executive overview/);
  assert.match(boardsHtml, /Daily activity/);
  assert.match(boardsHtml, /Print \/ PDF/);
  const exploreHtml = renderExplore(
    client,
    store,
    guild.id,
    new URLSearchParams(`from=2026-07-01&to=${today}`),
  );
  assert.match(exploreHtml, /Filtered activity/);
  assert.match(exploreHtml, /Daily drill-down/);
  assert.match(exploreHtml, /id="channels"/);
  assert.match(html, /view=explore&amp;days=7#channels|view=explore&days=7#channels/);
  assert.match(exploreHtml, /#general<\/span><span class="muted">Text channel<\/span><span class="value">1 message/);
  assert.doesNotMatch(exploreHtml, /#general<\/span><span class="muted">0\.0 voice min/);
  assert.match(exploreHtml, /#lounge<\/span><span class="muted">Voice channel<\/span><span class="value">1\.5 voice min/);
  assert.match(renderSql(client, guild.id), /Read-only SQL workspace/);
  assert.match(
    renderAgent(client, guild.id, 30, { enabled: false, configured: false }),
    /Agent connection is not active/,
  );
  const devToken = '9e28ad66d7f947c7b86ac85397df64087260e54bb1734ef2';
  const devHandler = createDashboardRequestHandler({
    client,
    store,
    token: devToken,
    devMode: true,
  });
  const devHeaders = { authorization: `Bearer ${devToken}` };
  const devPage = await request(devHandler, { path: '/', headers: devHeaders });
  assert.match(devPage.body, /fetch\('\/__dev\/revision'/);
  const devRevision = await request(devHandler, {
    path: '/__dev/revision',
    headers: devHeaders,
  });
  assert.equal(devRevision.status, 200);
  assert.match(devRevision.body, /^\d+-\d+-[0-9a-f]+$/);
  const engagementJson = await request(devHandler, {
    path: `/api/guild/${guild.id}/engagement.json?days=30`,
    headers: devHeaders,
  });
  assert.equal(engagementJson.status, 200);
  assert.equal(JSON.parse(engagementJson.body).totals.reactionAdds, 1);
  const audienceJson = await request(devHandler, {
    path: `/api/guild/${guild.id}/audience.json?${audienceParams}`,
    headers: devHeaders,
  });
  assert.equal(audienceJson.status, 200);
  assert.equal(JSON.parse(audienceJson.body).totalMatches, 1);
  assert.match(audienceJson.headers['content-disposition'], /pulseboard-audience/);
  const onePeriodAudienceJson = await request(devHandler, {
    path: `/api/guild/${guild.id}/audience.json?${onePeriodParams}`,
    headers: devHeaders,
  });
  const onePeriodAudienceBody = JSON.parse(onePeriodAudienceJson.body);
  assert.equal(onePeriodAudienceJson.status, 200);
  assert.equal(onePeriodAudienceBody.criteria.goal.key, 'active');
  assert.equal(onePeriodAudienceBody.criteria.period.from, today);
  assert.equal(onePeriodAudienceBody.criteria.periodA, undefined);
  assert.match(
    onePeriodAudienceJson.headers['content-disposition'],
    /pulseboard-audience-active/,
  );
  assert.equal(
    store.listAuditEvents(guild.id)[0].action,
    'dashboard.audience_export',
  );
  devHandler.close();
  store.close();
});

test('loads member review evidence only through the authenticated audit route', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-review-route-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const guild = {
    id: '123456789012345678',
    name: 'Review Server',
    memberCount: 1,
    members: { cache: new Map() },
    channels: { cache: new Map([['general', { name: 'general' }]]) },
    roles: { cache: new Map() },
  };
  await store.syncMember(guild.id, 'alice', { observedAt: new Date() });
  const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
  const token = '14d849aeadf15efb73aeb1d76ec41cbfbd9753618aca8547';
  const contentIntelligence = {
    reviewReady: true,
    reviewRetentionHours: 24,
    getMemberReviewEvidence() {
      return {
        enabled: true,
        retentionHours: 24,
        items: [{
          id: 1,
          channelId: 'general',
          sentiment: 'negative',
          sentimentScore: -3,
          flags: ['fud'],
          topics: [],
          issueState: 'none',
          evidence: { sentiment: { negative: ['rug'] }, flags: { fud: ['they will rug'] } },
          analysisVersion: 4,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          excerpt: 'They will rug everyone.',
        }],
      };
    },
  };
  const handler = createDashboardRequestHandler({
    client,
    store,
    token,
    contentIntelligence,
  });

  const denied = await request(handler, {
    path: `/api/guild/${guild.id}/member/alice/review-evidence`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(denied.status, 200);
  const payload = JSON.parse(denied.body);
  assert.equal(payload.items[0].excerpt, 'They will rug everyone.');
  assert.equal(payload.items[0].channelName, 'general');
  assert.equal(
    store.listAuditEvents(guild.id)[0].action,
    'dashboard.member_content_review',
  );

  const unauthenticated = await request(handler, {
    path: `/api/guild/${guild.id}/member/alice/review-evidence`,
  });
  assert.equal(unauthenticated.status, 401);
  handler.close();
  store.close();
});

test('dashboard proxies Dify Agent streams without exposing the app key', async () => {
  const token = '9e28ad66d7f947c7b86ac85397df64087260e54bb1734ef2';
  const directory = await mkdtemp(join(tmpdir(), 'discord-dify-dashboard-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const guild = {
    id: '123456789012345678',
    name: 'Public Community',
    members: { cache: new Map() },
  };
  const secondGuild = {
    id: '223456789012345678',
    name: 'Second Community',
    members: { cache: new Map() },
  };
  const client = {
    guilds: {
      cache: new Map([
        [guild.id, guild],
        [secondGuild.id, secondGuild],
      ]),
    },
  };
  let captured;
  const difyClient = {
    enabled: true,
    configured: true,
    contextDays: 30,
    apiKey: 'app-secret',
    async openChatStream(value) {
      captured = value;
      return new Response([
        'data: {"event":"agent_thought","thought":"private tool trace"}',
        '',
        'data: {"event":"agent_message","task_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","conversation_id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","answer":"Healthy"}',
        '',
        'data: {"event":"message_end","conversation_id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}',
        '',
      ].join('\n'), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    async stopChat() {
      return { result: 'success' };
    },
  };
  const handler = createDashboardRequestHandler({
    client,
    store,
    token,
    difyClient,
  });
  const unauthenticated = await request(handler, {
    method: 'POST',
    path: `/api/guild/${guild.id}/agent`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'What changed?' }),
  });
  assert.equal(unauthenticated.status, 401);

  const wrongContentType = await request(handler, {
    method: 'POST',
    path: `/api/guild/${guild.id}/agent`,
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: 'What changed?' }),
  });
  assert.equal(wrongContentType.status, 415);

  const response = await request(handler, {
    method: 'POST',
    path: `/api/guild/${guild.id}/agent?days=30`,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query: 'What changed?', conversationId: '' }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /text\/event-stream/);
  assert.match(response.body, /agent_message/);
  assert.equal(captured.query, 'What changed?');
  assert.equal(captured.context.privacy.aggregateOnly, true);
  assert.doesNotMatch(JSON.stringify(captured.context), /"users"|"channels"/);
  assert.doesNotMatch(response.body, /app-secret|private tool trace/);

  const crossGuildReplay = await request(handler, {
    method: 'POST',
    path: `/api/guild/${secondGuild.id}/agent?days=30`,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      query: 'Continue',
      conversationId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    }),
  });
  assert.equal(crossGuildReplay.status, 400);
  assert.match(crossGuildReplay.body, /does not belong/);

  const html = renderAgent(client, guild.id, 30, difyClient);
  assert.match(html, /Ask about Public Community/);
  assert.match(html, /Message bodies, usernames, member IDs/);
  assert.doesNotMatch(html, /app-secret/);
  handler.close();
  store.close();
});

test('dashboard uses server-side sessions and keeps SQL disabled by default', async () => {
  const token = '9e28ad66d7f947c7b86ac85397df64087260e54bb1734ef2';
  const previousSqlSetting = process.env.DASHBOARD_SQL_ENABLED;
  process.env.DASHBOARD_SQL_ENABLED = 'false';
  const client = { guilds: { cache: new Map() } };
  const store = {};
  const handler = createDashboardRequestHandler({
    client,
    store,
    token,
  });

  const tokenInUrl = await request(handler, { path: `/login?token=${token}` });
  assert.equal(tokenInUrl.status, 200);
  assert.equal(tokenInUrl.headers['set-cookie'], undefined);
  assert.match(tokenInUrl.body, /Turn activity into decisions/);
  assert.match(tokenInUrl.body, /label for="token"/);
  assert.match(tokenInUrl.body, /Enter your private token/);
  assert.match(tokenInUrl.body, /--primary:#52738b/);
  assert.doesNotMatch(tokenInUrl.body, /class="mark"/);
  assert.doesNotMatch(tokenInUrl.body, /(?:linear|conic|repeating-linear)-gradient/);

  const failed = await request(handler, {
    method: 'POST',
    path: '/login',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost',
    },
    body: 'token=wrong',
  });
  assert.equal(failed.status, 401);

  const loopbackAlias = await request(handler, {
    method: 'POST',
    path: '/login',
    headers: {
      host: '127.0.0.1:3000',
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost:3000',
    },
    body: 'token=wrong',
  });
  assert.equal(loopbackAlias.status, 401);

  const login = await request(handler, {
    method: 'POST',
    path: '/login',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost',
    },
    body: `token=${token}`,
  });
  assert.equal(login.status, 303);
  const cookie = login.headers['set-cookie'];
  assert.match(cookie, /stats_dashboard_session=/);
  assert.doesNotMatch(cookie, new RegExp(token));

  const crossOrigin = await request(handler, {
    method: 'POST',
    path: '/logout',
    headers: {
      cookie: cookie.split(';')[0],
      origin: 'https://attacker.example',
    },
  });
  assert.equal(crossOrigin.status, 403);

  const sql = await request(handler, {
    method: 'POST',
    path: '/api/guild/123456789012345678/sql',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ sql: 'SELECT 1' }),
  });
  assert.equal(sql.status, 403);

  handler.close();
  if (previousSqlSetting === undefined) delete process.env.DASHBOARD_SQL_ENABLED;
  else process.env.DASHBOARD_SQL_ENABLED = previousSqlSetting;
});

test('dashboard exports KPI reports and immutable weekly snapshots', async () => {
  const token = '9e28ad66d7f947c7b86ac85397df64087260e54bb1734ef2';
  const directory = await mkdtemp(join(tmpdir(), 'discord-kpi-dashboard-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const guild = {
    id: '123456789012345678',
    name: 'Private Test Server',
    members: { cache: new Map() },
  };
  const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
  await store.recordMessage(guild.id, 'alice', 'general', new Date('2026-07-20T12:00:00Z'));
  const snapshot = store.archiveWeeklySnapshot(guild.id, new Date('2026-07-27T12:00:00Z'));
  const dailySnapshot = store.archiveDailySnapshot(
    guild.id,
    new Date('2026-07-27T12:00:00Z'),
  );
  const handler = createDashboardRequestHandler({ client, store, token });
  const headers = { authorization: `Bearer ${token}` };

  const kpis = await request(handler, {
    path: `/api/guild/${guild.id}/kpis.json?days=30`,
    headers,
  });
  assert.equal(kpis.status, 200);
  assert.equal(JSON.parse(kpis.body).schemaVersion, 1);

  await store.recordContentAnalysis(
    guild.id,
    'general',
    analyzeContent('The withdrawal is delayed.'),
    new Date(),
  );
  const content = await request(handler, {
    path: `/api/guild/${guild.id}/content.json?days=7`,
    headers,
  });
  assert.equal(content.status, 200);
  const contentPayload = JSON.parse(content.body);
  assert.equal(contentPayload.report.overall.messages, 1);
  assert.equal(contentPayload.report.health.unansweredQuestions, 0);
  assert.deepEqual(contentPayload.report.trends, []);
  assert.deepEqual(contentPayload.report.emergingTopics, []);

  const topic = await request(handler, {
    method: 'POST',
    path: '/action',
    headers,
    body: new URLSearchParams({
      guild: guild.id,
      action: 'topic_upsert',
      returnView: 'content',
      key: 'order_execution',
      label: 'Order execution',
      terms: 'order failed, execution issue',
    }).toString(),
  });
  assert.equal(topic.status, 303);
  assert.equal(topic.headers.location, `/?guild=${guild.id}&view=content`);
  assert.ok(store.listTopicDefinitions(guild.id)
    .some((definition) => definition.key === 'order_execution'));

  const settings = await request(handler, {
    method: 'POST',
    path: '/action',
    headers,
    body: new URLSearchParams({
      guild: guild.id,
      action: 'kpi_settings',
      returnView: 'kpis',
      activationWindowDays: '5',
      meaningfulMinActiveDays: '3',
      meaningfulMinMessages: '8',
      meaningfulMinVoiceMinutes: '20',
      activeWindowDays: '7',
      atRiskAfterDays: '14',
      churnedAfterDays: '30',
      alertDropPercent: '25',
    }).toString(),
  });
  assert.equal(settings.status, 303);
  assert.equal(settings.headers.location, `/?guild=${guild.id}&view=kpis`);
  assert.equal(store.getSettings(guild.id).kpis.activationWindowDays, 5);

  const customMetric = await request(handler, {
    method: 'POST',
    path: '/action',
    headers,
    body: new URLSearchParams({
      guild: guild.id,
      action: 'custom_metric_upsert',
      returnView: 'controls',
      id: 'messages-per-member',
      name: 'Messages per member',
      source: 'messages',
      operation: 'ratio',
      denominator: 'memberCount',
      decimals: '2',
    }).toString(),
  });
  assert.equal(customMetric.status, 303);
  assert.equal(
    store.getSettings(guild.id).analytics.customMetrics[0].name,
    'Messages per member',
  );

  const board = await request(handler, {
    path: `/api/guild/${guild.id}/board/executive.json?from=2026-07-20&to=2026-07-27`,
    headers,
  });
  assert.equal(board.status, 200);
  const boardReport = JSON.parse(board.body);
  assert.equal(boardReport.dashboard.id, 'executive');
  assert.equal(boardReport.period.days, 8);
  assert.equal(boardReport.customMetrics[0].id, 'messages-per-member');
  assert.equal(boardReport.users, undefined);
  assert.doesNotMatch(board.body, /alice/);

  const boardCsv = await request(handler, {
    path: `/api/guild/${guild.id}/board/executive.csv?days=30`,
    headers,
  });
  assert.equal(boardCsv.status, 200);
  assert.match(boardCsv.headers['content-type'], /text\/csv/);
  assert.match(boardCsv.body, /metric,value/);

  const weekly = await request(handler, {
    path: `/api/guild/${guild.id}/weekly/${snapshot.weekStart}.json`,
    headers,
  });
  assert.equal(weekly.status, 200);
  assert.equal(JSON.parse(weekly.body).weekStart, snapshot.weekStart);

  const daily = await request(handler, {
    path: `/api/guild/${guild.id}/daily-kpis/${dailySnapshot.snapshotDate}.json`,
    headers,
  });
  assert.equal(daily.status, 200);
  assert.equal(JSON.parse(daily.body).snapshotDate, dailySnapshot.snapshotDate);

  handler.close();
  store.close();
});
