import { shiftUtcDate, utcDate } from './kpis.js';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 3_650;

export const AUDIENCE_GOALS = Object.freeze({
  custom: Object.freeze({
    key: 'custom',
    label: 'Custom comparison',
    group: 'Custom',
    periods: 'compare',
    description: 'Uses an earlier baseline and a recent comparison period.',
  }),
  active: Object.freeze({
    key: 'active',
    label: 'Members with 10+ messages',
    group: 'One period',
    periods: 'single',
    description: 'Uses one selected period and starts at 10 messages.',
  }),
  quiet: Object.freeze({
    key: 'quiet',
    label: 'Members with no messages',
    group: 'One period',
    periods: 'single',
    description: 'Uses one selected period and starts at zero messages.',
  }),
  contributors_left: Object.freeze({
    key: 'contributors_left',
    label: 'Active contributors who left',
    group: 'One period',
    periods: 'single',
    description: 'Uses one selected period, departed members, and a 10-message starting point.',
  }),
  lapsed: Object.freeze({
    key: 'lapsed',
    label: 'Active before, quiet now',
    group: 'Compare periods',
    periods: 'compare',
    description: 'Starts with at least 10 earlier messages and no recent messages.',
  }),
  declining: Object.freeze({
    key: 'declining',
    label: 'Activity dropped by at least 75%',
    group: 'Compare periods',
    periods: 'compare',
    description: 'Starts with recent messages at no more than 25% of the earlier count.',
  }),
  growing: Object.freeze({
    key: 'growing',
    label: 'Activity increased by at least 50%',
    group: 'Compare periods',
    periods: 'compare',
    description: 'Starts with recent messages at least 150% of the earlier count.',
  }),
  reactivated: Object.freeze({
    key: 'reactivated',
    label: 'Previously quiet, active now',
    group: 'Compare periods',
    periods: 'compare',
    description: 'Starts with no earlier messages and at least 5 recent messages.',
  }),
  core: Object.freeze({
    key: 'core',
    label: 'Consistently active across both periods',
    group: 'Compare periods',
    periods: 'compare',
    description: 'Requires both periods to prove consistency; starts at 10 messages in each.',
  }),
  new_engaged: Object.freeze({
    key: 'new_engaged',
    label: 'New members with 5+ messages',
    group: 'Join cohort',
    periods: 'cohort',
    description: 'Join dates follow the selected period; starts at 5 messages.',
  }),
  new_low: Object.freeze({
    key: 'new_low',
    label: 'New members with 0–1 messages',
    group: 'Join cohort',
    periods: 'cohort',
    description: 'Join dates follow the selected period; starts at no more than 1 message.',
  }),
});

export function audienceGoal(value) {
  const key = value === 'unactivated' ? 'new_low' : String(value ?? 'custom');
  return AUDIENCE_GOALS[key] ?? AUDIENCE_GOALS.custom;
}

const isUtcDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const inputValue = (input, key) => (
  input instanceof URLSearchParams ? input.get(key) : input?.[key]
);

const optionalNumber = (value, { minimum = 0, maximum = 1_000_000 } = {}) => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
};

const integer = (value, fallback, minimum, maximum) => {
  const number = Number(value);
  return Math.max(
    minimum,
    Math.min(maximum, Number.isFinite(number) ? Math.round(number) : fallback),
  );
};

function normalizeRange(fromValue, toValue, fallbackFrom, fallbackTo, today) {
  const requestedTo = isUtcDate(toValue) ? toValue : fallbackTo;
  const to = requestedTo > today ? today : requestedTo;
  const requestedFrom = isUtcDate(fromValue) ? fromValue : fallbackFrom;
  const safeFrom = requestedFrom <= to ? requestedFrom : to;
  const span = Math.floor(
    (new Date(`${to}T00:00:00.000Z`) - new Date(`${safeFrom}T00:00:00.000Z`))
    / DAY_MS,
  );
  const from = span >= MAX_RANGE_DAYS
    ? shiftUtcDate(to, -(MAX_RANGE_DAYS - 1))
    : safeFrom;
  return { from, to };
}

function periodFromInput(input, prefix, fallback, today) {
  const range = normalizeRange(
    inputValue(input, `${prefix}From`),
    inputValue(input, `${prefix}To`),
    fallback.from,
    fallback.to,
    today,
  );
  return {
    ...range,
    minMessages: optionalNumber(inputValue(input, `${prefix}MinMessages`)),
    maxMessages: optionalNumber(inputValue(input, `${prefix}MaxMessages`)),
    minVoiceMinutes: optionalNumber(inputValue(input, `${prefix}MinVoiceMinutes`)),
    maxVoiceMinutes: optionalNumber(inputValue(input, `${prefix}MaxVoiceMinutes`)),
    minActiveDays: optionalNumber(
      inputValue(input, `${prefix}MinActiveDays`),
      { maximum: MAX_RANGE_DAYS },
    ),
    maxActiveDays: optionalNumber(
      inputValue(input, `${prefix}MaxActiveDays`),
      { maximum: MAX_RANGE_DAYS },
    ),
  };
}

