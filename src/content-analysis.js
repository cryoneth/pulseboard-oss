import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

export const CONTENT_ANALYSIS_VERSION = 4;

export const DEFAULT_TOPIC_DEFINITIONS = Object.freeze([
  {
    key: 'deposits',
    label: 'Deposits',
    terms: ['deposit', 'deposits', 'fund account', 'funding account', 'top up', 'top-up'],
  },
  {
    key: 'fees',
    label: 'Fees',
    terms: ['fee', 'fees', 'commission', 'commissions', 'charged', 'pricing'],
  },
  {
    key: 'stop_loss',
    label: 'Stop loss',
    terms: ['stop loss', 'stop-loss', 'stoploss', 'sl order'],
  },
  {
    key: 'withdrawals',
    label: 'Withdrawals',
    terms: ['withdraw', 'withdrawal', 'withdrawals', 'cash out', 'payout'],
  },
  {
    key: 'verification',
    label: 'Verification',
    terms: ['verification', 'verify account', 'identity check', 'kyc', 'proof of address'],
  },
  {
    key: 'platform_issues',
    label: 'Platform issues',
    terms: ['platform issue', 'app issue', 'site issue', 'outage', 'downtime', 'not loading'],
  },
]);

const POSITIVE_WORDS = new Map([
  ['adoption', 1],
  ['amazing', 2],
  ['awesome', 2],
  ['audited', 1],
  ['breakout', 1],
  ['buidl', 1],
  ['building', 1],
  ['bullish', 1],
  ['excellent', 2],
  ['fixed', 2],
  ['good', 1],
  ['great', 2],
  ['helpful', 1],
  ['legit', 2],
  ['like', 1],
  ['love', 2],
  ['mooning', 2],
  ['partnership', 1],
  ['recovered', 1],
  ['resolved', 2],
  ['secure', 1],
  ['smooth', 1],
  ['solved', 2],
  ['thx', 1],
  ['thanks', 1],
  ['transparent', 1],
  ['ty', 1],
  ['undervalued', 1],
  ['utility', 1],
  ['working', 1],
]);

const NEGATIVE_WORDS = new Map([
  ['abandoned', -2],
  ['awful', -2],
  ['bad', -1],
  ['bankrupt', -3],
  ['bankruptcy', -3],
  ['bearish', -1],
  ['broken', -2],
  ['charged', -1],
  ['collapse', -2],
  ['collapsed', -2],
  ['collapsing', -2],
  ['complaint', -2],
  ['compromised', -2],
  ['confusing', -1],
  ['crash', -2],
  ['crashed', -2],
  ['crashing', -2],
  ['dead', -2],
  ['delayed', -1],
  ['drained', -3],
  ['draining', -2],
  ['dumping', -1],
  ['downtime', -2],
  ['error', -2],
  ['exploit', -2],
  ['exploited', -3],
  ['fail', -2],
  ['failed', -2],
  ['failing', -2],
  ['fake', -2],
  ['fraud', -3],
  ['fraudulent', -3],
  ['frustrating', -2],
  ['hacked', -3],
  ['hate', -2],
  ['honeypot', -3],
  ['insolvent', -3],
  ['insolvency', -3],
  ['issue', -1],
  ['lost', -2],
  ['manipulated', -2],
  ['manipulation', -2],
  ['missing', -1],
  ['outage', -2],
  ['ponzi', -3],
  ['problem', -2],
  ['rekt', -2],
  ['rejected', -2],
  ['rug', -3],
  ['rugged', -3],
  ['rugging', -3],
  ['rugpull', -3],
  ['scam', -3],
  ['scammer', -3],
  ['scammers', -3],
  ['scamming', -3],
  ['stuck', -2],
  ['stolen', -3],
  ['terrible', -2],
  ['vaporware', -3],
  ['worthless', -3],
  ['wtf', -2],
  ['wrong', -1],
]);

const POSITIVE_PHRASES = new Map([
  ['all time high', 2],
  ['bull run', 2],
  ['buy the dip', 1],
  ['diamond hands', 1],
  ['great utility', 2],
  ['legit project', 2],
  ['mass adoption', 2],
  ['organic growth', 1],
  ['strong community', 2],
  ['strong project', 2],
  ['to the moon', 2],
]);

