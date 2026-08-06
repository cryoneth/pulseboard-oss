import { shiftUtcDate, utcDate } from './kpis.js';

const DAY_MS = 86_400_000;

export const BUILTIN_WIDGETS = Object.freeze({
  active_members: { label: 'Active members', group: 'Core metrics', defaultSize: 'small' },
  messages: { label: 'Messages', group: 'Core metrics', defaultSize: 'small' },
  voice: { label: 'Voice minutes', group: 'Core metrics', defaultSize: 'small' },
  growth: { label: 'Net member growth', group: 'Core metrics', defaultSize: 'small' },
  activation: { label: 'Activation', group: 'Lifecycle', defaultSize: 'small' },
  retention: { label: 'D7 retention', group: 'Lifecycle', defaultSize: 'small' },
  lifecycle: { label: 'Lifecycle segments', group: 'Lifecycle', defaultSize: 'wide' },
  activity_chart: { label: 'Daily activity chart', group: 'Trends', defaultSize: 'wide' },
  forecast: { label: 'Non-AI forecast', group: 'Trends', defaultSize: 'medium' },
  benchmarks: { label: 'Internal benchmarks', group: 'Trends', defaultSize: 'medium' },
  channels: { label: 'Top channels', group: 'Breakdowns', defaultSize: 'medium' },
  custom_metrics: { label: 'Custom metrics', group: 'Custom', defaultSize: 'medium' },
  custom_events: { label: 'Custom events', group: 'Custom', defaultSize: 'medium' },
  alerts: { label: 'Alert status', group: 'Operations', defaultSize: 'medium' },
});

export const BASE_METRICS = Object.freeze({
  messages: 'Messages',
  voiceMinutes: 'Voice minutes',
  joins: 'Members joined',
  leaves: 'Members left',
  netGrowth: 'Net member growth',
  activeMembers: 'Active members',
  meaningfulMembers: 'Meaningfully engaged members',
  memberCount: 'Current member count',
  activationRate: 'Activation rate',
  retentionD7: 'D7 retention rate',
  atRiskMembers: 'At-risk members',
  wau: 'Weekly active members',
  mau: 'Monthly active members',
  wauMauStickiness: 'WAU / MAU stickiness',
});

export const CUSTOM_EVENT_TYPES = Object.freeze({
  messages: 'Messages sent',
  voice_minutes: 'Voice minutes',
  joins: 'Members joined',
  leaves: 'Members left',
  active_members: 'Active members',
  first_messages: 'Members sending their first message',
  role_grants: 'Members receiving a role',
});

const DEFAULT_BOARD_WIDGETS = [
  ['active_members', 'small'],
  ['messages', 'small'],
  ['voice', 'small'],
  ['growth', 'small'],
  ['activity_chart', 'wide'],
  ['activation', 'small'],
  ['retention', 'small'],
  ['lifecycle', 'wide'],
  ['channels', 'medium'],
  ['alerts', 'medium'],
];

const slug = (value, fallback = 'item') => {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48);
  return normalized || fallback;
};

const finite = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

const integer = (value, fallback, minimum, maximum) => Math.max(
  minimum,
  Math.min(maximum, Math.round(finite(value, fallback))),
);

const shortText = (value, fallback, length = 80) => (
  String(value ?? '').trim().slice(0, length) || fallback
);

const isUtcDateString = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

function normalizeWidget(value) {
  const id = String(value?.id ?? value ?? '');
  if (!Object.hasOwn(BUILTIN_WIDGETS, id)) return null;
  const size = ['small', 'medium', 'wide'].includes(value?.size)
    ? value.size
    : BUILTIN_WIDGETS[id].defaultSize;
  return { id, size };
}

