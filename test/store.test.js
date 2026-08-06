import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { StatsStore } from '../src/store.js';

test('records and summarizes activity within the selected period', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'discord-stats-'));
  const file = join(directory, 'stats.json');
  const store = new StatsStore(file);
  await store.load();

  await store.recordMessage('guild', 'alice', 'general', new Date('2026-07-16T12:00:00Z'));
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-07-15T12:00:00Z'));
  await store.recordMessage('guild', 'bob', 'random', new Date('2026-07-01T12:00:00Z'));
  await store.recordJoin('guild', new Date('2026-07-16T12:00:00Z'));

  const summary = store.summary('guild', 7, new Date('2026-07-16T18:00:00Z'));
  assert.equal(summary.messages, 2);
  assert.equal(summary.users.alice, 2);
  assert.equal(summary.users.bob, undefined);
  assert.equal(summary.channels.general, 2);
  assert.equal(summary.joins, 1);
  const persisted = await readFile(file, 'utf8');
  assert.doesNotThrow(() => JSON.parse(persisted));
});

test('forgetUser removes the member link but preserves anonymous totals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'discord-stats-'));
  const store = new StatsStore(join(directory, 'stats.json'));
  await store.load();
  const date = new Date('2026-07-16T12:00:00Z');
  await store.recordMessage('guild', 'alice', 'general', date);
  await store.recordMessage('guild', 'bob', 'general', date);

  const removed = await store.forgetUser('guild', 'alice');
  const summary = store.summary('guild', 1, date);
  assert.equal(removed, 1);
  assert.equal(summary.messages, 2);
  assert.equal(summary.users.alice, undefined);
  assert.equal(summary.users.bob, 1);
});

test('records voice, presence, activities, member count, and settings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'discord-stats-'));
  const store = new StatsStore(join(directory, 'stats.json'));
  await store.load();
  const date = new Date('2026-07-16T12:00:00Z');

  await store.recordVoice('guild', 'alice', 'lounge', 125, date);
  await store.recordStatus('guild', 'online', 60, date);
  await store.recordActivity('guild', 'alice', 'A Game', 90, date);
  await store.recordMemberCount('guild', 42, date);
  await store.updateSettings('guild', { lookback: 30, excludedChannels: ['quiet'] });

  const summary = store.summary('guild', 1, date);
  assert.equal(summary.voiceSeconds, 125);
  assert.equal(summary.voiceUsers.alice, 125);
  assert.equal(summary.voiceChannels.lounge, 125);
  assert.equal(summary.statuses.online, 60);
  assert.equal(summary.activities['A Game'], 90);
  assert.equal(summary.activityUsers.alice['A Game'], 90);
  assert.equal(summary.memberCount, 42);
  assert.equal(store.getSettings('guild').lookback, 30);
  assert.equal(store.isExcluded('guild', { channelId: 'quiet' }), true);
});

test('migrates version 1 data without losing message totals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'discord-stats-'));
  const file = join(directory, 'stats.json');
  await import('node:fs/promises').then(({ writeFile }) =>
    writeFile(file, JSON.stringify({
      version: 1,
      guilds: {
        guild: { days: { '2026-07-16': { messages: 3, joins: 1, leaves: 0, users: { alice: 3 }, channels: { general: 3 } } } },
      },
    })),
  );
  const store = new StatsStore(file);
  await store.load();
  const summary = store.summary('guild', 1, new Date('2026-07-16T12:00:00Z'));
  assert.equal(store.data.version, 2);
  assert.equal(summary.messages, 3);
  assert.equal(summary.voiceSeconds, 0);
  assert.equal(store.getSettings('guild').lookback, 7);
});
