import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { analyzeContent, encryptContent } from '../src/content-analysis.js';
import { SqliteStatsStore } from '../src/sqlite-store.js';

const boundedInteger = (name, fallback, minimum, maximum) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback;
};

const memberCount = boundedInteger('CAPACITY_MEMBERS', 10_000, 100, 50_000);
const messageCount = boundedInteger('CAPACITY_MESSAGES', 100_000, 1_000, 2_000_000);
const contentCount = boundedInteger('CAPACITY_CONTENT_MESSAGES', 10_000, 0, 250_000);
const minimumMessageRate = boundedInteger(
  'CAPACITY_MIN_MESSAGE_WRITES_PER_SECOND',
  1_000,
  100,
  100_000,
);
const maximumQueryMs = boundedInteger('CAPACITY_MAX_QUERY_MS', 2_000, 100, 30_000);
const DAY_MS = 86_400_000;
const benchmarkNow = new Date('2026-07-27T12:00:00.000Z');
const reviewKey = Buffer.alloc(32, 7);

const measure = async (callback) => {
  const started = performance.now();
  const value = await callback();
  return { value, ms: performance.now() - started };
};

const rate = (count, milliseconds) => Math.round(count / (milliseconds / 1_000));
const directory = await mkdtemp(join(tmpdir(), 'pulseboard-capacity-'));
const databasePath = join(directory, 'capacity.sqlite');
const store = new SqliteStatsStore(databasePath);

try {
  await store.load();
  const memberSync = await measure(async () => {
    for (let index = 0; index < memberCount; index += 1) {
      await store.syncMember('capacity-guild', `user-${index}`, {
        firstSeen: benchmarkNow,
        currentRoles: ['member'],
      });
    }
  });
  const messageWrites = await measure(async () => {
    for (let index = 0; index < messageCount; index += 1) {
      const activeDay = Math.floor(index / memberCount) % 30;
      await store.recordMessage(
        'capacity-guild',
        `user-${index % memberCount}`,
        `channel-${index % 100}`,
        new Date(benchmarkNow.getTime() - activeDay * DAY_MS),
      );
    }
  });
  const contentWrites = await measure(async () => {
    for (let index = 0; index < contentCount; index += 1) {
      const analysis = analyzeContent(
        index % 2
          ? 'The deposit completed successfully.'
          : 'The withdrawal is delayed and needs help.',
      );
      await store.recordContentAnalysis(
        'capacity-guild',
        `channel-${index % 100}`,
        analysis,
        benchmarkNow,
        {
          messageId: `content-message-${index}`,
          userId: `user-${index % memberCount}`,
        },
      );
      await store.recordMemberReviewEvidence({
        guildId: 'capacity-guild',
        userId: `user-${index % memberCount}`,
        messageId: `content-message-${index}`,
        channelId: `channel-${index % 100}`,
        sentiment: analysis.sentiment,
        sentimentScore: analysis.sentimentScore,
        flags: analysis.flags,
        topics: analysis.topics,
        issueState: analysis.issueState,
        evidence: analysis.evidence,
        analysisVersion: analysis.analysisVersion,
        ...encryptContent(
          index % 2
            ? 'The deposit completed successfully.'
            : 'The withdrawal is delayed and needs help.',
          reviewKey,
        ),
        createdAt: benchmarkNow,
        expiresAt: new Date(benchmarkNow.getTime() + DAY_MS),
      });
    }
  });
  const profileQuery = await measure(() => store.listMemberProfiles(
    'capacity-guild',
    memberCount,
    { includeRoleHistory: false },
  ));
  const kpiQuery = await measure(() => store.kpiReport(
    'capacity-guild',
    30,
    benchmarkNow,
  ));
  const reviewQueueQuery = await measure(() => store.listContentRiskMembers(
    'capacity-guild',
    7,
    benchmarkNow,
    25,
  ));
  const audienceQuery = await measure(() => store.queryMemberAudience(
    'capacity-guild',
    {
      periodA: { from: '2026-06-28', to: '2026-07-27', minMessages: 1 },
      periodB: { from: '2026-07-28', to: '2026-08-26', maxMessages: 0 },
      member: { state: 'active' },
      comparison: {},
      sort: 'aMessages',
      direction: 'desc',
      limit: 100,
      offset: 0,
      asOf: '2026-08-26',
    },
  ));
  const reviewEvidenceRows = Number(store.database.prepare(`
    SELECT COUNT(*) AS count FROM content_member_review_evidence
  `).get().count);
  const databaseSize = (await stat(databasePath)).size;
  const results = {
    target: {
      members: memberCount,
      messages: messageCount,
      contentMessages: contentCount,
      reviewEvidence: contentCount,
    },
    memberSync: {
      perSecond: rate(memberCount, memberSync.ms),
      milliseconds: Math.round(memberSync.ms),
    },
    messageWrites: {
      perSecond: rate(messageCount, messageWrites.ms),
      milliseconds: Math.round(messageWrites.ms),
    },
    contentAnalysis: {
      perSecond: contentCount ? rate(contentCount, contentWrites.ms) : null,
      milliseconds: Math.round(contentWrites.ms),
    },
    profileQuery: {
      rows: profileQuery.value.length,
      milliseconds: Math.round(profileQuery.ms),
    },
    kpiQuery: {
      activeMembers: kpiQuery.value.engagement.activeMembers,
      milliseconds: Math.round(kpiQuery.ms),
    },
    reviewQueueQuery: {
      rows: reviewQueueQuery.value.length,
      milliseconds: Math.round(reviewQueueQuery.ms),
    },
    audienceQuery: {
      matchingMembers: audienceQuery.value.total,
      pageRows: audienceQuery.value.rows.length,
      milliseconds: Math.round(audienceQuery.ms),
    },
    reviewEvidenceRows,
    databaseMegabytes: Number((databaseSize / 1_048_576).toFixed(1)),
  };
  const failures = [];
  if (results.messageWrites.perSecond < minimumMessageRate) {
    failures.push(
      `Message throughput was below ${minimumMessageRate.toLocaleString()}/second.`,
    );
  }
  if (results.profileQuery.rows !== memberCount) {
    failures.push(`Only ${results.profileQuery.rows} of ${memberCount} profiles were returned.`);
  }
  if (results.profileQuery.milliseconds > maximumQueryMs) {
    failures.push(`Profile query exceeded ${maximumQueryMs} ms.`);
  }
  if (results.kpiQuery.milliseconds > maximumQueryMs) {
    failures.push(`KPI query exceeded ${maximumQueryMs} ms.`);
  }
  if (results.reviewQueueQuery.milliseconds > maximumQueryMs) {
    failures.push(`Review queue query exceeded ${maximumQueryMs} ms.`);
  }
  if (results.audienceQuery.matchingMembers !== memberCount) {
    failures.push(
      `Audience query matched ${results.audienceQuery.matchingMembers} of ${memberCount} members.`,
    );
  }
  if (results.audienceQuery.milliseconds > maximumQueryMs) {
    failures.push(`Audience query exceeded ${maximumQueryMs} ms.`);
  }
  if (results.reviewEvidenceRows !== contentCount) {
    failures.push(
      `Only ${results.reviewEvidenceRows} of ${contentCount} review evidence rows were stored.`,
    );
  }
  console.log(JSON.stringify({ passed: failures.length === 0, failures, ...results }, null, 2));
  if (failures.length) process.exitCode = 1;
} finally {
  store.close();
  await rm(directory, { recursive: true, force: true });
}