function normalizeBoard(value, index) {
  const widgets = (Array.isArray(value?.widgets) ? value.widgets : [])
    .map(normalizeWidget)
    .filter(Boolean)
    .slice(0, 24);
  return {
    id: slug(value?.id, `dashboard-${index + 1}`),
    name: shortText(value?.name, `Dashboard ${index + 1}`, 60),
    description: shortText(value?.description, '', 160),
    widgets: widgets.length
      ? widgets
      : DEFAULT_BOARD_WIDGETS.map(([id, size]) => ({ id, size })),
  };
}

function normalizeCustomMetric(value, index) {
  const source = Object.hasOwn(BASE_METRICS, value?.source)
    ? value.source
    : 'messages';
  const denominator = Object.hasOwn(BASE_METRICS, value?.denominator)
    ? value.denominator
    : 'activeMembers';
  const operation = ['value', 'ratio', 'percentage', 'per_day'].includes(value?.operation)
    ? value.operation
    : 'value';
  return {
    id: slug(value?.id, `metric-${index + 1}`),
    name: shortText(value?.name, `Custom metric ${index + 1}`, 60),
    source,
    operation,
    denominator,
    decimals: integer(value?.decimals, operation === 'percentage' ? 1 : 2, 0, 4),
  };
}

function normalizeCustomEvent(value, index) {
  const type = Object.hasOwn(CUSTOM_EVENT_TYPES, value?.type)
    ? value.type
    : 'messages';
  return {
    id: slug(value?.id, `event-${index + 1}`),
    name: shortText(value?.name, `Custom event ${index + 1}`, 60),
    type,
    channelId: /^\d{17,20}$/.test(value?.channelId ?? '') ? value.channelId : '',
    roleId: /^\d{17,20}$/.test(value?.roleId ?? '') ? value.roleId : '',
  };
}

function normalizeAlertRule(value, index) {
  const metric = Object.hasOwn(BASE_METRICS, value?.metric) ? value.metric : 'messages';
  const operator = ['above', 'below', 'change_below'].includes(value?.operator)
    ? value.operator
    : 'below';
  return {
    id: slug(value?.id, `alert-${index + 1}`),
    name: shortText(value?.name, `Alert ${index + 1}`, 60),
    metric,
    operator,
    threshold: finite(value?.threshold, operator === 'change_below' ? -20 : 0),
    enabled: value?.enabled !== false,
  };
}

export const DEFAULT_ANALYTICS_SETTINGS = () => ({
  forecastDays: 14,
  benchmarkDays: 28,
  onboardingRoleId: '',
  alertChannelId: '',
  alertCooldownHours: 24,
  alertLastTriggered: {},
  customMetrics: [],
  customEvents: [],
  alertRules: [],
  dashboards: [{
    id: 'executive',
    name: 'Executive overview',
    description: 'Growth, engagement, lifecycle health, and actions.',
    widgets: DEFAULT_BOARD_WIDGETS.map(([id, size]) => ({ id, size })),
  }],
});

export function normalizeAnalyticsSettings(value = {}) {
  const defaults = DEFAULT_ANALYTICS_SETTINGS();
  const dashboards = (Array.isArray(value.dashboards) ? value.dashboards : defaults.dashboards)
    .map(normalizeBoard)
    .slice(0, 8);
  const uniqueBoards = [];
  const boardIds = new Set();
  for (const board of dashboards) {
    if (boardIds.has(board.id)) continue;
    boardIds.add(board.id);
    uniqueBoards.push(board);
  }
  const normalizeUnique = (items, normalizer, maximum) => {
    const result = [];
    const ids = new Set();
    for (const [index, item] of (Array.isArray(items) ? items : []).entries()) {
      const normalized = normalizer(item, index);
      if (ids.has(normalized.id)) continue;
      ids.add(normalized.id);
      result.push(normalized);
      if (result.length >= maximum) break;
    }
    return result;
  };
  return {
    forecastDays: integer(value.forecastDays, defaults.forecastDays, 1, 90),
    benchmarkDays: integer(value.benchmarkDays, defaults.benchmarkDays, 7, 180),
    onboardingRoleId: /^\d{17,20}$/.test(value.onboardingRoleId ?? '')
      ? value.onboardingRoleId
      : '',
    alertChannelId: /^\d{17,20}$/.test(value.alertChannelId ?? '')
      ? value.alertChannelId
      : '',
    alertCooldownHours: integer(
      value.alertCooldownHours,
      defaults.alertCooldownHours,
      1,
      168,
    ),
    alertLastTriggered: value.alertLastTriggered
      && typeof value.alertLastTriggered === 'object'
      && !Array.isArray(value.alertLastTriggered)
      ? value.alertLastTriggered
      : {},
    customMetrics: normalizeUnique(value.customMetrics, normalizeCustomMetric, 20),
    customEvents: normalizeUnique(value.customEvents, normalizeCustomEvent, 20),
    alertRules: normalizeUnique(value.alertRules, normalizeAlertRule, 20),
    dashboards: uniqueBoards.length ? uniqueBoards : defaults.dashboards,
  };
}

