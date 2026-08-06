const DAY_MS = 86_400_000;

export const DEFAULT_KPI_SETTINGS = Object.freeze({
  activationWindowDays: 7,
  meaningfulMinActiveDays: 2,
  meaningfulMinMessages: 5,
  meaningfulMinVoiceMinutes: 15,
  activeWindowDays: 7,
  atRiskAfterDays: 14,
  churnedAfterDays: 30,
  alertDropPercent: 20,
});

const clampInteger = (value, fallback, minimum, maximum) => {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.max(minimum, Math.min(maximum, Math.round(number)))
    : fallback;
};

export function normalizeKpiSettings(value = {}) {
  const activeWindowDays = clampInteger(
    value.activeWindowDays,
    DEFAULT_KPI_SETTINGS.activeWindowDays,
    1,
    90,
  );
  const atRiskAfterDays = clampInteger(
    value.atRiskAfterDays,
    DEFAULT_KPI_SETTINGS.atRiskAfterDays,
    activeWindowDays + 1,
    180,
  );
  return {
    activationWindowDays: clampInteger(
      value.activationWindowDays,
      DEFAULT_KPI_SETTINGS.activationWindowDays,
      1,
      30,
    ),
    meaningfulMinActiveDays: clampInteger(
      value.meaningfulMinActiveDays,
      DEFAULT_KPI_SETTINGS.meaningfulMinActiveDays,
      1,
      30,
    ),
    meaningfulMinMessages: clampInteger(
      value.meaningfulMinMessages,
      DEFAULT_KPI_SETTINGS.meaningfulMinMessages,
      1,
      10_000,
    ),
    meaningfulMinVoiceMinutes: clampInteger(
      value.meaningfulMinVoiceMinutes,
      DEFAULT_KPI_SETTINGS.meaningfulMinVoiceMinutes,
      1,
      10_000,
    ),
    activeWindowDays,
    atRiskAfterDays,
    churnedAfterDays: clampInteger(
      value.churnedAfterDays,
      DEFAULT_KPI_SETTINGS.churnedAfterDays,
      atRiskAfterDays + 1,
      365,
    ),
    alertDropPercent: clampInteger(
      value.alertDropPercent,
      DEFAULT_KPI_SETTINGS.alertDropPercent,
      1,
      100,
    ),
  };
}

export const utcDate = (value = new Date()) => new Date(value).toISOString().slice(0, 10);

export function shiftUtcDate(date, days) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return utcDate(value);
}

function startOfIsoWeek(date) {
  const value = new Date(`${utcDate(date)}T00:00:00.000Z`);
  const weekday = value.getUTCDay() || 7;
  value.setUTCDate(value.getUTCDate() - weekday + 1);
  return utcDate(value);
}

export function previousIsoWeek(now = new Date()) {
  const thisMonday = startOfIsoWeek(now);
  const start = shiftUtcDate(thisMonday, -7);
  return {
    weekStart: start,
    weekEnd: shiftUtcDate(start, 6),
  };
}

const percent = (numerator, denominator) => (
  denominator > 0 ? (numerator / denominator) * 100 : null
);

const percentChange = (current, previous) => (
  previous > 0 ? ((current - previous) / previous) * 100 : null
);

const hoursBetween = (start, end) => Math.max(
  0,
  (new Date(end).getTime() - new Date(start).getTime()) / 3_600_000,
);

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const activeRow = (row) => Number(row.messages) > 0 || Number(row.voiceSeconds) > 0;

