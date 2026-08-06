import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeContent,
  CONTENT_ANALYSIS_VERSION,
  decryptContent,
  encryptContent,
  parseEncryptionKey,
  redactContent,
  shouldQueueForAi,
} from '../src/content-analysis.js';

test('matches configurable topics once per message', () => {
  const result = analyzeContent(
    'My stop-loss failed after the deposit and I was charged two fees.',
  );

  assert.deepEqual(result.topics, ['deposits', 'fees', 'stop_loss']);
  assert.equal(result.sentiment, 'negative');
  assert.equal(result.issueState, 'issue');
  assert.equal(result.analysisVersion, CONTENT_ANALYSIS_VERSION);
  assert.equal(result.language, 'en');
  assert.ok(result.confidence.overall > 0 && result.confidence.overall <= 1);
});

test('handles negation and resolved issue language', () => {
  const broken = analyzeContent('The stop loss is not working.');
  assert.equal(broken.sentiment, 'negative');
  assert.equal(broken.issueState, 'issue');

  const fixed = analyzeContent('The stop loss issue is fixed and working now, thanks.');
  assert.equal(fixed.sentiment, 'positive');
  assert.equal(fixed.issueState, 'resolved');
});

test('uses word boundaries and supports custom definitions', () => {
  const definitions = [{
    key: 'fees',
    label: 'Fees',
    terms: ['fee'],
  }];

  assert.deepEqual(analyzeContent('A coffee arrived.', definitions).topics, []);
  assert.deepEqual(analyzeContent('The fee was high.', definitions).topics, ['fees']);
});

test('marks unsupported or unclear languages as undetermined', () => {
  const result = analyzeContent('Necesito ayuda con mi cuenta.');
  assert.equal(result.language, 'und');
  assert.equal(result.classificationStatus, 'unknown');
  assert.equal(analyzeContent('アカウントを確認してください').language, 'und');
});

test('handles emoji, Discord shorthand, spam, scam, and custom rules', () => {
  assert.equal(analyzeContent('Awesome fix, ty! 🎉').sentiment, 'positive');
  assert.equal(analyzeContent('WTF, this is broken!! 👎').sentiment, 'negative');
  assert.deepEqual(
    analyzeContent('Free money, click here and DM me now.').flags,
    ['spam'],
  );
  assert.deepEqual(
    analyzeContent('Guaranteed returns if you share your seed phrase.').flags,
    ['scam'],
  );
  assert.deepEqual(
    analyzeContent('This fucking platform is broken.').flags,
    ['profanity'],
  );
  assert.deepEqual(
    analyzeContent('Withdraw now, the platform is going bankrupt.').flags,
    ['fud'],
  );
  assert.deepEqual(
    analyzeContent('The platform is not going bankrupt.').flags,
    [],
  );
  assert.equal(
    analyzeContent(
      'The matching engine is frozen.',
      undefined,
      { issueTerms: ['matching engine is frozen'] },
    ).issueState,
    'issue',
  );
  assert.deepEqual(
    analyzeContent(
      'The chart is doomed.',
      undefined,
      { fudTerms: ['chart is doomed'] },
    ).flags,
    ['fud'],
  );
});

test('classifies short crypto community messages and contextual FUD', () => {
  const messages = [
    'fuck this project',
    'what is this shit',
    'the team is scammers',
    "they're scam",
    'dont like them',
    'they should rug',
    'leave this projecr',
    'what are you doing tonight',
    'this project is awesome',
    'another message another gift',
    'how do fees work',
  ].map((message) => analyzeContent(message));

  assert.deepEqual(
    messages.reduce((counts, result) => ({
      ...counts,
      [result.sentiment]: counts[result.sentiment] + 1,
    }), { positive: 0, neutral: 0, negative: 0 }),
    { positive: 1, neutral: 3, negative: 7 },
  );
  assert.equal(messages.every((result) => result.language === 'en'), true);
  assert.equal(messages.filter((result) => result.flags.includes('profanity')).length, 2);
  assert.equal(messages.filter((result) => result.flags.includes('fud')).length, 4);
  assert.equal(messages.filter((result) => result.flags.includes('scam')).length, 0);
  assert.deepEqual(messages.at(-1).topics, ['fees']);
});

test('recognizes crypto sentiment while excluding educational and negated FUD', () => {
  for (const message of [
    'Bullish on this legit project and its strong community.',
    'Mass adoption and organic growth are looking great.',
    'Diamond hands, we are going to the moon.',
  ]) {
    assert.equal(analyzeContent(message).sentiment, 'positive');
  }

  for (const message of [
    'The protocol was hacked and liquidity drained.',
    'This token is worthless vaporware.',
    'The project is insolvent and the team is dumping.',
  ]) {
    assert.equal(analyzeContent(message).sentiment, 'negative');
  }

  assert.deepEqual(analyzeContent('This is a scam and the team will rug.').flags, ['fud']);
  assert.deepEqual(analyzeContent('They will rug everyone.').flags, ['fud']);
  assert.deepEqual(analyzeContent('The team is dumping.').flags, ['fud']);
  assert.deepEqual(analyzeContent('Claim your airdrop now.').flags, ['spam']);
  assert.deepEqual(
    analyzeContent('Guaranteed profit if you validate your wallet.').flags,
    ['scam'],
  );
  assert.deepEqual(analyzeContent('How to avoid a rug pull.').flags, []);
  assert.equal(analyzeContent('How to avoid a rug pull.').sentiment, 'neutral');
  assert.deepEqual(analyzeContent('The project is not a scam.').flags, []);
  assert.deepEqual(analyzeContent('I am bearish on the market.').flags, []);
  assert.deepEqual(analyzeContent('People keep calling this FUD.').flags, []);
});

test('returns explainable local evidence without changing classification output', () => {
  const result = analyzeContent(
    'This fucking project is going to zero and the team will rug.',
  );

  assert.equal(result.sentiment, 'negative');
  assert.deepEqual(result.flags, ['profanity', 'fud']);
  assert.ok(result.evidence.sentiment.negative.includes('going to zero'));
  assert.ok(result.evidence.flags.profanity.includes('fucking'));
  assert.ok(result.evidence.flags.fud.includes('going to zero'));
  assert.ok(result.evidence.flags.fud.includes('team will rug'));
});

test('redacts identifiers before excerpts leave the host', () => {
  const redacted = redactContent(
    'Email me at trader@example.com or ping <@123456789012345678> https://example.com/123',
  );

  assert.equal(redacted, 'Email me at [email] or ping [mention] [link]');
});

test('encrypts queued excerpts using authenticated encryption', () => {
  const key = parseEncryptionKey(Buffer.alloc(32, 7).toString('base64'));
  const encrypted = encryptContent('deposit issue', key);

  assert.notEqual(encrypted.ciphertext.toString('utf8'), 'deposit issue');
  assert.equal(decryptContent(encrypted, key), 'deposit issue');
  assert.throws(
    () => decryptContent(encrypted, Buffer.alloc(32, 8)),
  );
});

test('always queues high-signal messages and bounds neutral sampling', () => {
  const signal = analyzeContent('My withdrawal failed.');
  assert.equal(shouldQueueForAi(signal, 'message-1', 0), true);

  const neutral = analyzeContent('Hello everyone.');
  assert.equal(shouldQueueForAi(neutral, 'message-2', 0), false);
  assert.equal(shouldQueueForAi(neutral, 'message-2', 100), true);
});