export function resolveTimeRange(params = new URLSearchParams(), fallbackDays = 30) {
  const today = utcDate();
  const requestedEnd = isUtcDateString(params.get('to'))
    ? params.get('to')
    : today;
  const end = requestedEnd > today ? today : requestedEnd;
  const requestedStart = isUtcDateString(params.get('from'))
    ? params.get('from')
    : '';
  if (requestedStart && requestedStart <= end) {
    const difference = Math.floor(
      (new Date(`${end}T00:00:00.000Z`) - new Date(`${requestedStart}T00:00:00.000Z`))
      / DAY_MS,
    );
    const days = Math.max(1, Math.min(365, difference + 1));
    const start = shiftUtcDate(end, -(days - 1));
    return {
      days,
      start,
      end,
      now: new Date(`${end}T23:59:59.999Z`),
      custom: true,
      label: `${start} to ${end}`,
    };
  }
  const requestedDays = params.get('days');
  const days = integer(
    requestedDays === null || requestedDays === '' ? fallbackDays : requestedDays,
    fallbackDays,
    1,
    365,
  );
  return {
    days,
    start: shiftUtcDate(end, -(days - 1)),
    end,
    now: new Date(`${end}T23:59:59.999Z`),
    custom: false,
    label: `Last ${days} day${days === 1 ? '' : 's'}`,
  };
}

export function metricValueMap({ summary, report, memberCount = 0 }) {
  const d7 = report.retention?.find((entry) => entry.day === 7);
  return {
    messages: finite(summary.messages),
    voiceMinutes: finite(summary.voiceSeconds) / 60,
    joins: finite(summary.joins),
    leaves: finite(summary.leaves),
    netGrowth: finite(summary.joins) - finite(summary.leaves),
    activeMembers: finite(report.engagement?.activeMembers),
    meaningfulMembers: finite(report.engagement?.meaningfulMembers),
    memberCount: finite(memberCount),
    activationRate: finite(report.activation?.rate),
    retentionD7: finite(d7?.rate),
    atRiskMembers: finite(report.segments?.atRisk),
    wau: finite(report.audience?.wau),
    mau: finite(report.audience?.mau),
    wauMauStickiness: finite(report.audience?.wauMauStickiness),
  };
}

export function calculateCustomMetrics(definitions, context) {
  const values = metricValueMap(context);
  return (definitions ?? []).map((definition) => {
    const source = finite(values[definition.source]);
    const denominator = finite(values[definition.denominator]);
    let value = source;
    if (definition.operation === 'ratio') value = denominator ? source / denominator : null;
    if (definition.operation === 'percentage') {
      value = denominator ? (source / denominator) * 100 : null;
    }
    if (definition.operation === 'per_day') value = source / Math.max(1, context.days ?? 1);
    return { ...definition, value };
  });
}