function aggregatePeriod(rows, start, end, settings, membersById) {
  const byMember = new Map();
  for (const row of rows) {
    if (row.date < start || row.date > end || !activeRow(row)) continue;
    const current = byMember.get(row.userId) ?? {
      messages: 0,
      voiceSeconds: 0,
      activeDates: new Set(),
      firstActiveDate: row.date,
      lastActiveDate: row.date,
    };
    current.messages += Number(row.messages) || 0;
    current.voiceSeconds += Number(row.voiceSeconds) || 0;
    current.activeDates.add(row.date);
    if (row.date < current.firstActiveDate) current.firstActiveDate = row.date;
    if (row.date > current.lastActiveDate) current.lastActiveDate = row.date;
    byMember.set(row.userId, current);
  }

  const values = [...byMember.values()];
  const meaningful = values.filter((member) => (
    member.activeDates.size >= settings.meaningfulMinActiveDays
    && (
      member.messages >= settings.meaningfulMinMessages
      || member.voiceSeconds >= settings.meaningfulMinVoiceMinutes * 60
    )
  )).length;
  const messages = values.reduce((total, member) => total + member.messages, 0);
  const voiceSeconds = values.reduce((total, member) => total + member.voiceSeconds, 0);
  const messageContributors = values
    .map((member) => member.messages)
    .filter(Boolean)
    .sort((a, b) => b - a);
  const topCount = Math.max(1, Math.ceil(messageContributors.length * 0.1));
  const concentratedMessages = messageContributors.slice(0, topCount)
    .reduce((total, value) => total + value, 0);
  let newMemberMessages = 0;
  for (const [userId, member] of byMember) {
    const firstSeen = membersById.get(userId)?.firstSeen;
    if (firstSeen && utcDate(firstSeen) >= start && utcDate(firstSeen) <= end) {
      newMemberMessages += member.messages;
    }
  }

  return {
    activeMembers: byMember.size,
    meaningfulMembers: meaningful,
    messages,
    voiceSeconds,
    messagesPerActiveMember: byMember.size ? messages / byMember.size : 0,
    averageActiveDays: byMember.size
      ? values.reduce((total, member) => total + member.activeDates.size, 0) / byMember.size
      : 0,
    contributorConcentration: percent(concentratedMessages, messages) ?? 0,
    newMemberMessageShare: percent(newMemberMessages, messages) ?? 0,
    byMember,
  };
}

function activeCount(rows, start, end) {
  return new Set(rows
    .filter((row) => row.date >= start && row.date <= end && activeRow(row))
    .map((row) => row.userId)).size;
}

function activationForPeriod(members, start, end, now, settings) {
  const joined = members.filter((member) => (
    member.firstSeen
    && utcDate(member.firstSeen) >= start
    && utcDate(member.firstSeen) <= end
  ));
  const activationMs = settings.activationWindowDays * DAY_MS;
  const nowMs = new Date(now).getTime();
  const eligible = joined.filter((member) => (
    new Date(member.firstSeen).getTime() + activationMs <= nowMs
  ));
  const activated = eligible.filter((member) => (
    member.firstContributionAt
    && new Date(member.firstContributionAt).getTime()
      <= new Date(member.firstSeen).getTime() + activationMs
  ));
  return {
    joined: joined.length,
    eligible: eligible.length,
    activated: activated.length,
    pending: joined.length - eligible.length,
    rate: percent(activated.length, eligible.length),
    medianHours: median(activated.map((member) => (
      hoursBetween(member.firstSeen, member.firstContributionAt)
    ))),
  };
}

function retentionForPeriod(members, rows, start, end) {
  const activityDates = new Map();
  for (const row of rows) {
    if (!activeRow(row)) continue;
    const dates = activityDates.get(row.userId) ?? new Set();
    dates.add(row.date);
    activityDates.set(row.userId, dates);
  }
  const joined = members.filter((member) => (
    member.firstSeen
    && utcDate(member.firstSeen) >= start
    && utcDate(member.firstSeen) <= end
  ));
  return [1, 7, 30].map((day) => {
    const eligible = joined.filter((member) => shiftUtcDate(utcDate(member.firstSeen), day) <= end);
    const retained = eligible.filter((member) => (
      activityDates.get(member.userId)?.has(shiftUtcDate(utcDate(member.firstSeen), day))
    ));
    return {
      day,
      eligible: eligible.length,
      retained: retained.length,
      rate: percent(retained.length, eligible.length),
    };
  });
}

function memberSegments(members, end, settings) {
  const result = {
    active: [],
    atRisk: [],
    dormant: [],
    churned: [],
    neverActivated: [],
  };
  const endMs = new Date(`${end}T23:59:59.999Z`).getTime();
  for (const member of members.filter((entry) => !entry.leftAt)) {
    if (!member.lastActiveDate) {
      result.neverActivated.push(member);
      continue;
    }
    const inactiveDays = Math.max(
      0,
      Math.floor((endMs - new Date(`${member.lastActiveDate}T23:59:59.999Z`).getTime()) / DAY_MS),
    );
    const enriched = { ...member, inactiveDays };
    if (inactiveDays <= settings.activeWindowDays) result.active.push(enriched);
    else if (inactiveDays <= settings.atRiskAfterDays) result.atRisk.push(enriched);
    else if (inactiveDays <= settings.churnedAfterDays) result.dormant.push(enriched);
    else result.churned.push(enriched);
  }
  return result;
}

