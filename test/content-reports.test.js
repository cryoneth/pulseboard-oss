import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createContentIntelligence,
  groundContentSummary,
  heuristicContentSummary,
  validateContentSummary,
} from '../src/content-reports.js';
import { SqliteStatsStore } from '../src/sqlite-store.js';

const AI_SUMMARY = {
  headline: 'Fees need attention',
  summary: 'Fee complaints led the day.',
  sentiment: 'negative',
  highlights: ['Fees were the most discussed topic.'],
  risks: ['Several users described unexpected charges.'],
  actions: ['Review the fee explanation shown to customers.'],
  emergingTopics: [],
  topicInsights: [{
    topicKey: 'fees',
    summary: 'Unexpected charges were reported.',
    severity: 'high',
  }],
};

test('runs aggregate heuristics without an AI key or raw-content queue', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-reports-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const service = createContentIntelligence({
    store,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'false',
    },
  });
  const createdAt = new Date('2026-07-24T12:00:00Z');

  await service.analyzeMessage({
    guildId: 'guild',
    messageId: 'message-1',
    userId: 'alice',
    channelId: 'support',
    content: 'My deposit is fixed now, thanks.',
    createdAt,
  });
  const saved = await service.processDaily('guild', '2026-07-24');

  assert.equal(service.aiReady, false);
  assert.equal(saved.source, 'heuristic');
  assert.equal(saved.summary.sentiment, 'positive');
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 0);
  store.close();
});

test('retains encrypted member-review evidence only when explicitly enabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-review-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const service = createContentIntelligence({
    store,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_REVIEW_ENABLED: 'true',
      CONTENT_REVIEW_RETENTION_HOURS: '24',
      CONTENT_ANALYSIS_KEY: Buffer.alloc(32, 6).toString('base64'),
    },
  });

  await service.analyzeMessage({
    guildId: 'guild',
    messageId: 'review-message',
    userId: 'alice',
    channelId: 'general',
    content: 'They will rug everyone.',
    createdAt: new Date(),
  });

  assert.equal(service.reviewReady, true);
  const stored = store.listMemberReviewEvidence('guild', 'alice');
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].ciphertext.toString('utf8'), 'They will rug everyone.');
  const review = service.getMemberReviewEvidence('guild', 'alice');
  assert.equal(review.items[0].excerpt, 'They will rug everyone.');
  assert.deepEqual(review.items[0].flags, ['fud']);
  assert.ok(review.items[0].evidence.flags.fud.includes('they will rug'));
  store.close();
});

test('sends one redacted, structured daily batch and deletes processed excerpts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-reports-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      async json() {
        return {
          output: [{
            type: 'message',
            content: [{ type: 'output_text', text: JSON.stringify(AI_SUMMARY) }],
          }],
        };
      },
    };
  };
  const service = createContentIntelligence({
    store,
    fetchImpl,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'true',
      CONTENT_ANALYSIS_KEY: Buffer.alloc(32, 5).toString('base64'),
      OPENAI_API_KEY: 'test-key',
    },
  });
  const createdAt = new Date('2026-07-24T12:00:00Z');

  await service.analyzeMessage({
    guildId: 'guild',
    messageId: 'message-2',
    userId: 'alice',
    channelId: 'support',
    content: 'My fee failed. Email me at trader@example.com.',
    createdAt,
  });
  const queued = store.listContentQueue('guild', '2026-07-24');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].analysisVersion, 4);

  const saved = await service.processDaily('guild', '2026-07-24');

  assert.equal(saved.source, 'ai');
  assert.equal(saved.model, 'gpt-5.6-luna');
  assert.equal(saved.summary.headline, AI_SUMMARY.headline);
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.text.format.type, 'json_schema');
  assert.match(requests[0].body.input, /\[email\]/);
  assert.doesNotMatch(requests[0].body.input, /trader@example\.com/);
  store.close();
});

