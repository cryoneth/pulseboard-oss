import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createDailyCsv } from './presentation.js';
import { FixedWindowRateLimiter, isStrongSecret, parseDiscordIds } from './security.js';
import {
  calculateCustomMetrics,
  calculateInternalBenchmarks,
  calculateLinearForecast,
  evaluateAlertRules,
  resolveTimeRange,
} from './dashboard-analytics.js';
import {
  buildDifyDashboardContext,
  createDifyClient,
  DifyRequestError,
  opaqueDifyUser,
} from './dify.js';
import {
  audienceCsvFromExport,
  audienceExport,
  kpiMembersCsv,
  membersCsv,
  renderAgent,
  renderAudiences,
  renderBoards,
  renderContent,
  renderControls,
  renderEngagement,
  renderExplore,
  renderKpis,
  renderMember,
  renderMembers,
  renderOverview,
  renderSql,
} from './dashboard-ui.js';

function tokenHash(value) {
  return createHash('sha256').update(String(value)).digest();
}

function secretsMatch(supplied, expected) {
  return timingSafeEqual(tokenHash(supplied), tokenHash(expected));
}

function cookies(request) {
  const result = {};
  for (const item of (request.headers.cookie ?? '').split(';')) {
    const separator = item.indexOf('=');
    if (separator < 1) continue;
    try {
      result[decodeURIComponent(item.slice(0, separator).trim())] =
        decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      // Ignore malformed cookies instead of failing the request.
    }
  }
  return result;
}

function bearerToken(request) {
  const match = request.headers.authorization?.match(/^Bearer\s+(.+)$/i);
  return match?.[1];
}

function authorized(request, expectedToken, sessions) {
  const bearer = bearerToken(request);
  if (bearer && secretsMatch(bearer, expectedToken)) return true;
  const sessionId = cookies(request).stats_dashboard_session;
  const session = sessionId ? sessions.get(sessionId) : null;
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return false;
  }
  return true;
}

function dashboardPrincipal(request, expectedToken) {
  const sessionId = cookies(request).stats_dashboard_session;
  return sessionId
    ? `dashboard-session:${sessionId}`
    : `dashboard-bearer:${tokenHash(expectedToken).toString('hex')}`;
}

function difyScopeForRequest(request, expectedToken, guildId) {
  return opaqueDifyUser(
    `${dashboardPrincipal(request, expectedToken)}:guild:${guildId}`,
  );
}

function clientAddress(request) {
  return request.socket.remoteAddress ?? 'unknown';
}

function sameOrigin(request) {
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite === 'same-origin') return true;
  if (fetchSite === 'cross-site') return false;
  const origin = request.headers.origin;
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host === request.headers.host) return true;
      const requestUrl = new URL(`${originUrl.protocol}//${request.headers.host}`);
      const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
      return (
        loopback.has(originUrl.hostname)
        && loopback.has(requestUrl.hostname)
        && originUrl.port === requestUrl.port
      );
    } catch {
      return false;
    }
  }
  return request.headers['sec-fetch-site'] === 'same-origin';
}

function secureHeaders(type = 'text/html; charset=utf-8', headers = {}) {
  return {
    'content-type': type,
    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' https://cdn.discordapp.com data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'no-store',
    ...headers,
  };
}

function send(response, status, body, type = 'text/html; charset=utf-8', headers = {}) {
  response.writeHead(status, secureHeaders(type, headers));
  response.end(body);
}

function injectDevReload(html, revision) {
  if (!html.includes('</body>')) return html;
  const script = `<script>
  (() => {
    const currentRevision = ${JSON.stringify(revision)};
    let reloading = false;
    setInterval(async () => {
      if (reloading) return;
      try {
        const response = await fetch('/__dev/revision', { cache: 'no-store' });
        if (!response.ok) return;
        const nextRevision = (await response.text()).trim();
        if (nextRevision && nextRevision !== currentRevision) {
          reloading = true;
          location.reload();
        }
      } catch {}
    }, 1000);
  })();
  </script>`;
  return html.replace('</body>', `${script}</body>`);
}

const DIFY_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ALLOWED_DIFY_EVENTS = new Set([
  'agent_message',
  'message',
  'message_end',
  'workflow_finished',
  'error',
]);

function safeDifyEvent(value) {
  if (!value || typeof value !== 'object' || !ALLOWED_DIFY_EVENTS.has(value.event)) {
    return null;
  }
  const event = { event: value.event };
  if (DIFY_ID.test(value.task_id ?? '')) event.task_id = value.task_id;
  if (DIFY_ID.test(value.conversation_id ?? '')) {
    event.conversation_id = value.conversation_id;
  }
  if (['agent_message', 'message'].includes(value.event)) {
    event.answer = String(value.answer ?? '').slice(0, 1_000_000);
  } else if (value.event === 'error') {
    event.code = 'dify_stream_error';
    event.message = 'Dify ended the response with an error.';
  } else if (value.event === 'workflow_finished') {
    const status = value.data?.status === 'failed' ? 'failed' : 'succeeded';
    event.data = {
      status,
      ...(status === 'failed'
        ? { error: 'The Dify workflow failed.' }
        : {}),
    };
  }
  return event;
}

async function writeWithBackpressure(response, value, signal) {
  if (signal?.aborted || response.destroyed || response.writableEnded) return false;
  if (response.write(value) !== false || typeof response.once !== 'function') {
    return true;
  }
  try {
    await once(response, 'drain', { signal });
    return !signal?.aborted;
  } catch {
    return false;
  }
}

async function relayEventStream(response, upstream, {
  signal,
  onEvent = () => {},
} = {}) {
  response.writeHead(200, secureHeaders('text/event-stream; charset=utf-8', {
    'cache-control': 'no-cache, no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  }));
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const cancelUpstream = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', cancelUpstream, { once: true });
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 1_000_000) {
        throw new Error('Dify sent an oversized event.');
      }
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          throw new Error('Dify sent malformed event data.');
        }
        const event = safeDifyEvent(parsed);
        if (!event) continue;
        onEvent(event);
        if (!await writeWithBackpressure(
          response,
          `data: ${JSON.stringify(event)}\n\n`,
          signal,
        )) return;
      }
    }
  } catch {
    if (!signal?.aborted && !response.destroyed && !response.writableEnded) {
      await writeWithBackpressure(response, `data: ${JSON.stringify({
        event: 'error',
        code: 'dify_stream_interrupted',
        message: 'The Dify response stream was interrupted.',
      })}\n\n`, signal);
    }
  } finally {
    signal?.removeEventListener('abort', cancelUpstream);
    try {
      await reader.cancel();
    } catch {
      // The upstream body may already be closed or aborted.
    }
    reader.releaseLock();
    if (!response.destroyed && !response.writableEnded) response.end();
  }
}

