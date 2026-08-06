import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDifyDashboardContext,
  createDifyClient,
  createDifyWorkflowClient,
  DifyRequestError,
  getDifyConfig,
  getDifyWorkflowConfig,
  opaqueDifyUser,
} from '../src/dify.js';

test('validates Dify configuration without exposing its key', () => {
  const config = getDifyConfig({
    DIFY_ENABLED: 'true',
    DIFY_API_BASE_URL: 'https://api.dify.ai/v1/',
    DIFY_API_KEY: 'app-secret',
    DIFY_CONTEXT_INPUT_NAME: 'pulseboard_context',
    DIFY_CONTEXT_DAYS: '45',
  });
  assert.equal(config.configured, true);
  assert.equal(config.apiBaseUrl, 'https://api.dify.ai/v1');
  assert.equal(config.contextDays, 45);
  assert.equal(opaqueDifyUser('session-a'), opaqueDifyUser('session-a'));
  assert.notEqual(opaqueDifyUser('session-a'), opaqueDifyUser('session-b'));

  const insecure = getDifyConfig({
    DIFY_ENABLED: 'true',
    DIFY_API_BASE_URL: 'http://dify.internal/v1',
    DIFY_API_KEY: 'app-secret',
  });
  assert.equal(insecure.configured, false);
  assert.match(insecure.configurationError, /HTTPS/);
});

test('builds an aggregate-only dashboard context', () => {
  const store = {
    kpiReport: () => ({
      guildId: '123',
      engagement: { messages: 42 },
      segments: { active: 3 },
      futureMemberDetails: [{ userId: 'private-future-user' }],
    }),
    contentReport: () => ({
      guildId: '123',
      channels: [{ channelId: 'private-channel', messages: 5 }],
      topics: [{ key: 'fees', messages: 5 }],
      health: { unansweredQuestions: 2, uniqueContributors: 4 },
      trends: [{
        signalKey: 'topic:fees',
        signalLabel: 'Fees',
        direction: 'rising',
        confidence: 0.8,
      }],
      emergingTopics: [{
        clusterKey: 'execution-latency',
        label: 'execution · latency',
        keywords: ['execution', 'latency'],
        contributorCount: 3,
      }],
      futureExcerpts: [{ text: 'private-future-message' }],
    }),
    dailySeries: () => [{
      date: '2026-07-27',
      messages: 42,
      joins: 2,
      leaves: 1,
      voiceSeconds: 90,
      memberCount: 20,
      users: { 'private-user': 42 },
      channels: { 'private-channel': 42 },
    }],
  };
  const context = buildDifyDashboardContext({
    store,
    guild: { id: '123', name: 'Public Community' },
    days: 30,
    now: new Date('2026-07-27T12:00:00Z'),
  });
  const serialized = JSON.stringify(context);
  assert.equal(context.privacy.aggregateOnly, true);
  assert.equal(context.daily[0].messages, 42);
  assert.equal(context.content.health.unansweredQuestions, 2);
  assert.equal(context.content.trends[0].signalKey, 'topic:fees');
  assert.equal(context.content.emergingTopics[0].clusterKey, 'execution-latency');
  assert.doesNotMatch(
    serialized,
    /private-user|private-channel|private-future-user|private-future-message|"guildId"/,
  );
});