test('uses one blocking Dify Workflow batch for selected daily excerpts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-dify-reports-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const requests = [];
  const service = createContentIntelligence({
    store,
    fetchImpl: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return new Response(JSON.stringify({
        task_id: 'task',
        workflow_run_id: 'run',
        data: {
          id: 'run',
          status: 'succeeded',
          outputs: { result: AI_SUMMARY },
          total_tokens: 240,
          elapsed_time: 1.5,
        },
      }), { headers: { 'content-type': 'application/json' } });
    },
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'true',
      CONTENT_AI_PROVIDER: 'dify',
      CONTENT_AI_MAX_INPUT_CHARACTERS: '10000',
      CONTENT_ANALYSIS_KEY: Buffer.alloc(32, 7).toString('base64'),
      DIFY_CONTENT_API_KEY: 'workflow-key',
    },
  });
  const createdAt = new Date('2026-07-24T12:00:00Z');
  await service.analyzeMessage({
    guildId: 'guild',
    messageId: 'message-dify',
    userId: 'alice',
    channelId: 'support',
    content: 'The fee failed. Contact trader@example.com.',
    createdAt,
  });
  for (let index = 0; index < 25; index += 1) {
    await service.analyzeMessage({
      guildId: 'guild',
      messageId: `long-message-${index}`,
      userId: `member-${index}`,
      channelId: 'support',
      content: `The fee failed with this detail: ${'very long context '.repeat(80)}`,
      createdAt,
    });
  }

  const saved = await service.processDaily('guild', '2026-07-24');
  const payload = JSON.parse(requests[0].body.inputs.pulseboard_payload);
  assert.equal(service.aiProvider, 'dify');
  assert.equal(service.aiReady, true);
  assert.equal(saved.source, 'ai');
  assert.equal(saved.model, 'dify-workflow');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.dify.ai/v1/workflows/run');
  assert.equal(requests[0].body.response_mode, 'blocking');
  assert.ok(requests[0].body.inputs.pulseboard_payload.length <= 10_000);
  assert.equal(payload.task, 'daily_content_summary');
  assert.match(payload.excerpts[0].text, /\[email\]/);
  assert.doesNotMatch(payload.excerpts[0].text, /trader@example\.com/);
  assert.equal(saved.inputMessages, payload.excerpts.length);
  assert.ok(store.listContentQueue('guild', '2026-07-24').length > 0);
  store.close();
});

test('falls back to deterministic reporting when Dify output is invalid', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-dify-fallback-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const warnings = [];
  const service = createContentIntelligence({
    store,
    logger: {
      warn: (message) => warnings.push(message),
      error() {},
    },
    fetchImpl: async () => new Response(JSON.stringify({
      workflow_run_id: 'run',
      data: {
        status: 'succeeded',
        outputs: { result: { headline: 'Incomplete' } },
      },
    })),
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'true',
      CONTENT_AI_PROVIDER: 'dify',
      CONTENT_ANALYSIS_KEY: Buffer.alloc(32, 8).toString('base64'),
      DIFY_CONTENT_API_KEY: 'workflow-key',
    },
  });
  await service.analyzeMessage({
    guildId: 'guild',
    messageId: 'message-fallback',
    userId: 'alice',
    channelId: 'support',
    content: 'The withdrawal is broken.',
    createdAt: new Date('2026-07-24T12:00:00Z'),
  });

  const saved = await service.processDaily('guild', '2026-07-24');
  assert.equal(saved.source, 'heuristic');
  assert.match(saved.summary.headline, /Withdrawals/);
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 1);
  assert.ok(warnings.some((message) => message.includes('using heuristics')));
  store.close();
});

test('discovers emerging topics locally with external AI disabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-discovery-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const service = createContentIntelligence({
    store,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_DISCOVERY_ENABLED: 'true',
      CONTENT_ANALYSIS_KEY: Buffer.alloc(32, 9).toString('base64'),
      CONTENT_DISCOVERY_SAMPLE_PERCENT: '100',
      CONTENT_AI_ENABLED: 'false',
    },
  });
  const messages = [
    ['alice', 'one', '10:00:00', 'Execution latency causes order slippage'],
    ['bob', 'two', '11:00:00', 'Order execution latency and slippage again'],
    ['carol', 'three', '12:00:00', 'Execution slippage appears during latency'],
    ['alice', 'four', '13:00:00', 'Latency affects execution and order slippage'],
  ];
  for (const [userId, channelId, time, content] of messages) {
    await service.analyzeMessage({
      guildId: 'guild',
      messageId: `${userId}-${channelId}`,
      userId,
      channelId,
      content,
      createdAt: new Date(`2026-07-24T${time}Z`),
    });
  }

  assert.equal(service.aiReady, false);
  assert.equal(service.discoveryReady, true);
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 4);
  const result = await service.processDiscovery('guild', '2026-07-24');
  assert.equal(result.clusters.length, 1);
  assert.ok(result.clusters[0].keywords.some((term) => term.includes('latency')));
  assert.equal(store.listContentQueue('guild', '2026-07-24').length, 0);
  assert.equal(store.getContentDiscoveryRun('guild', '2026-07-24').inputMessages, 4);
  store.close();
});

