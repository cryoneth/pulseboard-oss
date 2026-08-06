import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIENCE_GOALS,
  audienceGoal,
  audiencePresetQuery,
  audienceQueryParams,
  normalizeAudienceQuery,
} from '../src/audience-query.js';

test('normalizes bookmarkable audience ranges and preserves zero thresholds', () => {
  const query = normalizeAudienceQuery(
    new URLSearchParams({
      aFrom: '2026-05-01',
      aTo: '2026-05-31',
      aMinMessages: '10',
      bFrom: '2026-06-01',
      bTo: '2026-06-30',
      bMaxMessages: '0',
      maxBPercentOfA: '25',
      state: 'active',
      pageSize: '100',
    }),
    new Date('2026-07-29T12:00:00Z'),
  );

  assert.equal(query.periodA.minMessages, 10);
  assert.equal(query.periodB.maxMessages, 0);
  assert.equal(query.comparison.maxBPercentOfA, 25);
  assert.equal(query.limit, 100);
  const serialized = audienceQueryParams(query);
  assert.equal(serialized.get('bMaxMessages'), '0');
  assert.equal(serialized.get('maxBPercentOfA'), '25');
});

test('assigns each audience goal an honest time model', () => {
  assert.equal(AUDIENCE_GOALS.active.periods, 'single');
  assert.equal(AUDIENCE_GOALS.quiet.periods, 'single');
  assert.equal(AUDIENCE_GOALS.contributors_left.periods, 'single');
  assert.equal(AUDIENCE_GOALS.lapsed.periods, 'compare');
  assert.equal(AUDIENCE_GOALS.declining.periods, 'compare');
  assert.equal(AUDIENCE_GOALS.growing.periods, 'compare');
  assert.equal(AUDIENCE_GOALS.reactivated.periods, 'compare');
  assert.equal(AUDIENCE_GOALS.core.periods, 'compare');
  assert.equal(AUDIENCE_GOALS.new_engaged.periods, 'cohort');
  assert.equal(AUDIENCE_GOALS.new_low.periods, 'cohort');
  assert.equal(audienceGoal('unactivated').key, 'new_low');
  assert.equal(audienceGoal('unknown').key, 'custom');
});

test('provides one-period, comparison, and join-cohort presets', () => {
  const now = new Date('2026-07-29T12:00:00Z');
  const active = audiencePresetQuery('active', now);
  assert.equal(active.periodA.minMessages, null);
  assert.equal(active.periodB.minMessages, 10);
  assert.equal(active.sort, 'bMessages');

  const quiet = audiencePresetQuery('quiet', now);
  assert.equal(quiet.periodB.maxMessages, 0);
  assert.equal(quiet.sort, 'lastMessage');
  assert.equal(quiet.direction, 'asc');

  const contributorsLeft = audiencePresetQuery('contributors_left', now);
  assert.equal(contributorsLeft.member.state, 'left');
  assert.equal(contributorsLeft.periodB.minMessages, 10);

  const lapsed = audiencePresetQuery('lapsed', now);
  assert.equal(lapsed.periodA.from, '2026-05-31');
  assert.equal(lapsed.periodA.to, '2026-06-29');
  assert.equal(lapsed.periodB.from, '2026-06-30');
  assert.equal(lapsed.periodB.to, '2026-07-29');
  assert.equal(lapsed.periodA.minMessages, 10);
  assert.equal(lapsed.periodB.maxMessages, 0);

  const declining = audiencePresetQuery('declining', now);
  assert.equal(declining.periodA.minMessages, 10);
  assert.equal(declining.comparison.maxBPercentOfA, 25);

  const reactivated = audiencePresetQuery('reactivated', now);
  assert.equal(reactivated.periodA.maxMessages, 0);
  assert.equal(reactivated.periodB.minMessages, 5);

  const consistent = audiencePresetQuery('core', now);
  assert.equal(consistent.periodA.minMessages, 10);
  assert.equal(consistent.periodB.minMessages, 10);

  const growing = audiencePresetQuery('growing', now);
  assert.equal(growing.periodA.minMessages, 5);
  assert.equal(growing.comparison.minBPercentOfA, 150);

  const newEngaged = audiencePresetQuery('new_engaged', now);
  assert.equal(newEngaged.member.joinedFrom, '2026-06-30');
  assert.equal(newEngaged.member.joinedTo, '2026-07-29');
  assert.equal(newEngaged.periodB.minMessages, 5);

  const newLow = audiencePresetQuery('new_low', now);
  assert.equal(newLow.member.joinedFrom, '2026-06-30');
  assert.equal(newLow.member.joinedTo, '2026-07-29');
  assert.equal(newLow.periodB.maxMessages, 1);
});

test('join-cohort dates always follow its visible activity period', () => {
  const query = normalizeAudienceQuery(
    new URLSearchParams({
      goal: 'new_low',
      bFrom: '2026-07-01',
      bTo: '2026-07-14',
      joinedFrom: '2020-01-01',
      joinedTo: '2020-01-31',
    }),
    new Date('2026-07-29T12:00:00Z'),
  );
  assert.equal(query.member.joinedFrom, '2026-07-01');
  assert.equal(query.member.joinedTo, '2026-07-14');
});