const NEGATIVE_PHRASES = new Map([
  ['cant withdraw', -3],
  ['cannot withdraw', -3],
  ['do not like', -1],
  ['dont like', -1],
  ['fuck this', -2],
  ['funds are locked', -3],
  ['funds are missing', -3],
  ['going to zero', -3],
  ['is shit', -2],
  ['leave this project', -2],
  ['leave this projecr', -2],
  ['liquidity is gone', -3],
  ['no liquidity', -2],
  ['team cannot be trusted', -3],
  ['this shit', -2],
  ['withdrawals are frozen', -3],
]);

const NEGATIONS = new Set([
  'aint',
  'cannot',
  'cant',
  'didnt',
  'doesnt',
  'dont',
  'isnt',
  'never',
  'no',
  'not',
  'wasnt',
  'wont',
]);

const INTENSIFIERS = new Set(['extremely', 'fucking', 'really', 'so', 'totally', 'very']);
const POSITIVE_EMOJIS = new Set(['😀', '😃', '😄', '😁', '😊', '😍', '🥳', '❤️', '❤', '👍', '✅', '🎉']);
const NEGATIVE_EMOJIS = new Set(['😞', '😟', '😠', '😡', '🤬', '😭', '💔', '👎', '❌', '🚨']);
const ENGLISH_HINTS = new Set([
  'a',
  'account',
  'airdrop',
  'am',
  'and',
  'another',
  'are',
  'bad',
  'bankrupt',
  'been',
  'bearish',
  'broken',
  'bullish',
  'can',
  'charged',
  'click',
  'coin',
  'could',
  'crypto',
  'deposit',
  'did',
  'doing',
  'does',
  'dont',
  'error',
  'fee',
  'fixed',
  'for',
  'free',
  'from',
  'fud',
  'gift',
  'guaranteed',
  'good',
  'great',
  'has',
  'have',
  'hello',
  'help',
  'how',
  'i',
  'in',
  'is',
  'it',
  'leave',
  'like',
  'message',
  'my',
  'money',
  'not',
  'of',
  'on',
  'please',
  'problem',
  'project',
  'projecr',
  'returns',
  'rug',
  'scam',
  'scammer',
  'scammers',
  'share',
  'should',
  'team',
  'thanks',
  'that',
  'the',
  'them',
  'they',
  'theyre',
  'this',
  'token',
  'tonight',
  'to',
  'verification',
  'wallet',
  'was',
  'what',
  'when',
  'where',
  'why',
  'withdrawal',
  'with',
  'working',
]);
const ISSUE_TERMS = [
  'issue',
  'problem',
  'bug',
  'broken',
  'fail',
  'failed',
  'failing',
  'error',
  'stuck',
  'delayed',
  'rejected',
  'not working',
  'wont work',
  'didnt trigger',
  'did not trigger',
  'missing',
  'not loading',
  'outage',
  'downtime',
];
const RESOLVED_TERMS = [
  'fixed',
  'resolved',
  'solved',
  'sorted',
  'working now',
  'works now',
  'no longer',
  'refunded',
];
const QUESTION_STARTS = [
  'can',
  'could',
  'did',
  'do',
  'does',
  'how',
  'is',
  'should',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'would',
];
const SPAM_TERMS = [
  'airdrop link',
  'claim airdrop',
  'claim now',
  'claim your airdrop',
  'click here',
  'dm me',
  'free money',
  'join my telegram',
  'limited offer',
  'message me',
  'presale live',
  'promo code',
  'whitelist spot',
];
const SCAM_TERMS = [
  'double your',
  'guaranteed profit',
  'guaranteed returns',
  'pay activation fee',
  'private key',
  'recovery phrase',
  'seed phrase',
  'send crypto',
  'send funds',
  'send me crypto',
  'send tokens',
  'validate your wallet',
  'verify your wallet',
  'wallet validation',
  'wallet verification',
];
const PROFANITY_TERMS = [
  'asshole',
  'bastard',
  'bitch',
  'bullshit',
  'crap',
  'cunt',
  'dumbass',
  'dickhead',
  'fuck',
  'fucked',
  'fucker',
  'fucking',
  'idiot',
  'moron',
  'motherfucker',
  'prick',
  'retard',
  'retarded',
  'shit',
  'shitty',
  'wtf',
];
const FUD_TERMS = [
  'abandoned project',
  'bank run',
  'bankruptcy is coming',
  'cant withdraw',
  'cannot withdraw',
  'collapse is coming',
  'contract was exploited',
  'dead project',
  'devs are dumping',
  'devs disappeared',
  'devs rugged',
  'everyone is losing money',
  'exit scam',
  'fake project',
  'funds are gone',
  'funds are locked',
  'funds are missing',
  'funds were stolen',
  'get out now',
  'get out of this project',
  'get your money out',
  'going bankrupt',
  'going insolvent',
  'going to zero',
  'insider dumping',
  'leave this project',
  'leave this projecr',
  'liquidity drained',
  'liquidity is gone',
  'liquidity pulled',
  'liquidity removed',
  'no liquidity',
  'platform is dead',
  'platform is dying',
  'project is a scam',
  'project is dead',
  'project is finished',
  'project is worthless',
  'protocol was hacked',
  'pump and dump',
  'rug pull',
  'rug incoming',
  'rug soon',
  'rugpull',
  'rugged everyone',
  'sell everything',
  'sell now',
  'slow rug',
  'soft rug',
  'team are scammers',
  'team cannot be trusted',
  'team disappeared',
  'team dumping',
  'team is a scam',
  'team is dumping',
  'team is scam',
  'team is scammers',
  'team removed liquidity',
  'team rugged',
  'team will rug',
  'they are lying',
  'they are scammers',
  'they should rug',
  'they stole our money',
  'they will rug',
  'theyre scam',
  'theyre scammers',
  'this is a scam',
  'this will crash',
  'token is worthless',
  'vaporware',
  'wallet was hacked',
  'withdraw everything',
  'withdraw now',
  'withdrawals are frozen',
  'withdrawals are paused',
];

