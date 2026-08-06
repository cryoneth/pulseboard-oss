import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverEmergingTopics } from '../src/content-discovery.js';

test('discovers supported local topics without returning excerpts or identifiers', () => {
  const excerpts = [
    ['a', 'alpha', '2026-07-24T10:00:00Z', 'Execution latency causes order slippage'],
    ['b', 'beta', '2026-07-24T11:00:00Z', 'Order execution latency and slippage again'],
    ['c', 'gamma', '2026-07-24T12:00:00Z', 'Execution slippage appears during latency'],
    ['a', 'delta', '2026-07-24T13:00:00Z', 'Latency affects execution and order slippage'],
  ].map(([authorHash, channelId, createdAt, text], index) => ({
    id: index + 1,
    authorHash,
    channelId,
    createdAt,
    text,
    topics: [],
  }));

  const clusters = discoverEmergingTopics(excerpts);
  assert.equal(clusters.length, 1);
  assert.ok(clusters[0].keywords.some((term) => term.includes('latency')));
  assert.equal(clusters[0].contributorCount, 3);
  assert.equal('text' in clusters[0], false);
  assert.doesNotMatch(JSON.stringify(clusters), /alpha|beta|gamma|delta/);
});

test('suppresses low-support and already-classified content', () => {
  const lowSupport = [
    {
      authorHash: 'one',
      channelId: 'a',
      createdAt: '2026-07-24T10:00:00Z',
      text: 'Secret launch codename',
      topics: [],
    },
    {
      authorHash: 'one',
      channelId: 'b',
      createdAt: '2026-07-24T11:00:00Z',
      text: 'Secret launch codename',
      topics: [],
    },
    {
      authorHash: 'one',
      channelId: 'c',
      createdAt: '2026-07-24T12:00:00Z',
      text: 'Secret launch codename',
      topics: [],
    },
  ];
  assert.deepEqual(discoverEmergingTopics(lowSupport), []);
  assert.deepEqual(discoverEmergingTopics(lowSupport.map((row) => ({
    ...row,
    topics: ['known'],
  }))), []);
});
