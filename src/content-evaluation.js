import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeContent,
  CONTENT_ANALYSIS_VERSION,
} from './content-analysis.js';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONTENT_EVALUATION_FIXTURE = resolve(
  moduleDirectory,
  '../test/fixtures/content-evaluation.json',
);

const rounded = (value) => Math.round((Number(value) || 0) * 10_000) / 10_000;

function binaryMetrics({ truePositive, falsePositive, falseNegative }) {
  const precision = truePositive + falsePositive
    ? truePositive / (truePositive + falsePositive)
    : 0;
  const recall = truePositive + falseNegative
    ? truePositive / (truePositive + falseNegative)
    : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    truePositive,
    falsePositive,
    falseNegative,
    precision: rounded(precision),
    recall: rounded(recall),
    f1: rounded(f1),
  };
}

function evaluateMultiLabel(expectedValues, predictedValues) {
  const labels = [...new Set([...expectedValues.flat(), ...predictedValues.flat()])].sort();
  const totals = { truePositive: 0, falsePositive: 0, falseNegative: 0 };
  const byLabel = Object.fromEntries(labels.map((label) => {
    const counts = { truePositive: 0, falsePositive: 0, falseNegative: 0 };
    for (let index = 0; index < expectedValues.length; index += 1) {
      const expected = new Set(expectedValues[index]);
      const predicted = new Set(predictedValues[index]);
      if (expected.has(label) && predicted.has(label)) counts.truePositive += 1;
      if (!expected.has(label) && predicted.has(label)) counts.falsePositive += 1;
      if (expected.has(label) && !predicted.has(label)) counts.falseNegative += 1;
    }
    totals.truePositive += counts.truePositive;
    totals.falsePositive += counts.falsePositive;
    totals.falseNegative += counts.falseNegative;
    return [label, binaryMetrics(counts)];
  }));
  const exactMatches = expectedValues.filter((expected, index) => (
    [...expected].sort().join('\u0000') === [...predictedValues[index]].sort().join('\u0000')
  )).length;
  return {
    exactMatch: rounded(exactMatches / Math.max(1, expectedValues.length)),
    micro: binaryMetrics(totals),
    byLabel,
  };
}

function evaluateCategory(expectedValues, predictedValues) {
  const labels = [...new Set([...expectedValues, ...predictedValues])].sort();
  const byLabel = Object.fromEntries(labels.map((label) => {
    const counts = { truePositive: 0, falsePositive: 0, falseNegative: 0 };
    for (let index = 0; index < expectedValues.length; index += 1) {
      if (expectedValues[index] === label && predictedValues[index] === label) {
        counts.truePositive += 1;
      } else if (expectedValues[index] !== label && predictedValues[index] === label) {
        counts.falsePositive += 1;
      } else if (expectedValues[index] === label && predictedValues[index] !== label) {
        counts.falseNegative += 1;
      }
    }
    return [label, binaryMetrics(counts)];
  }));
  const correct = expectedValues.filter((value, index) => value === predictedValues[index]).length;
  const macroF1 = labels.reduce((total, label) => total + byLabel[label].f1, 0)
    / Math.max(1, labels.length);
  return {
    accuracy: rounded(correct / Math.max(1, expectedValues.length)),
    macroF1: rounded(macroF1),
    byLabel,
  };
}

export async function loadContentEvaluationFixture(path = DEFAULT_CONTENT_EVALUATION_FIXTURE) {
  const fixture = JSON.parse(await readFile(path, 'utf8'));
  if (fixture.schemaVersion !== 1 || !Array.isArray(fixture.cases) || !fixture.cases.length) {
    throw new Error('Content evaluation fixture must use schemaVersion 1 and contain cases.');
  }
  return fixture;
}

export function evaluateContentCases(cases, {
  analyze = analyzeContent,
  now = () => performance.now(),
} = {}) {
  if (!Array.isArray(cases) || !cases.length) {
    throw new Error('Provide at least one content evaluation case.');
  }
  const predictions = [];
  const durations = [];
  for (const entry of cases) {
    const startedAt = now();
    const result = analyze(entry.text);
    durations.push(Math.max(0, now() - startedAt));
    predictions.push(result);
  }
  const sortedDurations = [...durations].sort((left, right) => left - right);
  const p95Index = Math.max(0, Math.ceil(sortedDurations.length * 0.95) - 1);
  const totalMs = durations.reduce((total, value) => total + value, 0);
  return {
    schemaVersion: 1,
    analysisVersion: CONTENT_ANALYSIS_VERSION,
    evaluatedMessages: cases.length,
    topics: evaluateMultiLabel(
      cases.map((entry) => entry.expected.topics),
      predictions.map((entry) => entry.topics),
    ),
    riskFlags: evaluateMultiLabel(
      cases.map((entry) => entry.expected.flags ?? []),
      predictions.map((entry) => entry.flags ?? []),
    ),
    sentiment: evaluateCategory(
      cases.map((entry) => entry.expected.sentiment),
      predictions.map((entry) => entry.sentiment),
    ),
    issueState: evaluateCategory(
      cases.map((entry) => entry.expected.issueState),
      predictions.map((entry) => entry.issueState),
    ),
    language: evaluateCategory(
      cases.map((entry) => entry.expected.language),
      predictions.map((entry) => entry.language),
    ),
    processing: {
      totalMs: rounded(totalMs),
      averageMs: rounded(totalMs / cases.length),
      p95Ms: rounded(sortedDurations[p95Index]),
    },
  };
}

async function main() {
  const fixturePath = process.argv[2]
    ? resolve(process.cwd(), process.argv[2])
    : DEFAULT_CONTENT_EVALUATION_FIXTURE;
  const fixture = await loadContentEvaluationFixture(fixturePath);
  const report = evaluateContentCases(fixture.cases);
  process.stdout.write(`${JSON.stringify({
    dataset: {
      schemaVersion: fixture.schemaVersion,
      description: fixture.description,
      synthetic: fixture.synthetic === true,
    },
    ...report,
  }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
