import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContentTrendCards } from '../src/content-trends.js';

const day = (date, {
  total = 20,
  topicMessages = 2,
  contributors = 2,
  channels = 1,
  negativeMessages = 2,
  issueMessages = 1,
  questionMessages = 1,
} = {}) => ({
  date,
  overall: {
    messages: total,
    negativeMessages,
    issueMessages,
    questionMessages,
    contributors: 5,
    channels: 2,
  },
  topics: [{
    key: 'fees',
    label: 'Fees',
    messages: topicMessages,
    contributors,
    channels,
  }],
});

test('detects supported topic and sentiment spikes against historical share', () => {
  const series = [
    day('2026-07-20'),
    day('2026-07-21'),
    day('2026-07-22'),
    day('2026-07-23'),
    day('2026-07-24'),
    day('2026-07-25'),
    day('2026-07-26'),
    day('2026-07-27', {
      topicMessages: 12,
      contributors: 5,
      channels: 3,
      negativeMessages: 13,
    }),
  ];
  const cards = buildContentTrendCards({ series, trendDate: '2026-07-27' });

  const topic = cards.find((card) => card.signalKey === 'topic:fees');
  const sentiment = cards.find((card) => card.signalKey === 'sentiment:negative');
  assert.equal(topic.direction, 'rising');
  assert.equal(topic.currentValue, 0.6);
  assert.equal(topic.baseline7, 0.1);
  assert.ok(topic.confidence >= 0.8);
  assert.equal(sentiment.impact, 'risk');
});

test('suppresses low-breadth spikes and insufficient baselines', () => {
  const short = [
    day('2026-07-26'),
    day('2026-07-27', { topicMessages: 12, contributors: 1 }),
  ];
  assert.deepEqual(
    buildContentTrendCards({ series: short, trendDate: '2026-07-27' }),
    [],
  );

  const series = [
    day('2026-07-20'),
    day('2026-07-21'),
    day('2026-07-22'),
    day('2026-07-23'),
    day('2026-07-27', { topicMessages: 12, contributors: 1 }),
  ];
  assert.equal(
    buildContentTrendCards({ series, trendDate: '2026-07-27' })
      .some((card) => card.signalKey === 'topic:fees'),
    false,
  );
});
