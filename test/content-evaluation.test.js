import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateContentCases,
  loadContentEvaluationFixture,
} from '../src/content-evaluation.js';

test('evaluates content classifiers without returning message bodies', async () => {
  const fixture = await loadContentEvaluationFixture();
  let timestamp = 0;
  const report = evaluateContentCases(fixture.cases, {
    now() {
      timestamp += 0.25;
      return timestamp;
    },
  });

  assert.equal(report.analysisVersion, 4);
  assert.equal(report.evaluatedMessages, fixture.cases.length);
  assert.ok(report.topics.micro.f1 >= 0 && report.topics.micro.f1 <= 1);
  assert.ok(report.riskFlags.micro.f1 >= 0 && report.riskFlags.micro.f1 <= 1);
  assert.ok(report.sentiment.accuracy >= 0 && report.sentiment.accuracy <= 1);
  assert.equal(report.processing.averageMs, 0.25);
  assert.doesNotMatch(JSON.stringify(report), /Necesito ayuda/);
});

test('calculates multi-label false positives and false negatives', () => {
  const cases = [
    {
      text: 'first',
      expected: {
        topics: ['fees'],
        sentiment: 'negative',
        issueState: 'issue',
        language: 'en',
      },
    },
    {
      text: 'second',
      expected: {
        topics: ['deposits'],
        sentiment: 'neutral',
        issueState: 'none',
        language: 'en',
      },
    },
  ];
  const predictions = [
    {
      topics: ['fees', 'withdrawals'],
      sentiment: 'negative',
      issueState: 'issue',
      language: 'en',
    },
    {
      topics: [],
      sentiment: 'neutral',
      issueState: 'none',
      language: 'en',
    },
  ];
  let index = 0;
  const report = evaluateContentCases(cases, {
    analyze: () => predictions[index++],
    now: () => 0,
  });

  assert.equal(report.topics.micro.truePositive, 1);
  assert.equal(report.topics.micro.falsePositive, 1);
  assert.equal(report.topics.micro.falseNegative, 1);
  assert.equal(report.sentiment.accuracy, 1);
});