export function calculateLinearForecast(series, {
  metric = 'messages',
  days = 14,
} = {}) {
  const history = (series ?? []).slice(-90).map((entry, index) => ({
    x: index,
    date: entry.date,
    value: Math.max(0, finite(
      metric === 'voiceMinutes' ? finite(entry.voiceSeconds) / 60 : entry[metric],
    )),
  }));
  if (history.length < 3) {
    return { metric, days, available: false, history, forecast: [], slope: 0, rSquared: null };
  }
  const meanX = (history.length - 1) / 2;
  const meanY = history.reduce((total, point) => total + point.value, 0) / history.length;
  const numerator = history.reduce(
    (total, point) => total + ((point.x - meanX) * (point.value - meanY)),
    0,
  );
  const denominator = history.reduce(
    (total, point) => total + ((point.x - meanX) ** 2),
    0,
  );
  const slope = denominator ? numerator / denominator : 0;
  const intercept = meanY - (slope * meanX);
  const totalVariance = history.reduce(
    (total, point) => total + ((point.value - meanY) ** 2),
    0,
  );
  const residualVariance = history.reduce(
    (total, point) => total + ((point.value - (intercept + (slope * point.x))) ** 2),
    0,
  );
  const rSquared = totalVariance
    ? Math.max(0, Math.min(1, 1 - (residualVariance / totalVariance)))
    : null;
  const lastDate = history.at(-1).date;
  const forecast = Array.from({ length: integer(days, 14, 1, 90) }, (_, index) => ({
    date: shiftUtcDate(lastDate, index + 1),
    value: Math.max(0, intercept + (slope * (history.length + index))),
  }));
  return {
    metric,
    days: forecast.length,
    available: true,
    history,
    forecast,
    slope,
    rSquared,
  };
}

export function calculateInternalBenchmarks(series, metric = 'messages', windowDays = 7) {
  const values = (series ?? []).map((entry) => Math.max(
    0,
    finite(metric === 'voiceMinutes' ? finite(entry.voiceSeconds) / 60 : entry[metric]),
  ));
  const window = Math.max(1, Math.min(integer(windowDays, 7, 1, 90), Math.floor(values.length / 2)));
  const currentValues = values.slice(-window);
  const previousValues = values.slice(-(window * 2), -window);
  const average = (items) => (
    items.length ? items.reduce((total, value) => total + value, 0) / items.length : 0
  );
  const current = average(currentValues);
  const previous = average(previousValues);
  const sorted = [...values].sort((left, right) => left - right);
  const latest = values.at(-1) ?? 0;
  const percentile = sorted.length
    ? (sorted.filter((value) => value <= latest).length / sorted.length) * 100
    : null;
  return {
    metric,
    windowDays: window,
    currentAverage: current,
    previousAverage: previous,
    changePercent: previous ? ((current - previous) / previous) * 100 : null,
    latest,
    historicalPercentile: percentile,
  };
}

const COMPARISON_LABELS = {
  messages: 'Messages',
  voiceMinutes: 'Voice time',
  activeMembers: 'Active members',
  meaningfulMembers: 'Meaningfully engaged members',
};

export function evaluateAlertRules(rules, context) {
  const values = metricValueMap(context);
  const comparisons = new Map(
    (context.report.comparisons ?? []).map((item) => [item.label, item.changePercent]),
  );
  return (rules ?? []).filter((rule) => rule.enabled).map((rule) => {
    const current = finite(values[rule.metric]);
    const change = comparisons.get(COMPARISON_LABELS[rule.metric]) ?? null;
    const triggered = rule.operator === 'above'
      ? current > rule.threshold
      : rule.operator === 'change_below'
        ? change !== null && change < rule.threshold
        : current < rule.threshold;
    const observed = rule.operator === 'change_below' ? change : current;
    return {
      ...rule,
      current,
      change,
      observed,
      triggered,
      message: rule.operator === 'change_below'
        ? `${rule.name}: ${change === null ? 'no comparison baseline' : `${change.toFixed(1)}% change`}`
        : `${rule.name}: ${current.toFixed(1)} (${rule.operator} ${rule.threshold})`,
    };
  });
}