function weeklyCohorts(members, rows, start, end, now, settings) {
  const weeks = new Map();
  for (const member of members) {
    if (!member.firstSeen) continue;
    const joinedDate = utcDate(member.firstSeen);
    if (joinedDate < start || joinedDate > end) continue;
    const weekStart = startOfIsoWeek(member.firstSeen);
    const week = weeks.get(weekStart) ?? [];
    week.push(member);
    weeks.set(weekStart, week);
  }
  return [...weeks.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([weekStart, cohort]) => {
      const weekEnd = shiftUtcDate(weekStart, 6);
      const activation = activationForPeriod(
        cohort,
        weekStart,
        weekEnd,
        now,
        settings,
      );
      const retention = retentionForPeriod(cohort, rows, weekStart, end);
      return {
        weekStart,
        joined: cohort.length,
        activated: activation.activated,
        activationEligible: activation.eligible,
        activationRate: activation.rate,
        d7Eligible: retention[1].eligible,
        d7Retained: retention[1].retained,
        d7Rate: retention[1].rate,
      };
    });
}

function comparableMetric(label, current, previous) {
  return {
    label,
    current,
    previous,
    changePercent: percentChange(current, previous),
  };
}

export function calculateKpiReport({
  guildId,
  days = 30,
  now = new Date(),
  members = [],
  dailyRows = [],
  settings: inputSettings = {},
}) {
  const settings = normalizeKpiSettings(inputSettings);
  const end = utcDate(now);
  const start = shiftUtcDate(end, -(days - 1));
  const previousEnd = shiftUtcDate(start, -1);
  const previousStart = shiftUtcDate(previousEnd, -(days - 1));
  const membersById = new Map(members.map((member) => [member.userId, member]));
  const current = aggregatePeriod(dailyRows, start, end, settings, membersById);
  const previous = aggregatePeriod(
    dailyRows,
    previousStart,
    previousEnd,
    settings,
    membersById,
  );
  const currentActivation = activationForPeriod(members, start, end, now, settings);
  const retention = retentionForPeriod(members, dailyRows, start, end);
  const segments = memberSegments(members, end, settings);
  const reactivated = [...current.byMember.entries()].filter(([userId, activity]) => {
    const prior = membersById.get(userId)?.previousActiveDate;
    return prior
      && Math.floor(
        (new Date(`${activity.firstActiveDate}T00:00:00.000Z`).getTime()
          - new Date(`${prior}T00:00:00.000Z`).getTime()) / DAY_MS,
      ) > settings.atRiskAfterDays;
  }).length;
  const comparisons = [
    comparableMetric('Messages', current.messages, previous.messages),
    comparableMetric('Voice time', current.voiceSeconds, previous.voiceSeconds),
    comparableMetric('Active members', current.activeMembers, previous.activeMembers),
    comparableMetric(
      'Meaningfully engaged members',
      current.meaningfulMembers,
      previous.meaningfulMembers,
    ),
  ];
  const alerts = comparisons
    .filter((metric) => (
      metric.changePercent !== null
      && metric.changePercent <= -settings.alertDropPercent
    ))
    .map((metric) => ({
      severity: 'warning',
      metric: metric.label,
      changePercent: metric.changePercent,
      message: `${metric.label} fell ${Math.abs(metric.changePercent).toFixed(0)}% versus the previous period.`,
    }));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date(now).toISOString(),
    guildId,
    days,
    period: { start, end, previousStart, previousEnd },
    definitions: settings,
    engagement: {
      activeMembers: current.activeMembers,
      meaningfulMembers: current.meaningfulMembers,
      messages: current.messages,
      voiceSeconds: current.voiceSeconds,
      messagesPerActiveMember: current.messagesPerActiveMember,
      averageActiveDays: current.averageActiveDays,
      contributorConcentration: current.contributorConcentration,
      newMemberMessageShare: current.newMemberMessageShare,
      reactivatedMembers: reactivated,
    },
    audience: {
      dau: activeCount(dailyRows, end, end),
      wau: activeCount(dailyRows, shiftUtcDate(end, -6), end),
      mau: activeCount(dailyRows, shiftUtcDate(end, -29), end),
    },
    activation: currentActivation,
    retention,
    segments: Object.fromEntries(
      Object.entries(segments).map(([name, values]) => [name, values.length]),
    ),
    comparisons,
    alerts,
    cohorts: weeklyCohorts(members, dailyRows, start, end, now, settings),
  };
  report.audience.dauMauStickiness = percent(report.audience.dau, report.audience.mau);
  report.audience.wauMauStickiness = percent(report.audience.wau, report.audience.mau);
  return report;
}

export function classifyKpiMembers(members, now = new Date(), inputSettings = {}) {
  const settings = normalizeKpiSettings(inputSettings);
  return memberSegments(members, utcDate(now), settings);
}