test('heuristic summaries prioritize high-volume and high-risk topics', () => {
  const summary = heuristicContentSummary({
    startDate: '2026-07-18',
    endDate: '2026-07-24',
    overall: {
      messages: 10,
      positiveMessages: 1,
      neutralMessages: 2,
      negativeMessages: 7,
      issueMessages: 6,
      resolvedMessages: 1,
    },
    topics: [{
      key: 'stop_loss',
      label: 'Stop loss',
      messages: 8,
      positiveMessages: 0,
      neutralMessages: 1,
      negativeMessages: 7,
      issueMessages: 6,
      resolvedMessages: 1,
    }],
  });

  assert.equal(summary.sentiment, 'negative');
  assert.equal(summary.topicInsights[0].severity, 'high');
  assert.match(summary.headline, /Stop loss/);
});

test('validates and bounds provider summaries before storage', () => {
  const validated = validateContentSummary({
    ...AI_SUMMARY,
    headline: ` ${'x'.repeat(300)} `,
    highlights: Array.from({ length: 10 }, (_, index) => `Highlight ${index}`),
  });
  assert.equal(validated.headline.length, 240);
  assert.equal(validated.highlights.length, 6);
  assert.throws(
    () => validateContentSummary({ ...AI_SUMMARY, sentiment: 'excited' }),
    /sentiment/,
  );
  const grounded = groundContentSummary({
    ...AI_SUMMARY,
    sentiment: 'positive',
    topicInsights: [
      ...AI_SUMMARY.topicInsights,
      { topicKey: 'invented', summary: 'Unsupported.', severity: 'high' },
    ],
  }, {
    overall: {
      messages: 10,
      positiveMessages: 1,
      negativeMessages: 6,
    },
    topics: [{ key: 'fees' }],
  });
  assert.equal(grounded.sentiment, 'negative');
  assert.deepEqual(grounded.topicInsights.map((topic) => topic.topicKey), ['fees']);
});

test('generates and stores guarded daily trend cards', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-trends-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  const service = createContentIntelligence({
    store,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'false',
    },
  });
  const dates = [
    '2026-07-17',
    '2026-07-18',
    '2026-07-19',
    '2026-07-20',
    '2026-07-21',
    '2026-07-22',
    '2026-07-23',
    '2026-07-24',
  ];
  for (const [dayIndex, date] of dates.entries()) {
    const feeMessages = dayIndex === dates.length - 1 ? 12 : 2;
    for (let index = 0; index < 20; index += 1) {
      const content = index < feeMessages ? 'The fee needs review.' : 'Hello everyone.';
      await service.analyzeMessage({
        guildId: 'guild',
        messageId: `${date}-${index}`,
        userId: `user-${index % 6}`,
        channelId: `channel-${index % (dayIndex === dates.length - 1 ? 3 : 1)}`,
        content,
        createdAt: new Date(`${date}T12:00:00Z`),
      });
    }
  }

  const cards = await service.processTrends('guild', '2026-07-24');
  const feeTrend = cards.find((card) => card.signalKey === 'topic:fees');
  assert.equal(feeTrend.direction, 'rising');
  assert.equal(feeTrend.currentValue, 0.6);
  assert.equal(store.listContentTrendCards('guild')[0].trendDate, '2026-07-24');
  store.close();
});

test('scheduled jobs catch up the latest Friday report without duplicate publishing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-reports-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await store.recordContentAnalysis(
    'guild',
    'support',
    {
      topics: ['fees'],
      sentiment: 'negative',
      sentimentScore: -2,
      issueState: 'issue',
    },
    new Date('2026-07-23T12:00:00Z'),
  );
  const sent = [];
  const channel = {
    isTextBased: () => true,
    send: async (value) => sent.push(value),
  };
  const client = {
    guilds: { cache: new Map([['guild', { id: 'guild' }]]) },
    channels: { cache: new Map([['reports', channel]]) },
  };
  const service = createContentIntelligence({
    store,
    env: {
      CONTENT_ANALYSIS_ENABLED: 'true',
      CONTENT_AI_ENABLED: 'false',
      CONTENT_WEEKLY_REPORT_CHANNEL_ID: 'reports',
      CONTENT_WEEKLY_REPORT_HOUR_UTC: '17',
    },
  });

  await service.runDueJobs(client, new Date('2026-07-25T10:00:00Z'));
  await service.runDueJobs(client, new Date('2026-07-25T10:15:00Z'));

  const weekly = store.getWeeklyContentSummary('guild', '2026-07-23');
  assert.equal(weekly.periodStart, '2026-07-17');
  assert.ok(weekly.publishedAt);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Pulseboard weekly topics/);
  store.close();
});
