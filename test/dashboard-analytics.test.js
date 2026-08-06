import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateCustomMetrics,
  calculateInternalBenchmarks,
  calculateLinearForecast,
  evaluateAlertRules,
  normalizeAnalyticsSettings,
  resolveTimeRange,
} from '../src/dashboard-analytics.js';

const context = {
  days: 7,
  memberCount: 100,
  summary: {
    messages: 70,
    voiceSeconds: 4_200,
    joins: 12,
    leaves: 2,
  },
  report: {
    engagement: { activeMembers: 20, meaningfulMembers: 10 },
    activation: { rate: 50 },
    retention: [{ day: 7, rate: 40 }],
    segments: { atRisk: 4 },
    audience: { wau: 20, mau: 40, wauMauStickiness: 50 },
    comparisons: [{ label: 'Messages', changePercent: -25 }],
  },
};

test('normalizes persisted analytics settings to safe supported values', () => {
  const settings = normalizeAnalyticsSettings({
    forecastDays: 999,
    benchmarkDays: 1,
    alertCooldownHours: 0,
    customMetrics: [{
      id: 'Messages / Active!',
      name: 'Messages per active member',
      source: 'messages',
      operation: 'ratio',
      denominator: 'activeMembers',
      decimals: 3,
    }],
    customEvents: [{
      id: 'first-message',
      name: 'First message',
      type: 'first_messages',
      channelId: 'not-a-discord-id',
    }],
    dashboards: [{
      id: 'Ops Board',
      name: 'Operations',
      widgets: [
        { id: 'messages', size: 'wide' },
        { id: 'unsupported', size: 'small' },
      ],
    }],
  });

  assert.equal(settings.forecastDays, 90);
  assert.equal(settings.benchmarkDays, 7);
  assert.equal(settings.alertCooldownHours, 1);
  assert.equal(settings.customMetrics[0].id, 'messages-active');
  assert.equal(settings.customEvents[0].channelId, '');
  assert.equal(settings.dashboards[0].id, 'ops-board');
  assert.deepEqual(settings.dashboards[0].widgets, [{ id: 'messages', size: 'wide' }]);
});

test('resolves custom historical date ranges with an inclusive day count', () => {
  const range = resolveTimeRange(
    new URLSearchParams('from=2026-07-01&to=2026-07-07'),
    30,
  );

  assert.equal(range.days, 7);
  assert.equal(range.start, '2026-07-01');
  assert.equal(range.end, '2026-07-07');
  assert.equal(range.custom, true);
  assert.equal(range.now.toISOString(), '2026-07-07T23:59:59.999Z');
  assert.equal(resolveTimeRange(new URLSearchParams(), 30).days, 30);
  assert.equal(resolveTimeRange(new URLSearchParams('from=2026-99-99'), 14).days, 14);
});

test('calculates safe custom metrics without arbitrary formulas', () => {
  const metrics = calculateCustomMetrics([
    {
      id: 'messages-per-active',
      source: 'messages',
      operation: 'ratio',
      denominator: 'activeMembers',
    },
    {
      id: 'activation-share',
      source: 'meaningfulMembers',
      operation: 'percentage',
      denominator: 'activeMembers',
    },
    {
      id: 'messages-per-day',
      source: 'messages',
      operation: 'per_day',
      denominator: 'activeMembers',
    },
  ], context);

  assert.equal(metrics[0].value, 3.5);
  assert.equal(metrics[1].value, 50);
  assert.equal(metrics[2].value, 10);
});

test('produces deterministic non-AI projections and internal benchmarks', () => {
  const series = Array.from({ length: 14 }, (_, index) => ({
    date: `2026-07-${String(index + 1).padStart(2, '0')}`,
    messages: 10 + (index * 2),
    voiceSeconds: 0,
  }));
  const forecast = calculateLinearForecast(series, { days: 3 });
  const benchmark = calculateInternalBenchmarks(series, 'messages', 7);

  assert.equal(forecast.available, true);
  assert.equal(forecast.forecast.length, 3);
  assert.equal(forecast.slope, 2);
  assert.equal(forecast.forecast[0].value, 38);
  assert.equal(forecast.rSquared, 1);
  assert.equal(benchmark.currentAverage, 30);
  assert.equal(benchmark.previousAverage, 16);
  assert.equal(benchmark.changePercent, 87.5);
});

test('evaluates absolute and period-change alert rules', () => {
  const alerts = evaluateAlertRules([
    {
      id: 'low-activation',
      name: 'Activation is low',
      metric: 'activationRate',
      operator: 'below',
      threshold: 60,
      enabled: true,
    },
    {
      id: 'message-drop',
      name: 'Messages dropped',
      metric: 'messages',
      operator: 'change_below',
      threshold: -20,
      enabled: true,
    },
    {
      id: 'disabled',
      name: 'Disabled',
      metric: 'messages',
      operator: 'above',
      threshold: 1,
      enabled: false,
    },
  ], context);

  assert.deepEqual(alerts.map((alert) => alert.id), ['low-activation', 'message-drop']);
  assert.ok(alerts.every((alert) => alert.triggered));
});
