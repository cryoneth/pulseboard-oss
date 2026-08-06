import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  normalizeKpiSettings,
  previousIsoWeek,
} from '../src/kpis.js';
import { SqliteStatsStore } from '../src/sqlite-store.js';

const NOW = new Date('2026-07-31T12:00:00.000Z');

async function member(store, userId, firstSeen) {
  await store.syncMember('guild', userId, {
    firstSeen: new Date(firstSeen),
    currentRoles: [],
    observedAt: new Date(firstSeen),
    source: 'test',
  });
}

test('calculates activation, engagement, retention, and lifecycle KPIs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-kpis-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();

  await member(store, 'alice', '2026-06-01T09:00:00Z');
  await member(store, 'bob', '2026-07-10T09:00:00Z');
  await member(store, 'carol', '2026-07-20T09:00:00Z');
  await member(store, 'dana', '2026-07-29T09:00:00Z');
  await member(store, 'risk', '2026-06-01T09:00:00Z');
  await member(store, 'dormant', '2026-06-01T09:00:00Z');
  await member(store, 'churned', '2026-05-01T09:00:00Z');

  await store.recordMessage('guild', 'alice', 'general', new Date('2026-06-01T10:00:00Z'));
  for (let index = 0; index < 3; index += 1) {
    await store.recordMessage('guild', 'alice', 'general', new Date(`2026-07-25T10:0${index}:00Z`));
  }
  for (let index = 0; index < 2; index += 1) {
    await store.recordMessage('guild', 'alice', 'projects', new Date(`2026-07-26T10:0${index}:00Z`));
  }

  await store.recordMessage('guild', 'bob', 'general', new Date('2026-07-11T10:00:00Z'));
  await store.recordMessage('guild', 'bob', 'general', new Date('2026-07-12T10:00:00Z'));
  await store.recordMessage('guild', 'bob', 'general', new Date('2026-07-17T10:00:00Z'));
  await store.recordMessage('guild', 'risk', 'general', new Date('2026-07-20T10:00:00Z'));
  await store.recordMessage('guild', 'dormant', 'general', new Date('2026-07-10T10:00:00Z'));
  await store.recordMessage('guild', 'churned', 'general', new Date('2026-06-01T10:00:00Z'));

  const report = store.kpiReport('guild', 30, NOW);
  assert.equal(report.period.start, '2026-07-02');
  assert.equal(report.engagement.meaningfulMembers, 1);
  assert.equal(report.engagement.reactivatedMembers, 1);
  assert.equal(report.activation.joined, 3);
  assert.equal(report.activation.eligible, 2);
  assert.equal(report.activation.activated, 1);
  assert.equal(report.activation.pending, 1);
  assert.equal(report.activation.rate, 50);
  assert.deepEqual(
    report.retention.map(({ day, eligible, retained }) => ({ day, eligible, retained })),
    [
      { day: 1, eligible: 3, retained: 1 },
      { day: 7, eligible: 2, retained: 1 },
      { day: 30, eligible: 0, retained: 0 },
    ],
  );
  assert.equal(report.segments.active, 1);
  assert.equal(report.segments.atRisk, 2);
  assert.equal(report.segments.dormant, 1);
  assert.equal(report.segments.churned, 1);
  assert.equal(report.segments.neverActivated, 2);
  assert.ok(report.audience.wau <= report.audience.mau);
  assert.ok(report.cohorts.length > 0);
  assert.equal(JSON.stringify(report).includes('alice'), false);
  const exported = store.exportGuild('guild', 30, NOW);
  assert.equal(exported.schema_version, 4);
  assert.equal(exported.kpis.engagement.meaningfulMembers, 1);
  store.close();
});

test('normalizes KPI thresholds and preserves immutable KPI snapshots', async () => {
  assert.deepEqual(previousIsoWeek(new Date('2026-08-03T12:00:00Z')), {
    weekStart: '2026-07-27',
    weekEnd: '2026-08-02',
  });
  const settings = normalizeKpiSettings({
    activeWindowDays: 20,
    atRiskAfterDays: 5,
    churnedAfterDays: 10,
    alertDropPercent: 500,
  });
  assert.equal(settings.atRiskAfterDays, 21);
  assert.equal(settings.churnedAfterDays, 22);
  assert.equal(settings.alertDropPercent, 100);

  const directory = await mkdtemp(join(tmpdir(), 'pulseboard-weekly-'));
  const store = new SqliteStatsStore(join(directory, 'stats.sqlite'));
  await store.load();
  await member(store, 'alice', '2026-07-01T09:00:00Z');
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-07-28T10:00:00Z'));

  const first = store.archiveWeeklySnapshot('guild', new Date('2026-08-03T12:00:00Z'));
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-08-01T10:00:00Z'));
  const second = store.archiveWeeklySnapshot('guild', new Date('2026-08-03T12:00:00Z'));
  const firstDaily = store.archiveDailySnapshot('guild', new Date('2026-08-03T12:00:00Z'));
  await store.recordMessage('guild', 'alice', 'general', new Date('2026-08-02T10:00:00Z'));
  const secondDaily = store.archiveDailySnapshot('guild', new Date('2026-08-03T12:00:00Z'));

  assert.equal(first.weekStart, '2026-07-27');
  assert.equal(first.report.engagement.messages, 1);
  assert.equal(second.report.engagement.messages, 1);
  assert.equal(store.listWeeklySnapshots('guild').length, 1);
  assert.equal(firstDaily.snapshotDate, '2026-08-02');
  assert.equal(firstDaily.report.engagement.messages, 2);
  assert.equal(secondDaily.report.engagement.messages, 2);
  assert.equal(store.listDailySnapshots('guild').length, 1);
  assert.equal(JSON.stringify(first).includes('alice'), false);
  assert.equal(JSON.stringify(firstDaily).includes('alice'), false);
  store.close();
});