function loginPage(error = '') {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#172b3b">
<title>Sign in · Pulseboard</title>
<style>
:root{color-scheme:light;--ink:#152a3a;--muted:#667887;--line:#d9e1e7;--primary:#52738b;--primary-dark:#3b5b72;--primary-soft:#e4edf3}
*{box-sizing:border-box}
body{margin:0;background:#eef2f5;color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.page{min-height:100vh;display:grid;grid-template-columns:minmax(360px,.9fr) minmax(480px,1.1fr)}
.intro{display:flex;flex-direction:column;justify-content:space-between;padding:42px;background:#172b3b;color:#fff}
.brand{font-size:18px;font-weight:760;letter-spacing:-.01em}
.introcopy{max-width:520px}
.eyebrow{color:#9eb2c1;font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase}
.intro h1{font-size:38px;line-height:1.15;letter-spacing:-.035em;margin:12px 0 16px}
.intro p{max-width:470px;color:#b2c1cc;font-size:15px}
.trust{display:flex;gap:18px;flex-wrap:wrap;color:#8fa4b4;font-size:11px}
.trust span{display:flex;align-items:center;gap:7px}
.dot{width:7px;height:7px;border-radius:50%;background:#73a395;box-shadow:0 0 0 4px #73a3951f}
.auth{display:grid;place-items:center;padding:40px}
.card{width:min(430px,100%);background:#f9fbfc;border:1px solid var(--line);border-radius:14px;padding:34px;box-shadow:0 1px 2px #19304308,0 20px 48px #19304312}
.card h2{font-size:24px;letter-spacing:-.025em;margin:0 0 7px}
.card>p{margin:0 0 24px;color:var(--muted)}
label{display:block;margin-bottom:7px;color:#435b6c;font-size:12px;font-weight:650}
input,button{box-sizing:border-box;width:100%;min-height:44px;border-radius:8px;font:inherit}
input{border:1px solid #c5d0d9;background:#fff;color:var(--ink);padding:10px 12px}
input:focus{outline:0;border-color:var(--primary);box-shadow:0 0 0 3px #52738b24}
button{border:1px solid var(--primary);background:var(--primary);color:#fff;font-weight:700;margin-top:14px;cursor:pointer;box-shadow:0 1px 2px #19304314}
button:hover{background:var(--primary-dark)}
.error{padding:10px 12px!important;margin:0 0 16px!important;border:1px solid #fecdca;border-radius:8px;background:#fff1f0;color:#b42318!important;font-size:12px}
.foot{margin-top:18px!important;color:#8d9ba7!important;font-size:11px!important;text-align:center}
@media(max-width:820px){.page{grid-template-columns:1fr}.intro{min-height:280px;padding:28px}.intro h1{font-size:30px}.trust{margin-top:32px}.auth{padding:28px 18px}.card{padding:26px}}
@media(max-width:500px){.intro{min-height:220px}.introcopy p,.trust{display:none}.intro h1{font-size:27px;margin-bottom:0}}
</style>
</head>
<body>
<main class="page">
<section class="intro">
<div class="brand">Pulseboard</div>
<div class="introcopy"><div class="eyebrow">Community intelligence</div><h1>Turn activity into decisions.</h1><p>Understand engagement, activation, retention, and community health from one private analytics workspace.</p></div>
<div class="trust"><span><i class="dot"></i>Private by default</span><span>Message content never stored</span><span>Self-hosted analytics</span></div>
</section>
<section class="auth"><div class="card"><h2>Welcome back</h2><p>Enter the private token stored on the bot host to open your analytics workspace.</p>${error ? `<p class="error">${error}</p>` : ''}<form method="post" action="/login"><label for="token">Dashboard token</label><input id="token" type="password" name="token" placeholder="Enter your private token" autocomplete="current-password" required><button>Open dashboard</button></form><p class="foot">Your token is sent only to your Pulseboard host, never through Discord.</p></div></section>
</main>
</body>
</html>`;
}

async function readBody(request, limit = 65_536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('Request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function createSession(sessions) {
  const id = randomBytes(32).toString('base64url');
  sessions.set(id, { expiresAt: Date.now() + 8 * 60 * 60_000 });
  return id;
}

function setLoginCookie(response, sessionId) {
  return send(response, 303, '', 'text/plain', {
    location: '/',
    'set-cookie': `stats_dashboard_session=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${process.env.DASHBOARD_SECURE_COOKIE === 'true' ? '; Secure' : ''}`,
  });
}

function clearLoginCookie(response) {
  return send(response, 303, '', 'text/plain', {
    location: '/login',
    'set-cookie': 'stats_dashboard_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
  });
}

function dashboardClient(client) {
  const allowedGuilds = parseDiscordIds(process.env.DASHBOARD_GUILD_IDS);
  if (!allowedGuilds.size) return client;
  return {
    guilds: {
      cache: new Map(
        [...client.guilds.cache].filter(([guildId]) => allowedGuilds.has(guildId)),
      ),
    },
  };
}

async function handleAction(params, client, store) {
  const guild = client.guilds.cache.get(params.get('guild'));
  if (!guild) throw new Error('Server not found.');
  const settings = store.getSettings(guild.id);
  const action = params.get('action');
  let targetType = null;
  let targetId = null;

  if (action === 'lookback') {
    const lookback = Math.max(1, Math.min(365, Number(params.get('lookback')) || 7));
    await store.updateSettings(guild.id, { lookback });
    targetType = 'setting';
    targetId = 'lookback';
  } else if (action === 'engagement_settings') {
    const announcementChannelIds = params.getAll('announcementChannelIds')
      .filter((channelId) => guild.channels.cache.has(channelId));
    await store.updateSettings(guild.id, {
      engagement: {
        announcementChannelIds,
        trackScheduledEvents: params.getAll('trackScheduledEvents').includes('1'),
      },
    });
    targetType = 'setting';
    targetId = 'engagement';
  } else if (action === 'filter_add' || action === 'filter_remove') {
    const keys = { channel: 'excludedChannels', member: 'excludedMembers', role: 'excludedRoles' };
    const kind = params.get('kind');
    const key = keys[kind];
    if (!key) throw new Error('Invalid filter type.');
    targetId = String(params.get('id') ?? '');
    if (!/^\d{17,20}$/.test(targetId)) throw new Error('Invalid Discord ID.');
    targetType = kind;
    const values = new Set(settings[key]);
    if (action === 'filter_add') values.add(targetId);
    else values.delete(targetId);
    await store.updateSettings(guild.id, { [key]: [...values] });
  } else if (action === 'statrole_set') {
    const roleId = params.get('roleId');
    if (!guild.roles.cache.has(roleId)) throw new Error('Role not found.');
    const role = guild.roles.cache.get(roleId);
    if (role.editable === false) throw new Error('The bot cannot manage that role.');
    const metric = params.get('metric') === 'voice' ? 'voice' : 'messages';
    const threshold = Math.max(1, Number(params.get('threshold')) || 1);
    const days = Math.max(1, Math.min(365, Number(params.get('days')) || settings.lookback));
    const statroles = settings.statroles.filter((rule) => rule.roleId !== roleId);
    statroles.push({ roleId, metric, threshold, days });
    await store.updateSettings(guild.id, { statroles });
    targetType = 'role';
    targetId = roleId;
  } else if (action === 'statrole_remove') {
    targetType = 'role';
    targetId = params.get('roleId');
    await store.updateSettings(guild.id, {
      statroles: settings.statroles.filter((rule) => rule.roleId !== targetId),
    });
  } else if (action === 'counter_set') {
    const channelId = params.get('channelId');
    if (!guild.channels.cache.has(channelId)) throw new Error('Channel not found.');
    const channel = guild.channels.cache.get(channelId);
    if (channel.manageable === false) throw new Error('The bot cannot manage that channel.');
    const template = String(params.get('template') ?? '').trim().slice(0, 100);
    if (!template) throw new Error('Enter a counter template.');
    const counters = settings.counters.filter((counter) => counter.channelId !== channelId);
    counters.push({ channelId, template });
    await store.updateSettings(guild.id, { counters });
    targetType = 'channel';
    targetId = channelId;
  } else if (action === 'counter_remove') {
    targetType = 'channel';
    targetId = params.get('channelId');
    await store.updateSettings(guild.id, {
      counters: settings.counters.filter((counter) => counter.channelId !== targetId),
    });
  } else if (action === 'kpi_settings') {
    const fields = [
      'activationWindowDays',
      'meaningfulMinActiveDays',
      'meaningfulMinMessages',
      'meaningfulMinVoiceMinutes',
      'activeWindowDays',
      'atRiskAfterDays',
      'churnedAfterDays',
      'alertDropPercent',
    ];
    const kpis = Object.fromEntries(
      fields.map((field) => [field, Number(params.get(field))]),
    );
    await store.updateSettings(guild.id, { kpis });
    targetType = 'setting';
    targetId = 'kpis';
  } else if (action === 'analytics_defaults') {
    const onboardingRoleId = String(params.get('onboardingRoleId') ?? '');
    const alertChannelId = String(params.get('alertChannelId') ?? '');
    if (onboardingRoleId && !guild.roles.cache.has(onboardingRoleId)) {
      throw new Error('Onboarding role not found.');
    }
    if (alertChannelId && !guild.channels.cache.has(alertChannelId)) {
      throw new Error('Alert channel not found.');
    }
    await store.updateSettings(guild.id, {
      analytics: {
        ...settings.analytics,
        forecastDays: Number(params.get('forecastDays')),
        benchmarkDays: Number(params.get('benchmarkDays')),
        onboardingRoleId,
        alertChannelId,
        alertCooldownHours: Number(params.get('alertCooldownHours')),
      },
    });
    targetType = 'setting';
    targetId = 'analytics';
  } else if (action === 'custom_metric_upsert') {
    const id = String(params.get('id') ?? '');
    const customMetrics = settings.analytics.customMetrics
      .filter((item) => item.id !== id);
    customMetrics.push({
      id,
      name: params.get('name'),
      source: params.get('source'),
      operation: params.get('operation'),
      denominator: params.get('denominator'),
      decimals: Number(params.get('decimals')),
    });
    await store.updateSettings(guild.id, {
      analytics: { ...settings.analytics, customMetrics },
    });
    targetType = 'custom_metric';
    targetId = id;
  } else if (action === 'custom_metric_remove') {
    targetType = 'custom_metric';
    targetId = String(params.get('id') ?? '');
    await store.updateSettings(guild.id, {
      analytics: {
        ...settings.analytics,
        customMetrics: settings.analytics.customMetrics
          .filter((item) => item.id !== targetId),
      },
    });
  } else if (action === 'custom_event_upsert') {
    const id = String(params.get('id') ?? '');
    const channelId = String(params.get('channelId') ?? '');
    const roleId = String(params.get('roleId') ?? '');
    if (channelId && !guild.channels.cache.has(channelId)) throw new Error('Channel not found.');
    if (roleId && !guild.roles.cache.has(roleId)) throw new Error('Role not found.');
    const customEvents = settings.analytics.customEvents.filter((item) => item.id !== id);
    customEvents.push({
      id,
      name: params.get('name'),
      type: params.get('type'),
      channelId,
      roleId,
    });
    await store.updateSettings(guild.id, {
      analytics: { ...settings.analytics, customEvents },
    });
    targetType = 'custom_event';
    targetId = id;
  } else if (action === 'custom_event_remove') {
    targetType = 'custom_event';
    targetId = String(params.get('id') ?? '');
    await store.updateSettings(guild.id, {
      analytics: {
        ...settings.analytics,
        customEvents: settings.analytics.customEvents
          .filter((item) => item.id !== targetId),
      },
    });
  } else if (action === 'alert_rule_upsert') {
    const id = String(params.get('id') ?? '');
    const alertRules = settings.analytics.alertRules.filter((item) => item.id !== id);
    alertRules.push({
      id,
      name: params.get('name'),
      metric: params.get('metric'),
      operator: params.get('operator'),
      threshold: Number(params.get('threshold')),
      enabled: params.getAll('enabled').includes('1'),
    });
    await store.updateSettings(guild.id, {
      analytics: { ...settings.analytics, alertRules },
    });
    targetType = 'alert_rule';
    targetId = id;
  } else if (action === 'alert_rule_remove') {
    targetType = 'alert_rule';
    targetId = String(params.get('id') ?? '');
    await store.updateSettings(guild.id, {
      analytics: {
        ...settings.analytics,
        alertRules: settings.analytics.alertRules
          .filter((item) => item.id !== targetId),
      },
    });
  } else if (action === 'dashboard_save') {
    const id = String(params.get('id') ?? '');
    let widgets;
    try {
      widgets = JSON.parse(String(params.get('widgets') ?? '[]'));
    } catch {
      throw new Error('Invalid dashboard widget configuration.');
    }
    if (!Array.isArray(widgets)) throw new Error('Invalid dashboard widgets.');
    const dashboards = settings.analytics.dashboards.filter((item) => item.id !== id);
    dashboards.push({
      id,
      name: params.get('name'),
      description: params.get('description'),
      widgets,
    });
    await store.updateSettings(guild.id, {
      analytics: { ...settings.analytics, dashboards },
    });
    targetType = 'dashboard';
    targetId = id;
  } else if (action === 'dashboard_remove') {
    targetType = 'dashboard';
    targetId = String(params.get('id') ?? '');
    await store.updateSettings(guild.id, {
      analytics: {
        ...settings.analytics,
        dashboards: settings.analytics.dashboards.filter((item) => item.id !== targetId),
      },
    });
  } else if (action === 'topic_upsert') {
    const key = String(params.get('key') ?? '');
    const label = String(params.get('label') ?? '');
    const terms = String(params.get('terms') ?? '')
      .split(/[\n,]+/)
      .map((term) => term.trim())
      .filter(Boolean);
    const topic = await store.upsertTopicDefinition(guild.id, {
      key,
      label,
      terms,
    });
    targetType = 'topic';
    targetId = topic.key;
  } else if (action === 'topic_toggle') {
    targetType = 'topic';
    targetId = String(params.get('key') ?? '');
    await store.setTopicDefinitionEnabled(
      guild.id,
      targetId,
      params.get('enabled') === '1',
    );
  } else {
    throw new Error('Unsupported action.');
  }

  await store.recordAuditEvent?.({
    guildId: guild.id,
    actorId: 'dashboard-session',
    action: `dashboard.${action}`,
    targetType,
    targetId,
  });
  const returnView = ['controls', 'kpis', 'content', 'boards', 'explore'].includes(
    params.get('returnView'),
  )
    ? params.get('returnView')
    : 'controls';
  const anchor = /^[a-z0-9_-]{1,40}$/i.test(params.get('returnAnchor') ?? '')
    ? params.get('returnAnchor')
    : '';
  return { guildId: guild.id, view: returnView, anchor };
}

export function renderDashboardPage(client, store, selectedGuildId, days) {
  return renderOverview(client, store, selectedGuildId, days);
}

function boardExport(store, guild, board, range, analytics) {
  const summary = store.summary(guild.id, range.days, range.now);
  const report = store.kpiReport(guild.id, range.days, range.now);
  const series = store.dailySeries(guild.id, range.days, range.now).map((day) => ({
    date: day.date,
    messages: day.messages,
    joins: day.joins,
    leaves: day.leaves,
    voiceSeconds: day.voiceSeconds,
    memberCount: day.memberCount,
  }));
  const customMetrics = calculateCustomMetrics(analytics.customMetrics, {
    summary,
    report,
    memberCount: guild.memberCount,
    days: range.days,
  });
  const customEvents = analytics.customEvents.map((definition) => {
    const eventSeries = store.customEventSeries(
      guild.id,
      definition,
      range.days,
      range.now,
    );
    return {
      ...definition,
      total: eventSeries.reduce((total, point) => total + point.value, 0),
      series: eventSeries,
    };
  });
  const history = store.dailySeries(
    guild.id,
    Math.max(range.days, analytics.benchmarkDays),
    range.now,
  );
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    guild: { name: guild.name },
    dashboard: board,
    period: { start: range.start, end: range.end, days: range.days },
    summary: {
      messages: summary.messages,
      joins: summary.joins,
      leaves: summary.leaves,
      voiceSeconds: summary.voiceSeconds,
      memberCount: summary.memberCount,
    },
    kpis: report,
    daily: series,
    customMetrics,
    customEvents,
    forecast: calculateLinearForecast(history, {
      metric: 'messages',
      days: analytics.forecastDays,
    }),
    benchmarks: calculateInternalBenchmarks(history, 'messages', 7),
    alerts: evaluateAlertRules(analytics.alertRules, {
      summary,
      report,
      memberCount: guild.memberCount,
    }),
  };
}

function boardCsv(value) {
  const d7 = value.kpis.retention.find((item) => item.day === 7);
  const rows = [
    ['section', 'metric', 'value'],
    ['summary', 'messages', value.summary.messages],
    ['summary', 'voice_minutes', value.summary.voiceSeconds / 60],
    ['summary', 'joins', value.summary.joins],
    ['summary', 'leaves', value.summary.leaves],
    ['kpi', 'active_members', value.kpis.engagement.activeMembers],
    ['kpi', 'meaningfully_engaged', value.kpis.engagement.meaningfulMembers],
    ['kpi', 'activation_rate', value.kpis.activation.rate],
    ['kpi', 'd7_retention_rate', d7?.rate ?? ''],
    ['kpi', 'at_risk_members', value.kpis.segments.atRisk],
    ...value.customMetrics.map((metric) => ['custom_metric', metric.name, metric.value ?? '']),
    ...value.customEvents.map((event) => ['custom_event', event.name, event.total]),
  ];
  const cell = (item) => {
    const original = String(item ?? '');
    const safe = /^[=+\-@]/.test(original) ? `'${original}` : original;
    return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}

export function createDashboardRequestHandler({
  client,
  store,
  token,
  difyClient = createDifyClient(),
  contentIntelligence = null,
  devMode = process.env.PULSEBOARD_DEV === 'true',
}) {
  const visibleClient = dashboardClient(client);
  const sessions = new Map();
  const loginLimiter = new FixedWindowRateLimiter({ limit: 5, windowMs: 15 * 60_000 });
  const requestLimiter = new FixedWindowRateLimiter({ limit: 240, windowMs: 60_000 });
  const sqlLimiter = new FixedWindowRateLimiter({ limit: 10, windowMs: 60_000 });
  const agentLimiter = new FixedWindowRateLimiter({ limit: 12, windowMs: 60_000 });
  const agentStopLimiter = new FixedWindowRateLimiter({ limit: 20, windowMs: 60_000 });
  const reviewLimiter = new FixedWindowRateLimiter({ limit: 30, windowMs: 60_000 });
  const activeAgentStreams = new Map();
  const conversationOwners = new Map();
  const activeTaskOwners = new Map();
  const sqlEnabled = process.env.DASHBOARD_SQL_ENABLED === 'true';
  const devRevision = `${Date.now()}-${process.pid}-${randomBytes(6).toString('hex')}`;

  const rememberConversation = (conversationId, scope) => {
    if (!DIFY_ID.test(conversationId ?? '')) return;
    if (conversationOwners.size >= 5_000) {
      conversationOwners.delete(conversationOwners.keys().next().value);
    }
    conversationOwners.set(conversationId, scope);
  };

  const releaseAgentStream = (scope) => {
    const current = activeAgentStreams.get(scope) ?? 0;
    if (current <= 1) activeAgentStreams.delete(scope);
    else activeAgentStreams.set(scope, current - 1);
  };

  const handler = async (request, response) => {
    try {
      const address = clientAddress(request);
      const requestRate = requestLimiter.hit(address);
      if (!requestRate.allowed) {
        return send(response, 429, 'Too many requests', 'text/plain', {
          'retry-after': String(Math.max(1, Math.ceil(requestRate.retryAfterMs / 1000))),
        });
      }

      const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);

      if (url.pathname === '/login' && request.method === 'GET') {
        if (authorized(request, token, sessions)) {
          return send(response, 303, '', 'text/plain', { location: '/' });
        }
        return send(response, 200, loginPage());
      }

      if (url.pathname === '/login' && request.method === 'POST') {
        const rate = loginLimiter.hit(address);
        if (!rate.allowed) {
          return send(response, 429, loginPage('Too many attempts. Try again later.'), 'text/html; charset=utf-8', {
            'retry-after': String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))),
          });
        }
        const supplied = new URLSearchParams(await readBody(request)).get('token') ?? '';
        if (!secretsMatch(supplied, token)) return send(response, 401, loginPage('Invalid token.'));
        loginLimiter.reset(address);
        return setLoginCookie(response, createSession(sessions));
      }

      if (!authorized(request, token, sessions)) return send(response, 401, loginPage());

      if (devMode && url.pathname === '/__dev/revision' && request.method === 'GET') {
        return send(response, 200, devRevision, 'text/plain; charset=utf-8');
      }

      const bearerAuthenticated = Boolean(
        bearerToken(request) && secretsMatch(bearerToken(request), token),
      );
      if (request.method === 'POST' && !bearerAuthenticated && !sameOrigin(request)) {
        return send(response, 403, 'Invalid request origin', 'text/plain');
      }

      if (url.pathname === '/logout' && request.method === 'POST') {
        const sessionId = cookies(request).stats_dashboard_session;
        if (sessionId) sessions.delete(sessionId);
        return clearLoginCookie(response);
      }

      const memberReviewMatch = url.pathname.match(
        /^\/api\/guild\/(\d+)\/member\/([^/]+)\/review-evidence$/,
      );
      if (memberReviewMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(memberReviewMatch[1]);
        if (!guild) {
          return send(
            response,
            404,
            JSON.stringify({ error: 'Server not found' }),
            'application/json',
          );
        }
        if (!bearerAuthenticated && request.headers['x-pulseboard-request'] !== '1') {
          return send(
            response,
            403,
            JSON.stringify({ error: 'Invalid review request.' }),
            'application/json',
          );
        }
        const rate = reviewLimiter.hit(address);
        if (!rate.allowed) {
          return send(
            response,
            429,
            JSON.stringify({ error: 'Review request rate limit reached.' }),
            'application/json',
          );
        }
        const userId = decodeURIComponent(memberReviewMatch[2]);
        if (!store.getMemberProfile?.(guild.id, userId)) {
          return send(
            response,
            404,
            JSON.stringify({ error: 'Member not found' }),
            'application/json',
          );
        }
        const payload = contentIntelligence?.getMemberReviewEvidence?.(
          guild.id,
          userId,
        ) ?? {
          enabled: false,
          retentionHours: 0,
          items: [],
        };
        const topicLabels = new Map(
          (store.listTopicDefinitions?.(guild.id, { includeDisabled: true }) ?? [])
            .map((topic) => [topic.key, topic.label]),
        );
        const result = {
          ...payload,
          items: payload.items.map((item) => ({
            ...item,
            channelName: guild.channels.cache.get(item.channelId)?.name ?? 'Unknown channel',
            topicLabels: item.topics.map((topic) => topicLabels.get(topic) ?? topic),
          })),
        };
        await store.recordAuditEvent?.({
          guildId: guild.id,
          actorId: bearerAuthenticated ? 'dashboard-bearer' : 'dashboard-session',
          action: 'dashboard.member_content_review',
          targetType: 'member',
          targetId: userId,
          details: { evidenceCount: result.items.length },
        });
        return send(response, 200, JSON.stringify(result), 'application/json');
      }

      if (url.pathname === '/action' && request.method === 'POST') {
        const result = await handleAction(
          new URLSearchParams(await readBody(request)),
          visibleClient,
          store,
        );
        return send(response, 303, '', 'text/plain', {
          location: `/?guild=${result.guildId}&view=${result.view}${result.anchor ? `#${result.anchor}` : ''}`,
        });
      }

      const csvMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/members\.csv$/);
      if (csvMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(csvMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const csv = membersCsv(guild, store, url.searchParams);
        return send(response, 200, csv, 'text/csv; charset=utf-8', {
          'content-disposition': `attachment; filename="pulseboard-members-${guild.id}.csv"`,
        });
      }

      const audienceMatch = url.pathname.match(
        /^\/api\/guild\/(\d+)\/audience\.(csv|json)$/,
      );
      if (audienceMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(audienceMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const exported = audienceExport(guild, store, url.searchParams);
        const comparison = exported.criteria.goal.periods === 'compare';
        await store.recordAuditEvent?.({
          guildId: guild.id,
          actorId: bearerAuthenticated ? 'dashboard-bearer' : 'dashboard-session',
          action: 'dashboard.audience_export',
          targetType: 'guild',
          targetId: guild.id,
          details: {
            format: audienceMatch[2],
            totalMatches: exported.totalMatches,
            exportedMembers: exported.exportedMembers,
            goal: exported.criteria.goal.key,
            ...(comparison
              ? {
                periodA: {
                  from: exported.criteria.periodA.from,
                  to: exported.criteria.periodA.to,
                },
                periodB: {
                  from: exported.criteria.periodB.from,
                  to: exported.criteria.periodB.to,
                },
              }
              : {
                period: {
                  from: exported.criteria.period.from,
                  to: exported.criteria.period.to,
                },
              }),
          },
        });
        const filename = comparison
          ? [
            'pulseboard-audience',
            exported.criteria.periodA.from,
            exported.criteria.periodA.to,
            'vs',
            exported.criteria.periodB.from,
            exported.criteria.periodB.to,
          ].join('-')
          : [
            'pulseboard-audience',
            exported.criteria.goal.key,
            exported.criteria.period.from,
            exported.criteria.period.to,
          ].join('-');
        if (audienceMatch[2] === 'json') {
          return send(
            response,
            200,
            JSON.stringify(exported, null, 2),
            'application/json',
            {
              'content-disposition': `attachment; filename="${filename}.json"`,
            },
          );
        }
        return send(
          response,
          200,
          audienceCsvFromExport(exported),
          'text/csv; charset=utf-8',
          {
            'content-disposition': `attachment; filename="${filename}.csv"`,
          },
        );
      }

      const statsMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/stats\.(csv|json)$/);
      if (statsMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(statsMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const range = resolveTimeRange(url.searchParams, 7);
        const exported = store.exportGuild(guild.id, range.days, range.now);
        if (statsMatch[2] === 'json') {
          return send(response, 200, JSON.stringify(exported, null, 2), 'application/json', {
            'content-disposition': `attachment; filename="pulseboard-stats-${range.start}-${range.end}.json"`,
          });
        }
        return send(response, 200, createDailyCsv(exported.daily), 'text/csv; charset=utf-8', {
          'content-disposition': `attachment; filename="pulseboard-stats-${range.start}-${range.end}.csv"`,
        });
      }

      const kpiMembersMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/kpi-members\.csv$/);
      if (kpiMembersMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(kpiMembersMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const allowedSegments = new Set(['active', 'atRisk', 'dormant', 'churned', 'neverActivated']);
        const segment = allowedSegments.has(url.searchParams.get('segment'))
          ? url.searchParams.get('segment')
          : 'atRisk';
        return send(response, 200, kpiMembersCsv(guild, store, segment), 'text/csv; charset=utf-8', {
          'content-disposition': `attachment; filename="pulseboard-${segment}-members.csv"`,
        });
      }

      const kpisMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/kpis\.json$/);
      if (kpisMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(kpisMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const range = resolveTimeRange(url.searchParams, 30);
        return send(
          response,
          200,
          JSON.stringify(store.kpiReport(guild.id, range.days, range.now), null, 2),
          'application/json',
          {
            'content-disposition': `attachment; filename="pulseboard-kpis-${range.start}-${range.end}.json"`,
          },
        );
      }

      const contentMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/content\.json$/);
      if (contentMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(contentMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const range = resolveTimeRange(url.searchParams, 7);
        return send(
          response,
          200,
          JSON.stringify({
            report: store.contentReport(guild.id, range.days, range.now),
            dailySummaries: store.listDailyContentSummaries(guild.id, range.days),
            weeklySummaries: store.listWeeklyContentSummaries(guild.id, 12),
          }, null, 2),
          'application/json',
          {
            'content-disposition': `attachment; filename="pulseboard-content-${range.start}-${range.end}.json"`,
          },
        );
      }

      const engagementMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/engagement\.json$/);
      if (engagementMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(engagementMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const range = resolveTimeRange(url.searchParams, 30);
        return send(
          response,
          200,
          JSON.stringify(store.engagementReport(guild.id, range.days, range.now), null, 2),
          'application/json',
          {
            'content-disposition': `attachment; filename="pulseboard-engagement-${range.start}-${range.end}.json"`,
          },
        );
      }

      const boardMatch = url.pathname.match(
        /^\/api\/guild\/(\d+)\/board\/([a-z0-9_-]{1,48})\.(json|csv)$/,
      );
      if (boardMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(boardMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const analytics = store.getSettings(guild.id).analytics;
        const board = analytics.dashboards.find((item) => item.id === boardMatch[2]);
        if (!board) return send(response, 404, 'Dashboard not found', 'text/plain');
        const range = resolveTimeRange(url.searchParams, 30);
        const exported = boardExport(store, guild, board, range, analytics);
        if (boardMatch[3] === 'csv') {
          return send(
            response,
            200,
            boardCsv(exported),
            'text/csv; charset=utf-8',
            {
              'content-disposition': `attachment; filename="pulseboard-${board.id}-${range.start}-${range.end}.csv"`,
            },
          );
        }
        return send(
          response,
          200,
          JSON.stringify(exported, null, 2),
          'application/json',
          {
            'content-disposition': `attachment; filename="pulseboard-${board.id}-${range.start}-${range.end}.json"`,
          },
        );
      }

      const weeklyListMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/weekly\.json$/);
      if (weeklyListMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(weeklyListMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        return send(
          response,
          200,
          JSON.stringify(store.listWeeklySnapshots(guild.id, 52), null, 2),
          'application/json',
        );
      }

      const dailyKpiListMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/daily-kpis\.json$/);
      if (dailyKpiListMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(dailyKpiListMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const limit = Math.max(1, Math.min(365, Number(url.searchParams.get('limit')) || 90));
        return send(
          response,
          200,
          JSON.stringify(store.listDailySnapshots(guild.id, limit), null, 2),
          'application/json',
        );
      }

      const dailyKpiMatch = url.pathname.match(
        /^\/api\/guild\/(\d+)\/daily-kpis\/(\d{4}-\d{2}-\d{2})\.json$/,
      );
      if (dailyKpiMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(dailyKpiMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const snapshot = store.getDailySnapshot(guild.id, dailyKpiMatch[2]);
        if (!snapshot) return send(response, 404, 'Daily KPI snapshot not found', 'text/plain');
        return send(
          response,
          200,
          JSON.stringify(snapshot, null, 2),
          'application/json',
        );
      }

      const weeklyMatch = url.pathname.match(
        /^\/api\/guild\/(\d+)\/weekly\/(\d{4}-\d{2}-\d{2})\.json$/,
      );
      if (weeklyMatch && request.method === 'GET') {
        const guild = visibleClient.guilds.cache.get(weeklyMatch[1]);
        if (!guild) return send(response, 404, 'Server not found', 'text/plain');
        const snapshot = store.getWeeklySnapshot(guild.id, weeklyMatch[2]);
        if (!snapshot) return send(response, 404, 'Weekly report not found', 'text/plain');
        return send(
          response,
          200,
          JSON.stringify(snapshot, null, 2),
          'application/json',
          {
            'content-disposition': `attachment; filename="pulseboard-week-${snapshot.weekStart}.json"`,
          },
        );
      }

      const agentStopMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/agent\/stop$/);
      if (agentStopMatch && request.method === 'POST') {
        const guild = visibleClient.guilds.cache.get(agentStopMatch[1]);
        if (!guild) {
          return send(
            response,
            404,
            JSON.stringify({ error: 'Server not found.' }),
            'application/json',
          );
        }
        if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
          return send(
            response,
            415,
            JSON.stringify({ error: 'Agent requests must use application/json.' }),
            'application/json',
          );
        }
        const scope = difyScopeForRequest(request, token, guild.id);
        const stopRate = agentStopLimiter.hit(scope);
        if (!stopRate.allowed) {
          return send(
            response,
            429,
            JSON.stringify({ error: 'Agent stop rate limit reached.' }),
            'application/json',
          );
        }
        try {
          const body = JSON.parse(await readBody(request, 2_048));
          const taskId = String(body.taskId ?? '');
          if (!DIFY_ID.test(taskId)) {
            return send(
              response,
              400,
              JSON.stringify({ error: 'Invalid Dify task ID.' }),
              'application/json',
            );
          }
          if (activeTaskOwners.get(taskId)?.scope !== scope) {
            return send(
              response,
              404,
              JSON.stringify({ error: 'Active Dify task not found.' }),
              'application/json',
            );
          }
          await store.recordAuditEvent?.({
            guildId: guild.id,
            actorId: scope,
            action: 'dashboard.agent_stop',
            targetType: 'guild',
            targetId: guild.id,
          });
          const result = await difyClient.stopChat({
            taskId,
            user: scope,
          });
          activeTaskOwners.delete(taskId);
          return send(response, 200, JSON.stringify(result), 'application/json');
        } catch (error) {
          const status = error instanceof DifyRequestError ? error.status : 400;
          return send(
            response,
            status,
            JSON.stringify({
              error: error instanceof DifyRequestError
                ? error.message
                : 'Invalid agent stop request.',
              code: error.code,
            }),
            'application/json',
          );
        }
      }

      const agentMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/agent$/);
      if (agentMatch && request.method === 'POST') {
        const guild = visibleClient.guilds.cache.get(agentMatch[1]);
        if (!guild) {
          return send(
            response,
            404,
            JSON.stringify({ error: 'Server not found.' }),
            'application/json',
          );
        }
        if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
          return send(
            response,
            415,
            JSON.stringify({ error: 'Agent requests must use application/json.' }),
            'application/json',
          );
        }
        const rate = agentLimiter.hit(`${address}:${guild.id}`);
        if (!rate.allowed) {
          return send(
            response,
            429,
            JSON.stringify({ error: 'Agent request rate limit reached.' }),
            'application/json',
            {
              'retry-after': String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))),
            },
          );
        }
        const scope = difyScopeForRequest(request, token, guild.id);
        const streamId = randomBytes(12).toString('hex');
        const abortController = new AbortController();
        const abortUpstream = () => abortController.abort();
        request.once?.('aborted', abortUpstream);
        response.once?.('close', abortUpstream);
        let streamAcquired = false;
        try {
          const body = JSON.parse(await readBody(request, 16_384));
          const query = typeof body.query === 'string' ? body.query.trim() : '';
          const conversationId = String(body.conversationId ?? '').trim();
          if (!query || query.length > 4_000) {
            return send(
              response,
              400,
              JSON.stringify({ error: 'Agent query must contain 1–4000 characters.' }),
              'application/json',
            );
          }
          if (
            conversationId
            && !DIFY_ID.test(conversationId)
          ) {
            return send(
              response,
              400,
              JSON.stringify({ error: 'Invalid Dify conversation ID.' }),
              'application/json',
            );
          }
          if (
            conversationId
            && conversationOwners.get(conversationId) !== scope
          ) {
            return send(
              response,
              400,
              JSON.stringify({
                error: 'This Dify conversation does not belong to this dashboard session and server.',
                code: 'invalid_conversation_scope',
              }),
              'application/json',
            );
          }
          const activeStreams = activeAgentStreams.get(scope) ?? 0;
          if (activeStreams >= 2) {
            return send(
              response,
              429,
              JSON.stringify({ error: 'Two agent responses are already active.' }),
              'application/json',
            );
          }
          activeAgentStreams.set(scope, activeStreams + 1);
          streamAcquired = true;
          const days = Math.max(
            1,
            Math.min(
              90,
              Number(url.searchParams.get('days')) || difyClient.contextDays || 30,
            ),
          );
          const context = buildDifyDashboardContext({
            store,
            guild,
            days,
          });
          await store.recordAuditEvent?.({
            guildId: guild.id,
            actorId: scope,
            action: 'dashboard.agent_query',
            targetType: 'guild',
            targetId: guild.id,
            details: {
              days,
              continuedConversation: Boolean(conversationId),
            },
          });
          const upstream = await difyClient.openChatStream({
            query,
            conversationId,
            user: scope,
            context,
            signal: abortController.signal,
          });
          return await relayEventStream(response, upstream, {
            signal: abortController.signal,
            onEvent: (event) => {
              if (event.conversation_id) {
                rememberConversation(event.conversation_id, scope);
              }
              if (event.task_id) activeTaskOwners.set(event.task_id, { scope, streamId });
              if (event.event === 'message_end') {
                for (const [taskId, owner] of activeTaskOwners) {
                  if (owner.streamId === streamId) activeTaskOwners.delete(taskId);
                }
              }
            },
          });
        } catch (error) {
          if (abortController.signal.aborted) return undefined;
          const status = error instanceof DifyRequestError ? error.status : 400;
          return send(
            response,
            status,
            JSON.stringify({
              error: error instanceof DifyRequestError
                ? error.message
                : 'Invalid agent request.',
              code: error.code,
            }),
            'application/json',
          );
        } finally {
          request.removeListener?.('aborted', abortUpstream);
          response.removeListener?.('close', abortUpstream);
          abortController.abort();
          if (streamAcquired) releaseAgentStream(scope);
          for (const [taskId, owner] of activeTaskOwners) {
            if (owner.streamId === streamId) activeTaskOwners.delete(taskId);
          }
        }
      }

      const sqlMatch = url.pathname.match(/^\/api\/guild\/(\d+)\/sql$/);
      if (sqlMatch && request.method === 'POST') {
        if (!sqlEnabled) {
          return send(response, 403, JSON.stringify({ error: 'SQL Lab is disabled.' }), 'application/json');
        }
        if (!visibleClient.guilds.cache.has(sqlMatch[1])) {
          return send(response, 404, JSON.stringify({ error: 'Server not found' }), 'application/json');
        }
        if (!bearerAuthenticated && request.headers['x-pulseboard-request'] !== '1') {
          return send(response, 403, JSON.stringify({ error: 'Invalid SQL request.' }), 'application/json');
        }
        const rate = sqlLimiter.hit(address);
        if (!rate.allowed) {
          return send(response, 429, JSON.stringify({ error: 'SQL query rate limit reached.' }), 'application/json');
        }
        try {
          const body = JSON.parse(await readBody(request));
          const result = store.queryReadOnly(body.sql);
          await store.recordAuditEvent?.({
            guildId: sqlMatch[1],
            actorId: 'dashboard-session',
            action: 'dashboard.sql_query',
            targetType: 'guild',
            targetId: sqlMatch[1],
            details: { returnedRows: result.rows.length, truncated: result.truncated },
          });
          return send(response, 200, JSON.stringify(result), 'application/json');
        } catch (error) {
          return send(response, 400, JSON.stringify({ error: error.message }), 'application/json');
        }
      }

      if (url.pathname !== '/') return send(response, 404, 'Not found', 'text/plain');
      const guildId = url.searchParams.get('guild');
      const view = url.searchParams.get('view') ?? 'overview';
      const defaultDays = view === 'overview' ? 1 : view === 'kpis' ? 30 : 7;
      const days = Math.max(
        1,
        Math.min(365, Number(url.searchParams.get('days')) || defaultDays),
      );
      if (view === 'sql' && !sqlEnabled) {
        return send(response, 403, 'SQL Lab is disabled by default. Set DASHBOARD_SQL_ENABLED=true only when it is explicitly required.', 'text/plain');
      }
      const html = view === 'member'
        ? renderMember(
          visibleClient,
          store,
          guildId,
          url.searchParams.get('member'),
          Math.max(1, Math.min(365, Number(url.searchParams.get('days')) || 30)),
          {
            reviewEnabled: Boolean(contentIntelligence?.reviewReady),
            reviewRetentionHours: contentIntelligence?.reviewRetentionHours ?? 0,
          },
        )
        : view === 'members'
        ? renderMembers(visibleClient, store, guildId, url.searchParams)
        : view === 'audiences'
          ? renderAudiences(visibleClient, store, guildId, url.searchParams)
        : view === 'kpis'
          ? renderKpis(visibleClient, store, guildId, days, url.searchParams)
        : view === 'boards'
          ? renderBoards(visibleClient, store, guildId, url.searchParams)
        : view === 'explore'
          ? renderExplore(visibleClient, store, guildId, url.searchParams)
        : view === 'content'
          ? renderContent(visibleClient, store, guildId, days, url.searchParams)
        : view === 'engagement'
          ? renderEngagement(visibleClient, store, guildId, days, url.searchParams)
        : view === 'agent'
          ? renderAgent(visibleClient, guildId, days, difyClient)
        : view === 'controls'
          ? renderControls(visibleClient, store, guildId)
          : view === 'sql'
            ? renderSql(visibleClient, guildId)
            : renderOverview(visibleClient, store, guildId, days, url.searchParams);
      return send(response, 200, devMode ? injectDevReload(html, devRevision) : html);
    } catch (error) {
      console.error('Dashboard error:', error);
      return send(response, 500, 'Dashboard error', 'text/plain');
    }
  };

  handler.close = () => {
    sessions.clear();
    activeAgentStreams.clear();
    conversationOwners.clear();
    activeTaskOwners.clear();
  };
  return handler;
}

export function startDashboard({
  client,
  store,
  host,
  port,
  token,
  contentIntelligence = null,
}) {
  if (!isStrongSecret(token)) {
    console.warn('Dashboard disabled: set DASHBOARD_TOKEN to a non-placeholder value of at least 32 characters.');
    return null;
  }
  const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
  if (!loopbackHosts.has(host) && process.env.DASHBOARD_ALLOW_REMOTE !== 'true') {
    console.warn('Dashboard disabled: non-loopback binding requires DASHBOARD_ALLOW_REMOTE=true.');
    return null;
  }

  const handler = createDashboardRequestHandler({
    client,
    store,
    token,
    contentIntelligence,
  });
  const server = createServer(handler);
  server.listen(port, host, () => console.log(`Private dashboard listening on http://${host}:${port}`));
  server.on('close', handler.close);
  return server;
}