export function normalizeAudienceQuery(input = new URLSearchParams(), now = new Date()) {
  const today = utcDate(now);
  const defaultB = { from: shiftUtcDate(today, -29), to: today };
  const defaultA = { from: shiftUtcDate(today, -59), to: shiftUtcDate(today, -30) };
  const periodA = periodFromInput(input, 'a', defaultA, today);
  const periodB = periodFromInput(input, 'b', defaultB, today);
  const goal = audienceGoal(inputValue(input, 'goal') ?? inputValue(input, 'preset'));
  const stateValue = String(inputValue(input, 'state') ?? 'active');
  const sortValue = String(inputValue(input, 'sort') ?? 'aMessages');
  const joinedFrom = inputValue(input, 'joinedFrom');
  const joinedTo = inputValue(input, 'joinedTo');
  return {
    periodA,
    periodB,
    comparison: {
      maxBPercentOfA: optionalNumber(
        inputValue(input, 'maxBPercentOfA'),
        { maximum: 10_000 },
      ),
      minBPercentOfA: optionalNumber(
        inputValue(input, 'minBPercentOfA'),
        { maximum: 10_000 },
      ),
    },
    member: {
      state: ['all', 'active', 'left'].includes(stateValue) ? stateValue : 'active',
      role: String(inputValue(input, 'role') ?? '').trim(),
      joinedFrom: goal.periods === 'cohort'
        ? periodB.from
        : isUtcDate(joinedFrom) ? joinedFrom : null,
      joinedTo: goal.periods === 'cohort'
        ? periodB.to
        : isUtcDate(joinedTo) ? joinedTo : null,
    },
    sort: [
      'aMessages',
      'bMessages',
      'messageChange',
      'aVoice',
      'bVoice',
      'aActiveDays',
      'bActiveDays',
      'lastMessage',
      'joined',
      'lifetimeMessages',
    ].includes(sortValue)
      ? sortValue
      : 'aMessages',
    direction: inputValue(input, 'direction') === 'asc' ? 'asc' : 'desc',
    limit: integer(inputValue(input, 'pageSize') ?? inputValue(input, 'limit'), 25, 1, 25_000),
    offset: Math.max(0, integer(inputValue(input, 'offset'), 0, 0, 1_000_000)),
    asOf: today,
  };
}

const setOptional = (params, key, value) => {
  if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
};

export function audienceQueryParams(query, { includePaging = true } = {}) {
  const params = new URLSearchParams({
    aFrom: query.periodA.from,
    aTo: query.periodA.to,
    bFrom: query.periodB.from,
    bTo: query.periodB.to,
    state: query.member.state,
    sort: query.sort,
    direction: query.direction,
  });
  for (const [prefix, period] of [['a', query.periodA], ['b', query.periodB]]) {
    setOptional(params, `${prefix}MinMessages`, period.minMessages);
    setOptional(params, `${prefix}MaxMessages`, period.maxMessages);
    setOptional(params, `${prefix}MinVoiceMinutes`, period.minVoiceMinutes);
    setOptional(params, `${prefix}MaxVoiceMinutes`, period.maxVoiceMinutes);
    setOptional(params, `${prefix}MinActiveDays`, period.minActiveDays);
    setOptional(params, `${prefix}MaxActiveDays`, period.maxActiveDays);
  }
  setOptional(params, 'maxBPercentOfA', query.comparison.maxBPercentOfA);
  setOptional(params, 'minBPercentOfA', query.comparison.minBPercentOfA);
  setOptional(params, 'role', query.member.role);
  setOptional(params, 'joinedFrom', query.member.joinedFrom);
  setOptional(params, 'joinedTo', query.member.joinedTo);
  if (includePaging) params.set('pageSize', String(query.limit));
  return params;
}

export function audiencePresetQuery(preset, now = new Date()) {
  const query = normalizeAudienceQuery(new URLSearchParams(), now);
  const goal = audienceGoal(preset);
  if (goal.key === 'active') {
    query.periodB.minMessages = 10;
    query.sort = 'bMessages';
  } else if (goal.key === 'quiet') {
    query.periodB.maxMessages = 0;
    query.sort = 'lastMessage';
    query.direction = 'asc';
  } else if (goal.key === 'contributors_left') {
    query.periodB.minMessages = 10;
    query.member.state = 'left';
    query.sort = 'bMessages';
  } else if (goal.key === 'lapsed') {
    query.periodA.minMessages = 10;
    query.periodB.maxMessages = 0;
  } else if (goal.key === 'declining') {
    query.periodA.minMessages = 10;
    query.comparison.maxBPercentOfA = 25;
  } else if (goal.key === 'growing') {
    query.periodA.minMessages = 5;
    query.comparison.minBPercentOfA = 150;
    query.sort = 'messageChange';
  } else if (goal.key === 'reactivated') {
    query.periodA.maxMessages = 0;
    query.periodB.minMessages = 5;
    query.sort = 'bMessages';
  } else if (goal.key === 'core') {
    query.periodA.minMessages = 10;
    query.periodB.minMessages = 10;
    query.sort = 'bMessages';
  } else if (goal.key === 'new_engaged') {
    query.member.joinedFrom = query.periodB.from;
    query.member.joinedTo = query.periodB.to;
    query.periodB.minMessages = 5;
    query.sort = 'joined';
  } else if (goal.key === 'new_low') {
    query.member.joinedFrom = query.periodB.from;
    query.member.joinedTo = query.periodB.to;
    query.periodB.maxMessages = 1;
    query.sort = 'joined';
  }
  return query;
}
