import assert from 'node:assert/strict';
import test from 'node:test';
import { createChartSvg, createDailyCsv, formatDuration } from '../src/presentation.js';

test('creates safe chart and export output', () => {
  const series = [{ date: '2026-07-17', messages: 12, voiceSeconds: 180, joins: 1, leaves: 0, memberCount: 50 }];
  const svg = createChartSvg(series, 'messages', 'Test <Server>');
  assert.match(svg, /Test &lt;Server&gt;/);
  assert.doesNotMatch(svg, /Test <Server>/);
  const csv = createDailyCsv(series);
  assert.match(csv, /2026-07-17,12,3,1,0,50/);
  assert.equal(formatDuration(3660), '1h 1m');
});
