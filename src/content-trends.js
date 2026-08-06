const rounded = (value, digits = 4) => {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const mean = (values) => values.length
  ? values.reduce((total, value) => total + value, 0) / values.length
  : null;

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

function robustZScore(current, baseline) {
  if (!baseline.length) return 0;
  const center = median(baseline);
  const deviations = baseline.map((value) => Math.abs(value - center));
  const mad = median(deviations);
  if (mad > 0) return 0.6745 * (current - center) / mad;
  const average = mean(baseline);
  const variance = mean(baseline.map((value) => (value - average) ** 2));
  const deviation = Math.sqrt(variance);
  if (deviation > 0) return (current - average) / deviation;
  return current === center ? 0 : Math.sign(current - center) * 6;
}

const rate = (numerator, denominator) => denominator > 0 ? numerator / denominator : null;
const finite = (values) => values.filter(Number.isFinite);

function persistenceDays(values, baseline, direction) {
  let result = 0;
  for (let index = values.length - 1; index >= 0 && result < 7; index -= 1) {
    const value = values[index];
    if (!Number.isFinite(value)) break;
    if (
      (direction === 'rising' && value > baseline)
      || (direction === 'falling' && value < baseline)
    ) result += 1;
    else break;
  }
  return result;
}

function confidenceScore({
  messages,
  contributors,
  channels,
  zScore,
  persistence,
  minimumMessages,
  minimumContributors,
}) {
  const volume = Math.min(1, messages / Math.max(1, minimumMessages * 3));
  const breadth = Math.min(1, contributors / Math.max(1, minimumContributors * 2));
  const spread = Math.min(1, channels / 3);
  const deviation = Math.min(1, Math.abs(zScore) / 5);
  const sustained = Math.min(1, persistence / 3);
  return rounded(
    volume * 0.3 + breadth * 0.2 + spread * 0.15 + deviation * 0.25 + sustained * 0.1,
  );
}

function buildCard({
  kind,
  signalKey,
  signalLabel,
  trendDate,
  current,
  baselineRows,
  values,
  currentValue,
  minimumMessages,
  minimumContributors,
  zThreshold,
  impactForDirection,
}) {
  const baseline7Rows = baselineRows.slice(-7);
  const baseline7 = finite(baseline7Rows.map((row) => row.value));
  const baseline30 = finite(baselineRows.map((row) => row.value));
  if (baseline7.length < 3 || baseline30.length < 3 || !Number.isFinite(currentValue)) {
    return null;
  }
  const average7 = mean(baseline7);
  const average30 = mean(baseline30);
  const difference = currentValue - average7;
  const absoluteChange = Math.abs(difference);
  const changePercent = average7
    ? (difference / Math.abs(average7)) * 100
    : currentValue
      ? 100
      : 0;
  const zScore = robustZScore(currentValue, baseline30);
  const direction = difference >= 0 ? 'rising' : 'falling';
  const baselineMessages = mean(baseline7Rows.map((row) => row.messages)) ?? 0;
  const baselineContributors = mean(baseline7Rows.map((row) => row.contributors)) ?? 0;
  const supported = direction === 'rising'
    ? current.messages >= minimumMessages && current.contributors >= minimumContributors
    : baselineMessages >= minimumMessages && baselineContributors >= minimumContributors;
  if (!supported) return null;
  if (
    Math.abs(zScore) < zThreshold
    && (Math.abs(changePercent) < 50 || absoluteChange < 0.03)
  ) return null;
  const persistence = persistenceDays(values, average30, direction);
  const confidence = confidenceScore({
    messages: direction === 'rising' ? current.messages : baselineMessages,
    contributors: direction === 'rising' ? current.contributors : baselineContributors,
    channels: current.channels,
    zScore,
    persistence,
    minimumMessages,
    minimumContributors,
  });
  if (confidence < 0.55) return null;
  const severity = confidence >= 0.8 && Math.abs(zScore) >= 4
    ? 'high'
    : confidence >= 0.65
      ? 'medium'
      : 'low';
  return {
    schemaVersion: 1,
    trendDate,
    kind,
    signalKey,
    signalLabel,
    direction,
    impact: impactForDirection(direction),
    severity,
    confidence,
    currentValue: rounded(currentValue),
    baseline7: rounded(average7),
    baseline30: rounded(average30),
    changePercent: rounded(changePercent, 1),
    robustZScore: rounded(zScore, 2),
    sampleSize: current.messages,
    contributorCount: current.contributors,
    channelCount: current.channels,
    persistenceDays: persistence,
    evidence: {
      baselineDays: baseline30.length,
      currentMessages: current.messages,
      baseline7Messages: rounded(baselineMessages, 1),
      currentContributors: current.contributors,
      baseline7Contributors: rounded(baselineContributors, 1),
    },
  };
}

const emptyTopic = (key, label = key) => ({
  key,
  label,
  messages: 0,
  contributors: 0,
  channels: 0,
});

export function buildContentTrendCards({
  series,
  trendDate,
  minimumMessages = 3,
  minimumContributors = 2,
  zThreshold = 2.5,
} = {}) {
  const ordered = [...(series ?? [])]
    .filter((row) => row?.date <= trendDate)
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-31);
  const currentIndex = ordered.findIndex((row) => row.date === trendDate);
  if (currentIndex < 0) return [];
  const currentDay = ordered[currentIndex];
  const baselineDays = ordered.slice(0, currentIndex).slice(-30);
  if (baselineDays.length < 3 || !currentDay.overall?.messages) return [];
  const cards = [];
  const topicKeys = new Set([
    ...baselineDays.flatMap((day) => day.topics.map((topic) => topic.key)),
    ...currentDay.topics.map((topic) => topic.key),
  ]);

  for (const topicKey of topicKeys) {
    const currentTopic = currentDay.topics.find((topic) => topic.key === topicKey)
      ?? emptyTopic(topicKey);
    const topicLabel = currentTopic.label
      ?? baselineDays.flatMap((day) => day.topics).find((topic) => topic.key === topicKey)?.label
      ?? topicKey;
    const rows = baselineDays.map((day) => {
      const topic = day.topics.find((item) => item.key === topicKey) ?? emptyTopic(topicKey);
      return {
        value: rate(topic.messages, day.overall.messages),
        messages: topic.messages,
        contributors: topic.contributors,
      };
    });
    const values = [
      ...rows.map((row) => row.value),
      rate(currentTopic.messages, currentDay.overall.messages),
    ];
    const card = buildCard({
      kind: 'topic_share',
      signalKey: `topic:${topicKey}`,
      signalLabel: topicLabel,
      trendDate,
      current: currentTopic,
      baselineRows: rows,
      values,
      currentValue: values.at(-1),
      minimumMessages,
      minimumContributors,
      zThreshold,
      impactForDirection: () => 'attention',
    });
    if (card) cards.push(card);
  }

  const overallSignals = [
    {
      key: 'sentiment:negative',
      label: 'Negative sentiment',
      numerator: 'negativeMessages',
      impact: (direction) => direction === 'rising' ? 'risk' : 'improvement',
    },
    {
      key: 'issues',
      label: 'Reported issues',
      numerator: 'issueMessages',
      impact: (direction) => direction === 'rising' ? 'risk' : 'improvement',
    },
    {
      key: 'questions',
      label: 'Questions',
      numerator: 'questionMessages',
      impact: () => 'attention',
    },
  ];
  for (const signal of overallSignals) {
    const rows = baselineDays.map((day) => ({
      value: rate(day.overall[signal.numerator], day.overall.messages),
      messages: day.overall.messages,
      contributors: day.overall.contributors,
    }));
    const currentValue = rate(
      currentDay.overall[signal.numerator],
      currentDay.overall.messages,
    );
    const values = [...rows.map((row) => row.value), currentValue];
    const card = buildCard({
      kind: 'rate',
      signalKey: signal.key,
      signalLabel: signal.label,
      trendDate,
      current: currentDay.overall,
      baselineRows: rows,
      values,
      currentValue,
      minimumMessages: minimumMessages * 2,
      minimumContributors,
      zThreshold,
      impactForDirection: signal.impact,
    });
    if (card) cards.push(card);
  }

  return cards.sort((left, right) => (
    right.confidence - left.confidence
    || Math.abs(right.robustZScore) - Math.abs(left.robustZScore)
    || left.signalKey.localeCompare(right.signalKey)
  ));
}