test('opens a server-authenticated Dify Agent stream', async () => {
  let captured;
  const client = createDifyClient({
    env: {
      DIFY_ENABLED: 'true',
      DIFY_API_BASE_URL: 'https://api.dify.ai/v1',
      DIFY_API_KEY: 'app-secret',
      DIFY_CONTEXT_INPUT_NAME: 'pulseboard_context',
    },
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(
        'data: {"event":"agent_message","answer":"Hello"}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const response = await client.openChatStream({
    query: 'What changed?',
    user: 'pulseboard-user',
    context: { aggregate: true },
  });
  const payload = JSON.parse(captured.options.body);
  assert.equal(captured.url, 'https://api.dify.ai/v1/chat-messages');
  assert.equal(captured.options.headers.authorization, 'Bearer app-secret');
  assert.equal(captured.options.redirect, 'error');
  assert.equal(Object.hasOwn(client, 'apiKey'), false);
  assert.equal(payload.response_mode, 'streaming');
  assert.equal(payload.user, 'pulseboard-user');
  assert.equal(
    payload.inputs.pulseboard_context,
    JSON.stringify({ aggregate: true }),
  );
  assert.match(await response.text(), /agent_message/);
});

test('surfaces Dify API errors without returning credentials', async () => {
  const client = createDifyClient({
    env: {
      DIFY_ENABLED: 'true',
      DIFY_API_KEY: 'app-secret',
      DIFY_CONTEXT_INPUT_NAME: 'pulseboard_context',
    },
    fetchImpl: async () => new Response(
      JSON.stringify({
        code: 'unauthorized',
        message: 'Invalid API key app-secret at http://private.internal',
        status: 401,
      }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    ),
  });
  await assert.rejects(
    client.openChatStream({
      query: 'Hello',
      user: 'user',
      context: {},
    }),
    (error) => (
      error instanceof DifyRequestError
      && error.status === 401
      && !error.message.includes('app-secret')
      && !error.message.includes('private.internal')
    ),
  );
});

test('validates the separate Dify content workflow configuration', () => {
  const config = getDifyWorkflowConfig({
    DIFY_CONTENT_API_BASE_URL: 'https://content.dify.example/v1/',
    DIFY_CONTENT_API_KEY: 'workflow-secret',
    DIFY_CONTENT_INPUT_NAME: 'pulseboard_payload',
    DIFY_CONTENT_OUTPUT_NAME: 'result',
    DIFY_CONTENT_TIMEOUT_MS: '120000',
  });
  assert.equal(config.configured, true);
  assert.equal(config.apiBaseUrl, 'https://content.dify.example/v1');
  assert.equal(config.timeoutMs, 99_000);

  const invalid = getDifyWorkflowConfig({
    DIFY_CONTENT_API_KEY: 'workflow-secret',
    DIFY_CONTENT_INPUT_NAME: 'invalid-name',
  });
  assert.equal(invalid.configured, false);
  assert.match(invalid.configurationError, /INPUT_NAME/);
});

test('runs a blocking Dify content workflow and parses structured output', async () => {
  let captured;
  const client = createDifyWorkflowClient({
    env: {
      DIFY_CONTENT_API_BASE_URL: 'https://api.dify.ai/v1',
      DIFY_CONTENT_API_KEY: 'workflow-secret',
      DIFY_CONTENT_INPUT_NAME: 'pulseboard_payload',
      DIFY_CONTENT_OUTPUT_NAME: 'result',
    },
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({
        task_id: 'task',
        workflow_run_id: 'run',
        data: {
          id: 'run',
          status: 'succeeded',
          outputs: {
            result: JSON.stringify({ headline: 'Daily brief' }),
          },
          total_tokens: 120,
          elapsed_time: 1.25,
        },
      }), { headers: { 'content-type': 'application/json' } });
    },
  });

  const result = await client.run({
    payload: { kind: 'daily', report: { messages: 10 } },
    user: 'pulseboard-workflow-user',
  });
  const body = JSON.parse(captured.options.body);
  assert.equal(captured.url, 'https://api.dify.ai/v1/workflows/run');
  assert.equal(captured.options.headers.authorization, 'Bearer workflow-secret');
  assert.equal(captured.options.redirect, 'error');
  assert.equal(body.response_mode, 'blocking');
  assert.equal(body.user, 'pulseboard-workflow-user');
  assert.deepEqual(
    JSON.parse(body.inputs.pulseboard_payload),
    { kind: 'daily', report: { messages: 10 } },
  );
  assert.deepEqual(result.output, { headline: 'Daily brief' });
  assert.equal(result.workflowRunId, 'run');
  assert.equal(result.totalTokens, 120);
});

test('rejects failed or unstructured Dify workflow output', async () => {
  const client = createDifyWorkflowClient({
    env: {
      DIFY_CONTENT_API_KEY: 'workflow-secret',
    },
    fetchImpl: async () => new Response(JSON.stringify({
      workflow_run_id: 'run',
      data: {
        status: 'succeeded',
        outputs: { result: 'not-json' },
      },
    })),
  });
  await assert.rejects(
    client.run({ payload: {}, user: 'user' }),
    (error) => (
      error instanceof DifyRequestError
      && error.code === 'invalid_dify_workflow_output'
    ),
  );
});
