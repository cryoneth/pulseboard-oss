import { createHash } from 'node:crypto';
import { normalizeContent } from './content-analysis.js';

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'and', 'any', 'are', 'because', 'been',
  'before', 'being', 'but', 'can', 'could', 'did', 'does', 'doing', 'email',
  'for', 'from', 'had', 'has', 'have', 'here', 'how', 'id', 'into', 'its',
  'just', 'link', 'mention', 'more', 'most', 'not', 'now', 'our', 'out',
  'over', 'please', 'really', 'should', 'some', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'too', 'under',
  'very', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'would', 'you', 'your',
]);

const rounded = (value) => Math.round((Number(value) || 0) * 10_000) / 10_000;

function messageTerms(text) {
  const tokens = normalizeContent(text)
    .split(' ')
    .filter((token) => /^\p{L}{3,}$/u.test(token) && !STOP_WORDS.has(token));
  const terms = [...tokens];
  for (const size of [2, 3]) {
    for (let index = 0; index <= tokens.length - size; index += 1) {
      terms.push(tokens.slice(index, index + size).join(' '));
    }
  }
  return terms;
}

function buildDocuments(excerpts, windowMinutes) {
  const groups = new Map();
  const windowMs = windowMinutes * 60_000;
  for (const row of excerpts) {
    if (row.topics?.length || !String(row.text ?? '').trim()) continue;
    const createdAt = new Date(row.createdAt);
    if (!Number.isFinite(createdAt.getTime())) continue;
    const bucket = Math.floor(createdAt.getTime() / windowMs);
    const key = `${row.channelId}:${bucket}`;
    const group = groups.get(key) ?? {
      channelKey: String(row.channelId),
      authors: new Set(),
      messageCount: 0,
      termCounts: new Map(),
      termAuthors: new Map(),
    };
    const terms = messageTerms(row.text);
    if (!terms.length) continue;
    group.messageCount += 1;
    if (row.authorHash) group.authors.add(row.authorHash);
    for (const term of terms) {
      group.termCounts.set(term, (group.termCounts.get(term) ?? 0) + 1);
      const authors = group.termAuthors.get(term) ?? new Set();
      if (row.authorHash) authors.add(row.authorHash);
      group.termAuthors.set(term, authors);
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

function vocabularyFor(documents, minimumDocuments, minimumContributors, maximumTerms = 300) {
  const stats = new Map();
  for (const document of documents) {
    for (const term of document.termCounts.keys()) {
      const value = stats.get(term) ?? {
        documents: 0,
        total: 0,
        authors: new Set(),
      };
      value.documents += 1;
      value.total += document.termCounts.get(term);
      for (const author of document.termAuthors.get(term) ?? []) value.authors.add(author);
      stats.set(term, value);
    }
  }
  return [...stats.entries()]
    .filter(([, value]) => (
      value.documents >= minimumDocuments
      && value.authors.size >= minimumContributors
    ))
    .sort((left, right) => (
      right[1].documents - left[1].documents
      || right[1].total - left[1].total
      || left[0].localeCompare(right[0])
    ))
    .slice(0, maximumTerms)
    .map(([term]) => term);
}

function tfIdfMatrix(documents, vocabulary) {
  const documentFrequency = vocabulary.map((term) => (
    documents.reduce((count, document) => (
      count + (document.termCounts.has(term) ? 1 : 0)
    ), 0)
  ));
  return documents.map((document) => vocabulary.map((term, index) => {
    const count = document.termCounts.get(term) ?? 0;
    if (!count) return 0;
    const termFrequency = 1 + Math.log(count);
    const inverseDocumentFrequency = Math.log(
      (1 + documents.length) / (1 + documentFrequency[index]),
    ) + 1;
    return termFrequency * inverseDocumentFrequency;
  }));
}

function deterministicValue(row, column, salt) {
  const hash = createHash('sha256')
    .update(`${row}:${column}:${salt}`)
    .digest()
    .readUInt32BE(0);
  return 0.1 + (hash % 900) / 1_000;
}

function factorize(matrix, topics, iterations = 45) {
  const rows = matrix.length;
  const columns = matrix[0]?.length ?? 0;
  const epsilon = 1e-9;
  const weights = Array.from({ length: rows }, (_, row) => (
    Array.from({ length: topics }, (_, topic) => deterministicValue(row, topic, 'w'))
  ));
  const components = Array.from({ length: topics }, (_, topic) => (
    Array.from({ length: columns }, (_, column) => deterministicValue(topic, column, 'h'))
  ));

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (let topic = 0; topic < topics; topic += 1) {
      for (let column = 0; column < columns; column += 1) {
        let numerator = 0;
        let denominator = 0;
        for (let row = 0; row < rows; row += 1) {
          numerator += weights[row][topic] * matrix[row][column];
          let reconstructed = 0;
          for (let inner = 0; inner < topics; inner += 1) {
            reconstructed += weights[row][inner] * components[inner][column];
          }
          denominator += weights[row][topic] * reconstructed;
        }
        components[topic][column] *= numerator / Math.max(epsilon, denominator);
      }
    }
    for (let row = 0; row < rows; row += 1) {
      for (let topic = 0; topic < topics; topic += 1) {
        let numerator = 0;
        let denominator = 0;
        for (let column = 0; column < columns; column += 1) {
          numerator += matrix[row][column] * components[topic][column];
          let reconstructed = 0;
          for (let inner = 0; inner < topics; inner += 1) {
            reconstructed += weights[row][inner] * components[inner][column];
          }
          denominator += reconstructed * components[topic][column];
        }
        weights[row][topic] *= numerator / Math.max(epsilon, denominator);
      }
    }
  }
  return { weights, components };
}

export function discoverEmergingTopics(excerpts, {
  windowMinutes = 30,
  minimumDocuments = 3,
  minimumContributors = 3,
  maximumTopics = 6,
} = {}) {
  const documents = buildDocuments(excerpts, windowMinutes);
  if (documents.length < minimumDocuments) return [];
  const vocabulary = vocabularyFor(
    documents,
    Math.min(2, minimumDocuments),
    minimumContributors,
  );
  if (vocabulary.length < 2) return [];
  const matrix = tfIdfMatrix(documents, vocabulary);
  const topicCount = Math.max(
    1,
    Math.min(
      maximumTopics,
      vocabulary.length,
      Math.round(Math.sqrt(documents.length / 2)),
    ),
  );
  const { weights, components } = factorize(matrix, topicCount);
  const assignments = weights.map((row) => {
    let selected = 0;
    for (let topic = 1; topic < row.length; topic += 1) {
      if (row[topic] > row[selected]) selected = topic;
    }
    return selected;
  });
  const clusters = [];
  for (let topic = 0; topic < topicCount; topic += 1) {
    const selected = documents.filter((_, index) => assignments[index] === topic);
    const authors = new Set(selected.flatMap((document) => [...document.authors]));
    if (selected.length < minimumDocuments || authors.size < minimumContributors) continue;
    const keywords = components[topic]
      .map((weight, index) => ({ term: vocabulary[index], weight }))
      .filter((entry) => entry.weight > 0)
      .sort((left, right) => right.weight - left.weight || left.term.localeCompare(right.term))
      .slice(0, 6)
      .map((entry) => entry.term);
    if (!keywords.length) continue;
    const messageCount = selected.reduce(
      (total, document) => total + document.messageCount,
      0,
    );
    const channelCount = new Set(selected.map((document) => document.channelKey)).size;
    const confidence = rounded(
      Math.min(1, selected.length / Math.max(1, minimumDocuments * 2)) * 0.35
      + Math.min(1, authors.size / Math.max(1, minimumContributors * 2)) * 0.35
      + Math.min(1, channelCount / 3) * 0.15
      + Math.min(1, keywords.length / 5) * 0.15,
    );
    if (confidence < 0.55) continue;
    const label = keywords.slice(0, 3).join(' · ').slice(0, 160);
    const clusterKey = createHash('sha256')
      .update(keywords.slice(0, 4).sort().join('|'))
      .digest('hex')
      .slice(0, 24);
    clusters.push({
      schemaVersion: 1,
      clusterKey,
      label,
      keywords,
      documentCount: selected.length,
      messageCount,
      contributorCount: authors.size,
      channelCount,
      confidence,
      method: 'tfidf_nmf',
    });
  }
  return clusters
    .sort((left, right) => (
      right.messageCount - left.messageCount
      || right.confidence - left.confidence
      || left.clusterKey.localeCompare(right.clusterKey)
    ))
    .slice(0, maximumTopics);
}