export const DEFAULT_CONTENT_RULES = Object.freeze({
  issueTerms: Object.freeze([...ISSUE_TERMS]),
  resolvedTerms: Object.freeze([...RESOLVED_TERMS]),
  questionStarts: Object.freeze([...QUESTION_STARTS]),
  spamTerms: Object.freeze([...SPAM_TERMS]),
  scamTerms: Object.freeze([...SCAM_TERMS]),
  profanityTerms: Object.freeze([...PROFANITY_TERMS]),
  fudTerms: Object.freeze([...FUD_TERMS]),
});

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roundConfidence = (value) => Math.round(
  Math.max(0, Math.min(1, Number(value) || 0)) * 100,
) / 100;

export function normalizeContent(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replaceAll(/[’']/g, '')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replaceAll(/\s+/g, ' ');
}

function containsTerm(normalized, term) {
  const wanted = normalizeContent(term);
  if (!wanted) return false;
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(wanted).replaceAll(' ', '\\s+')}(?=$|[^\\p{L}\\p{N}])`,
    'iu',
  ).test(normalized);
}

function lastTermIndex(normalized, terms) {
  return Math.max(-1, ...terms.map((term) => normalized.lastIndexOf(normalizeContent(term))));
}

function sentimentAnalysis(normalized, original) {
  const tokens = normalized.split(' ').filter(Boolean);
  let score = 0;
  const positive = [];
  const negative = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const value = POSITIVE_WORDS.get(tokens[index]) ?? NEGATIVE_WORDS.get(tokens[index]) ?? 0;
    if (!value) continue;
    if (value < 0 && isEducationalTerm(normalized, tokens[index])) continue;
    const previous = tokens.slice(Math.max(0, index - 3), index);
    const negationToken = [...previous].reverse().find((token) => NEGATIONS.has(token));
    const negated = Boolean(negationToken);
    const intensified = previous.at(-1) && INTENSIFIERS.has(previous.at(-1));
    const contribution = value * (negated ? -0.75 : 1) * (intensified ? 1.5 : 1);
    score += contribution;
    (contribution > 0 ? positive : negative).push(
      negated ? `${negationToken} ${tokens[index]}` : tokens[index],
    );
  }
  for (const [phrase, value] of [...POSITIVE_PHRASES, ...NEGATIVE_PHRASES]) {
    if (!matchesSentimentTerm(normalized, phrase)) continue;
    score += value;
    (value > 0 ? positive : negative).push(phrase);
  }
  for (const emoji of [...String(original ?? '')]) {
    if (POSITIVE_EMOJIS.has(emoji)) {
      score += 1.5;
      positive.push('positive emoji');
    }
    if (NEGATIVE_EMOJIS.has(emoji)) {
      score -= 1.5;
      negative.push('negative emoji');
    }
  }
  if (score && /!{2,}/.test(String(original ?? ''))) score *= 1.2;
  return {
    score: Math.round(score * 100) / 100,
    matches: {
      positive: [...new Set(positive)],
      negative: [...new Set(negative)],
    },
  };
}

const configuredTerms = (defaults, values) => [
  ...new Set([
    ...defaults,
    ...(Array.isArray(values) ? values : []),
  ].map((value) => String(value ?? '').trim()).filter(Boolean)),
];

function contentRules(rules = {}) {
  return {
    issueTerms: configuredTerms(ISSUE_TERMS, rules.issueTerms),
    resolvedTerms: configuredTerms(RESOLVED_TERMS, rules.resolvedTerms),
    questionStarts: configuredTerms(QUESTION_STARTS, rules.questionStarts),
    spamTerms: configuredTerms(SPAM_TERMS, rules.spamTerms),
    scamTerms: configuredTerms(SCAM_TERMS, rules.scamTerms),
    profanityTerms: configuredTerms(PROFANITY_TERMS, rules.profanityTerms),
    fudTerms: configuredTerms(FUD_TERMS, rules.fudTerms),
  };
}

function isNegatedTerm(normalized, wanted) {
  const expression = escapeRegExp(wanted).replaceAll(' ', '\\s+');
  return new RegExp(
    `(?:^|\\s)(?:not|isnt|arent|wasnt|no|never|without)\\s+(?:any\\s+|an?\\s+)?${expression}(?=$|\\s)`,
    'iu',
  ).test(normalized);
}

function isEducationalTerm(normalized, wanted) {
  const expression = escapeRegExp(wanted).replaceAll(' ', '\\s+');
  return new RegExp(
    `(?:^|\\s)(?:what\\s+is|what\\s+does|definition\\s+of|meaning\\s+of|how\\s+to|ways\\s+to|learn\\s+to|avoid|avoiding|detect|detecting|explain|explaining|prevent|preventing|spot|spotting|understand|understanding)\\s+(?:any\\s+|an?\\s+|the\\s+)?${expression}(?=$|\\s)`,
    'iu',
  ).test(normalized);
}

function matchesSentimentTerm(normalized, term) {
  const wanted = normalizeContent(term);
  if (!wanted || !containsTerm(normalized, wanted)) return false;
  return !isNegatedTerm(normalized, wanted);
}

function matchesContextualTerm(normalized, term) {
  const wanted = normalizeContent(term);
  if (!wanted || !containsTerm(normalized, wanted)) return false;
  return !isNegatedTerm(normalized, wanted) && !isEducationalTerm(normalized, wanted);
}

export function extractLinkDomains(content) {
  const domains = [];
  for (const match of String(content ?? '').matchAll(/https?:\/\/[^\s<>()]+/giu)) {
    try {
      const hostname = new URL(match[0]).hostname.toLocaleLowerCase('en').replace(/^www\./, '');
      if (hostname) domains.push(hostname);
    } catch {
      // Invalid links do not contribute to domain metrics.
    }
  }
  return [...new Set(domains)];
}

function detectLanguage(normalized, {
  hasDomainSignal = false,
  hasStrongHeuristicSignal = false,
} = {}) {
  const tokens = normalized.split(' ').filter(Boolean);
  if (!tokens.length) return { language: 'und', confidence: 1 };
  const letters = [...normalized].filter((character) => /\p{L}/u.test(character));
  if (letters.some((character) => !/\p{Script=Latin}/u.test(character))) {
    return { language: 'und', confidence: 0.95 };
  }
  const hintCount = tokens.filter((token) => ENGLISH_HINTS.has(token)).length;
  if (
    hintCount >= 2
    || (hintCount >= 1 && hasDomainSignal)
    || hasStrongHeuristicSignal
  ) {
    return {
      language: 'en',
      confidence: roundConfidence(
        0.72 + Math.min(0.23, hintCount * 0.06) + (hasStrongHeuristicSignal ? 0.04 : 0),
      ),
    };
  }
  return {
    language: 'und',
    confidence: hintCount ? 0.55 : 0.65,
  };
}

export function analyzeContent(
  content,
  topicDefinitions = DEFAULT_TOPIC_DEFINITIONS,
  ruleOverrides = {},
) {
  const rules = contentRules(ruleOverrides);
  const normalized = normalizeContent(content);
  const { score, matches: sentimentMatches } = sentimentAnalysis(normalized, content);
  const issueIndex = lastTermIndex(normalized, rules.issueTerms);
  const resolvedIndex = lastTermIndex(normalized, rules.resolvedTerms);
  let issueState = 'none';
  if (issueIndex >= 0 || resolvedIndex >= 0) {
    issueState = resolvedIndex > issueIndex ? 'resolved' : 'issue';
  } else if (
    String(content).includes('?')
    || rules.questionStarts.some((term) => normalized.startsWith(`${normalizeContent(term)} `))
  ) {
    issueState = 'question';
  }
  const topics = topicDefinitions
    .filter((topic) => topic.enabled !== false)
    .filter((topic) => topic.terms.some((term) => containsTerm(normalized, term)))
    .map((topic) => topic.key);
  const sentiment = score >= 0.75 ? 'positive' : score <= -0.75 ? 'negative' : 'neutral';
  const spamTermMatches = rules.spamTerms.filter((term) => containsTerm(normalized, term));
  const scamTermMatches = rules.scamTerms.filter((term) => containsTerm(normalized, term));
  const profanityTermMatches = rules.profanityTerms
    .filter((term) => containsTerm(normalized, term));
  const fudTermMatches = rules.fudTerms
    .filter((term) => matchesContextualTerm(normalized, term));
  const hasLinkSpam = extractLinkDomains(content).length >= 3;
  const hasRepeatedWordSpam = /\b(\p{L}{2,})\b(?:\s+\1){3,}/iu.test(normalized);
  const flags = [
    ...(spamTermMatches.length
      || hasLinkSpam
      || hasRepeatedWordSpam
      ? ['spam']
      : []),
    ...(scamTermMatches.length ? ['scam'] : []),
    ...(profanityTermMatches.length ? ['profanity'] : []),
    ...(fudTermMatches.length ? ['fud'] : []),
  ];
  const languageResult = detectLanguage(normalized, {
    hasDomainSignal: Boolean(topics.length || score || issueState !== 'none'),
    hasStrongHeuristicSignal: Boolean(flags.length),
  });
  const confidence = {
    topics: topics.length ? 0.95 : 0.55,
    sentiment: sentiment === 'neutral'
      ? (score === 0 ? 0.6 : 0.5)
      : roundConfidence(0.72 + Math.min(0.23, Math.abs(score) * 0.07)),
    issueState: issueState === 'none' ? 0.6 : issueState === 'question' ? 0.85 : 0.9,
    language: languageResult.confidence,
    risk: flags.length ? 0.9 : 0.6,
  };
  confidence.overall = roundConfidence(
    Object.values(confidence).reduce((total, value) => total + value, 0)
      / Object.keys(confidence).length,
  );

  return {
    analysisVersion: CONTENT_ANALYSIS_VERSION,
    normalized,
    language: languageResult.language,
    classificationStatus: languageResult.language === 'en' ? 'classified' : 'unknown',
    confidence,
    flags,
    topics,
    sentiment,
    sentimentScore: score,
    issueState,
    evidence: {
      sentiment: sentimentMatches,
      flags: {
        spam: [
          ...spamTermMatches,
          ...(hasLinkSpam ? ['three or more links'] : []),
          ...(hasRepeatedWordSpam ? ['repeated word pattern'] : []),
        ],
        scam: scamTermMatches,
        profanity: profanityTermMatches,
        fud: fudTermMatches,
      },
    },
  };
}

export function redactContent(content, maximumLength = 600) {
  return String(content ?? '')
    .replaceAll(/https?:\/\/\S+/giu, '[link]')
    .replaceAll(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, '[email]')
    .replaceAll(/<[@#&]!?[0-9]+>/gu, '[mention]')
    .replaceAll(/\b[0-9]{13,20}\b/gu, '[id]')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, maximumLength);
}

export function shouldQueueForAi(analysis, messageId, samplePercent = 5) {
  if (
    analysis.topics.length
    || analysis.issueState !== 'none'
    || analysis.sentiment !== 'neutral'
    || analysis.flags?.length
  ) {
    return true;
  }
  const bucket = Number.parseInt(
    createHash('sha256').update(String(messageId)).digest('hex').slice(0, 8),
    16,
  ) % 100;
  return bucket < Math.max(0, Math.min(100, Number(samplePercent) || 0));
}

export function parseEncryptionKey(value) {
  if (!value) return null;
  const text = String(value).trim();
  const key = /^[a-f0-9]{64}$/i.test(text)
    ? Buffer.from(text, 'hex')
    : Buffer.from(text, 'base64');
  if (key.length !== 32) {
    throw new Error('CONTENT_ANALYSIS_KEY must decode to exactly 32 bytes.');
  }
  return key;
}

export function encryptContent(content, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

export function decryptContent({ ciphertext, iv, authTag }, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
