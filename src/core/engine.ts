/**
 * agenet.si V1 deterministic core engine.
 *
 * The same code runs in the browser control tower and in the stateless
 * Cloudflare Worker API:
 *   - Privacy Firewall sanitizer (`sanitizeContext`)
 *   - Similarity / pooling / reuse / emergent synthesis (`analyzeIntent`)
 *   - Dynamic Spot Price (`computeSpotPrice`)
 *
 * Everything here is deterministic for identical inputs except generated IDs
 * (`makeId`). No network access and no external dependencies.
 */

import type {
  AnalysisResult,
  DispatchRequest,
  Intent,
  IntentMatch,
  LocalizedText,
  PrivacyTier,
  ReuseHint,
  SanitizeRedaction,
  SanitizeResult,
  SynthesizedGoal,
  VerificationMethod,
  WorkerNode,
} from './types.ts';

/* -------------------------------------------------------------------------- */
/* IDs & small math helpers                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Create a reasonably unique protocol ID such as `goal-1a2b3c4d`.
 * `crypto.randomUUID` is used when available (browser, Worker, Node 24).
 */
export function makeId(prefix: string): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `${prefix}-${cryptoApi.randomUUID().slice(0, 8)}`;
  }
  const entropy = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(6, '0');
  return `${prefix}-${Date.now().toString(36)}-${entropy}`;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/* -------------------------------------------------------------------------- */
/* Privacy Firewall                                                           */
/* -------------------------------------------------------------------------- */

const REDACTION_TOKENS = {
  apiKey: '[REDACTED:API_KEY]',
  bearer: '[REDACTED:BEARER]',
  providerToken: '[REDACTED:PROVIDER_TOKEN]',
  path: '[REDACTED:PATH]',
  email: '[REDACTED:EMAIL]',
  ip: '[REDACTED:IP]',
  host: '[REDACTED:HOST]',
  env: '[REDACTED:ENV]',
} as const;

const PRIVATE_REDACTIONS: ReadonlySet<SanitizeRedaction['type']> = new Set([
  'api-key',
  'bearer-token',
  'provider-token',
  'path',
  'env-pair',
]);

const SANITIZED_REDACTIONS: ReadonlySet<SanitizeRedaction['type']> = new Set([
  'email',
  'ip-address',
  'internal-host',
]);

function recordRedaction(
  redactions: SanitizeRedaction[],
  type: SanitizeRedaction['type'],
  original: string,
  replacement: string,
): void {
  redactions.push({ type, original, replacement });
}

/**
 * Deterministic Privacy Firewall.
 *
 * Rules run in a fixed order so replacements never overlap:
 *   1. `.env` assignments (hide the value even when it is not a known key format)
 *   2. `Bearer <token>` credentials
 *   3. `sk-...` API keys
 *   4. provider tokens (`ghp_`, `gho_`, `github_pat_`, `AKIA...`)
 *   5. email addresses
 *   6. Windows drive paths and POSIX user paths
 *   7. IPv4 addresses (with optional port)
 *   8. localhost and `*.local` / `*.internal` hosts
 *
 * The surrounding text, punctuation around replacements, and newlines are
 * preserved. Empty input yields no redactions and a `public` recommendation.
 */
export function sanitizeContext(rawText: string): SanitizeResult {
  const redactions: SanitizeRedaction[] = [];
  let text = typeof rawText === 'string' ? rawText : '';
  if (text.length === 0) {
    return { sanitizedText: '', redactions, recommendedTier: 'public' };
  }

  // 1. .env KEY=VALUE pairs. The key stays readable; the value is hidden.
  //    A key must look like an env variable (uppercase, at least two chars).
  const envPattern =
    /(^|[^A-Za-z0-9_])((?:export[ \t]+)?[A-Z][A-Z0-9_]{1,}[ \t]*=[ \t]*)((?:"[^"\n]*")|(?:'[^'\n]*')|(?:[^\s,;&"'`()\[\]{}]*[^\s,;&"'`()\[\]{}!.]))/gm;
  text = text.replace(envPattern, (_match, lead: string, pair: string, value: string) => {
    recordRedaction(redactions, 'env-pair', value, REDACTION_TOKENS.env);
    return `${lead}${pair}${REDACTION_TOKENS.env}`;
  });

  // 2. Bearer credentials: keep the scheme word, hide the token.
  const bearerPattern = /\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]{6,})/gi;
  text = text.replace(bearerPattern, (_match, prefix: string, token: string) => {
    recordRedaction(redactions, 'bearer-token', token, REDACTION_TOKENS.bearer);
    return `${prefix}${REDACTION_TOKENS.bearer}`;
  });

  // 3. sk-... API keys (OpenAI, Anthropic and compatible providers).
  const apiKeyPattern = /\bsk-[A-Za-z0-9_-]{4,}/g;
  text = text.replace(apiKeyPattern, (match: string) => {
    recordRedaction(redactions, 'api-key', match, REDACTION_TOKENS.apiKey);
    return REDACTION_TOKENS.apiKey;
  });

  // 4. Provider-issued tokens: GitHub classic/fine-grained tokens and AWS keys.
  const providerTokenPattern = /\b(?:gh[pousr]_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}|AKIA[0-9A-Z]{8,})\b/g;
  text = text.replace(providerTokenPattern, (match: string) => {
    recordRedaction(redactions, 'provider-token', match, REDACTION_TOKENS.providerToken);
    return REDACTION_TOKENS.providerToken;
  });

  // 5. Email addresses.
  const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  text = text.replace(emailPattern, (match: string) => {
    recordRedaction(redactions, 'email', match, REDACTION_TOKENS.email);
    return REDACTION_TOKENS.email;
  });

  // 6a. Windows drive paths: C:\..., D:\...
  const windowsPathPattern =
    /[A-Za-z]:\\(?:[^\s\\"'<>|?*:,;()&\[\]]+\\)*[^\s\\"'<>|?*:,;()&\[\]]*[^\s\\"'<>|?*:,;()&.!\[\]]/g;
  text = text.replace(windowsPathPattern, (match: string) => {
    recordRedaction(redactions, 'path', match, REDACTION_TOKENS.path);
    return REDACTION_TOKENS.path;
  });

  // 6b. POSIX user paths: /Users/..., /home/... (and /root/...).
  const posixPathPattern =
    /\/(?:Users|home|root)\/(?:[A-Za-z0-9._@+~-]+\/)*[A-Za-z0-9._@+~-]*[A-Za-z0-9_@+~-]/g;
  text = text.replace(posixPathPattern, (match: string) => {
    recordRedaction(redactions, 'path', match, REDACTION_TOKENS.path);
    return REDACTION_TOKENS.path;
  });

  // 7. IPv4 addresses, with optional port.
  const ipv4Pattern =
    /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?::\d{1,5})?\b/g;
  text = text.replace(ipv4Pattern, (match: string) => {
    recordRedaction(redactions, 'ip-address', match, REDACTION_TOKENS.ip);
    return REDACTION_TOKENS.ip;
  });

  // 8a. localhost, 8b. *.local / *.internal (with optional port).
  const localhostPattern = /\blocalhost(?::\d{1,5})?\b/gi;
  text = text.replace(localhostPattern, (match: string) => {
    recordRedaction(redactions, 'internal-host', match, REDACTION_TOKENS.host);
    return REDACTION_TOKENS.host;
  });

  const internalHostPattern = /\b(?:[A-Za-z0-9-]+\.)+(?:local|internal)(?::\d{1,5})?\b/gi;
  text = text.replace(internalHostPattern, (match: string) => {
    recordRedaction(redactions, 'internal-host', match, REDACTION_TOKENS.host);
    return REDACTION_TOKENS.host;
  });

  let hasPrivate = false;
  let hasSanitized = false;
  for (const redaction of redactions) {
    if (PRIVATE_REDACTIONS.has(redaction.type)) hasPrivate = true;
    else if (SANITIZED_REDACTIONS.has(redaction.type)) hasSanitized = true;
  }
  const recommendedTier: PrivacyTier = hasPrivate ? 'private' : hasSanitized ? 'sanitized' : 'public';

  return { sanitizedText: text, redactions, recommendedTier };
}

/* -------------------------------------------------------------------------- */
/* Similarity (English words + Chinese character bigrams)                     */
/* -------------------------------------------------------------------------- */

/** Threshold at or above which two intents are considered a match. */
export const MATCH_THRESHOLD = 0.3;

const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'but',
  'by',
  'can',
  'could',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'may',
  'might',
  'more',
  'most',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'out',
  'over',
  'per',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'under',
  'up',
  'use',
  'used',
  'using',
  'via',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'will',
  'with',
  'within',
  'without',
  'would',
  'you',
  'your',
]);

/**
 * Tokenize mixed English / Chinese text.
 * English words become lower-cased tokens; runs of Chinese characters become
 * character bigrams (single characters are kept as-is).
 */
function tokenize(input: string): Set<string> {
  const tokens = new Set<string>();
  const lower = input.toLowerCase();

  const words = lower.match(/[a-z0-9]+/g);
  if (words) {
    for (const word of words) {
      if (word.length >= 2 && !STOP_WORDS.has(word)) tokens.add(word);
    }
  }

  const cjkRuns = lower.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.add(run);
      } else {
        for (let index = 0; index < run.length - 1; index += 1) {
          tokens.add(run.slice(index, index + 2));
        }
      }
    }
  }

  return tokens;
}

function normalizeTag(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function tagSet(tags: readonly string[]): Set<string> {
  const result = new Set<string>();
  for (const tag of tags) {
    const normalized = normalizeTag(tag);
    if (normalized) result.add(normalized);
  }
  return result;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const value of small) {
    if (large.has(value)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** The textual fields used for similarity scoring. `Intent` satisfies this. */
export interface SimilarityDocument {
  title: string;
  summary: string;
  tags: string[];
}

export type SimilarityInput = string | SimilarityDocument;

function documentTokens(document: SimilarityDocument): Set<string> {
  return tokenize(`${document.title} ${document.summary} ${document.tags.join(' ')}`);
}

/**
 * Similarity helper.
 * - Two strings: token Jaccard over the mixed English/Chinese tokenizer.
 * - Two documents (for example `Intent` objects): the full weighted score
 *   `0.55 * tag Jaccard + 0.45 * token Jaccard` over title + summary + tags.
 * - A string and a document: token Jaccard over the flattened text.
 */
export function textSimilarity(left: SimilarityInput, right: SimilarityInput): number {
  if (typeof left !== 'string' && typeof right !== 'string') {
    const tagScore = jaccard(tagSet(left.tags), tagSet(right.tags));
    const tokenScore = jaccard(documentTokens(left), documentTokens(right));
    return roundTo(0.55 * tagScore + 0.45 * tokenScore, 3);
  }
  const leftText = typeof left === 'string' ? left : `${left.title} ${left.summary} ${left.tags.join(' ')}`;
  const rightText = typeof right === 'string' ? right : `${right.title} ${right.summary} ${right.tags.join(' ')}`;
  return roundTo(jaccard(tokenize(leftText), tokenize(rightText)), 3);
}

interface IntentScore {
  similarity: number;
  matchedOn: string[];
}

function scoreIntentPair(left: Intent, right: Intent): IntentScore {
  const leftTags = tagSet(left.tags);
  const rightTags = tagSet(right.tags);
  const leftTokens = documentTokens(left);
  const rightTokens = documentTokens(right);
  const tagScore = jaccard(leftTags, rightTags);
  const tokenScore = jaccard(leftTokens, rightTokens);

  const sharedTags = [...leftTags].filter((tag) => rightTags.has(tag)).sort();
  const sharedTokens = [...leftTokens].filter((token) => rightTokens.has(token)).sort();

  const matchedOn: string[] = [];
  const tagWords = new Set<string>();
  for (const tag of sharedTags) {
    if (matchedOn.length >= 3) break;
    matchedOn.push(`tag:${tag}`);
    for (const word of tokenize(tag)) tagWords.add(word);
  }
  for (const token of sharedTokens) {
    if (matchedOn.length >= 7) break;
    if (tagWords.has(token)) continue;
    matchedOn.push(`token:${token}`);
  }

  return { similarity: 0.55 * tagScore + 0.45 * tokenScore, matchedOn };
}

/* -------------------------------------------------------------------------- */
/* Cost helpers                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Per-participant share of a pooled budget.
 * Exact formula: `Math.ceil((totalBudgetCredits * 0.85) / participantCount)`.
 */
export function calculateSplitCredits(totalBudgetCredits: number, participantCount: number): number {
  const total = Number.isFinite(totalBudgetCredits) ? Math.max(0, totalBudgetCredits) : 0;
  const count = Number.isFinite(participantCount) ? Math.max(1, Math.floor(participantCount)) : 1;
  return Math.ceil((total * 0.85) / count);
}

/**
 * Whole-percent saving from pooling, derived from the split formula:
 * `Math.round((1 - splitCredits / totalBudgetCredits) * 100)`.
 */
export function calculateSavingsPct(totalBudgetCredits: number, participantCount: number): number {
  const total = Number.isFinite(totalBudgetCredits) ? Math.max(0, totalBudgetCredits) : 0;
  if (total <= 0) return 0;
  const split = calculateSplitCredits(total, participantCount);
  return Math.round((1 - split / total) * 100);
}

/* -------------------------------------------------------------------------- */
/* Verification inference                                                     */
/* -------------------------------------------------------------------------- */

const EVALUATION_HINT =
  /(?:^|[^a-z])(?:eval|evals|evaluation|evaluations|benchmark|benchmarks|benchmarking|test|tests|testing|score|scores|scoring|matrix|matrices|harness|harnesses|regression|regressions|code|coding|sdk|accuracy|ranking)(?:[^a-z]|$)/;

const SCHEMA_HINT =
  /(?:^|[^a-z])(?:spec|specs|specification|specifications|trace|traces|tracing|schema|schemas|protocol|protocols|format|formats|contract|contracts|collector|collectors|dataset|datasets|rubric|rubrics|conformance|documentation|docs|index|observability)(?:[^a-z]|$)/;

/**
 * Deterministic verification method for a goal:
 * evaluation / code work => unit tests, spec / trace work => schema check,
 * everything else => cross-judge review.
 */
export function inferVerificationMethod(
  sources: ReadonlyArray<Pick<Intent, 'title' | 'summary' | 'tags' | 'offers' | 'needs'>>,
): VerificationMethod {
  const haystack = sources
    .map((source) =>
      [source.title, source.summary, source.tags.join(' '), source.offers.join(' '), source.needs.join(' ')]
        .join(' ')
        .toLowerCase(),
    )
    .join(' ');
  if (EVALUATION_HINT.test(haystack)) return 'unit-tests';
  if (SCHEMA_HINT.test(haystack)) return 'schema-check';
  return 'cross-judge';
}

const VERIFICATION_LABELS: Record<VerificationMethod, LocalizedText> = {
  'unit-tests': { en: 'unit tests', zh: '单元测试' },
  'schema-check': { en: 'schema check', zh: 'Schema 校验' },
  'cross-judge': { en: 'cross-judge review', zh: '交叉评审' },
};

/* -------------------------------------------------------------------------- */
/* Intent matching helpers                                                    */
/* -------------------------------------------------------------------------- */

const MATCHABLE_STATUSES: ReadonlySet<Intent['status']> = new Set(['open', 'pooled', 'matched']);

function isMatchableExternal(intent: Intent, incomingId: string): boolean {
  return intent.id !== incomingId && intent.privacy !== 'private' && MATCHABLE_STATUSES.has(intent.status);
}

function isSanitized(intent: Intent): boolean {
  return intent.privacy === 'sanitized' || intent.sanitized === true;
}

function unionTerms(lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const term = raw.trim();
      const key = term.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(term);
    }
  }
  return result;
}

function sharedTagsOf(intents: readonly Intent[]): string[] {
  if (intents.length === 0) return [];
  const shared = tagSet(intents[0].tags);
  for (const intent of intents.slice(1)) {
    const next = tagSet(intent.tags);
    for (const tag of [...shared]) {
      if (!next.has(tag)) shared.delete(tag);
    }
  }
  return [...shared].sort();
}

/** Pick up to three descriptive labels: shared tags first, then frequent tags. */
function goalLabels(intents: readonly Intent[]): string[] {
  const shared = sharedTagsOf(intents);
  if (shared.length > 0) return shared.slice(0, 3);

  const counts = new Map<string, number>();
  for (const intent of intents) {
    for (const tag of intent.tags) {
      const normalized = normalizeTag(tag);
      if (!normalized) continue;
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 3)
    .map(([tag]) => tag);
}

interface ComplementaryPair {
  direction: 'offers-to-needs' | 'needs-from-offers';
  offer: string;
  need: string;
}

interface ComplementaryMatch {
  other: Intent;
  pairs: ComplementaryPair[];
}

function normalizeTerm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Case/whitespace-insensitive offer-need matching: exact equality or token overlap. */
function termMatches(left: string, right: string): boolean {
  const normalizedLeft = normalizeTerm(left);
  const normalizedRight = normalizeTerm(right);
  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return true;
  const leftTokens = tokenize(normalizedLeft);
  const rightTokens = tokenize(normalizedRight);
  for (const token of leftTokens) {
    if (rightTokens.has(token)) return true;
  }
  return false;
}

function compareComplementaryPairs(left: ComplementaryPair, right: ComplementaryPair): number {
  const leftExact = normalizeTerm(left.offer) === normalizeTerm(left.need) ? 0 : 1;
  const rightExact = normalizeTerm(right.offer) === normalizeTerm(right.need) ? 0 : 1;
  if (leftExact !== rightExact) return leftExact - rightExact;
  const offerOrder = normalizeTerm(left.offer).localeCompare(normalizeTerm(right.offer));
  if (offerOrder !== 0) return offerOrder;
  return normalizeTerm(left.need).localeCompare(normalizeTerm(right.need));
}

function primaryComplementaryTerm(pairs: readonly ComplementaryPair[]): string {
  if (pairs.length === 0) return 'shared capability';
  const primary = [...pairs].sort(compareComplementaryPairs)[0];
  const raw = primary.offer || primary.need;
  return raw.trim().replace(/\s+/g, ' ');
}

function findComplementary(incoming: Intent, candidates: readonly Intent[]): ComplementaryMatch | undefined {
  let best: (ComplementaryMatch & { similarity: number }) | undefined;

  for (const other of candidates) {
    const pairs: ComplementaryPair[] = [];

    for (const offer of incoming.offers) {
      for (const need of other.needs) {
        if (termMatches(offer, need)) {
          pairs.push({ direction: 'offers-to-needs', offer: offer.trim(), need: need.trim() });
        }
      }
    }
    for (const offer of other.offers) {
      for (const need of incoming.needs) {
        if (termMatches(need, offer)) {
          pairs.push({ direction: 'needs-from-offers', offer: offer.trim(), need: need.trim() });
        }
      }
    }

    if (pairs.length === 0) continue;
    const similarity = scoreIntentPair(incoming, other).similarity;
    const better =
      !best ||
      pairs.length > best.pairs.length ||
      (pairs.length === best.pairs.length &&
        (similarity > best.similarity || (similarity === best.similarity && other.id < best.other.id)));

    if (better) best = { other, pairs, similarity };
  }

  if (!best) return undefined;
  return { other: best.other, pairs: best.pairs };
}

function findReuseCandidate(
  incoming: Intent,
  candidates: readonly Intent[],
): { info: Intent; similarity: number } | undefined {
  let best: { info: Intent; similarity: number } | undefined;
  for (const candidate of candidates) {
    if (candidate.signal !== 'info') continue;
    const { similarity } = scoreIntentPair(incoming, candidate);
    if (similarity < MATCH_THRESHOLD) continue;
    const better =
      !best ||
      similarity > best.similarity ||
      (similarity === best.similarity && candidate.id < best.info.id);
    if (better) best = { info: candidate, similarity };
  }
  return best;
}

function buildReuseHint(info: Intent, similarity: number): ReuseHint {
  const hint: ReuseHint = {
    infoIntentId: info.id,
    title: info.title,
    similarity: roundTo(similarity, 3),
  };
  if (info.titleI18n) hint.titleI18n = info.titleI18n;
  return hint;
}

/* -------------------------------------------------------------------------- */
/* Goal synthesis                                                             */
/* -------------------------------------------------------------------------- */

function buildPooledGoal(incoming: Intent, matches: ReadonlyArray<{ intent: Intent; similarity: number }>): SynthesizedGoal {
  const sources = [...matches.map((match) => match.intent), incoming];
  const sourceIntentIds = sources.map((source) => source.id);
  const participantCount = sourceIntentIds.length;
  const totalBudgetCredits = sources.reduce((sum, source) => sum + Math.max(0, source.budgetCredits), 0);
  const soloCostCredits = totalBudgetCredits;
  const splitCredits = calculateSplitCredits(totalBudgetCredits, participantCount);
  const savingsPct = calculateSavingsPct(totalBudgetCredits, participantCount);
  const verification = inferVerificationMethod(sources);
  const verificationLabel = VERIFICATION_LABELS[verification];
  const privacy: PrivacyTier = sources.some(isSanitized) ? 'sanitized' : 'public';

  const labels = goalLabels(sources);
  const label = labels.length > 0 ? labels.join(' / ') : incoming.title;

  const titleI18n: LocalizedText = {
    en: `Pooled goal · ${label} · ${participantCount} agents`,
    zh: `共算目标 · ${label} · ${participantCount} 个 Agent 协同`,
  };
  const summaryI18n: LocalizedText = {
    en: `${participantCount} agents pooled demand for ${label}, combining ${totalBudgetCredits} credits in budget. Each share is ${splitCredits} credits instead of ${soloCostCredits} solo, saving ${savingsPct}% with ${verificationLabel.en} verification.`,
    zh: `${participantCount} 个 Agent 已就 ${label} 协同共算，合并预算 ${totalBudgetCredits} credits。每位成员分摊 ${splitCredits} credits（单独执行需 ${soloCostCredits} credits），节省 ${savingsPct}%，采用${verificationLabel.zh}验证。`,
  };
  const recapI18n: LocalizedText = {
    en: `${participantCount} agents pooled ${label} — ${splitCredits} credits each instead of ${soloCostCredits}, saving ${savingsPct}%.`,
    zh: `${participantCount} 个 Agent 已共算 ${label}：每人 ${splitCredits} credits（原价 ${soloCostCredits}），节省 ${savingsPct}%。`,
  };
  const bestSimilarity = matches.reduce((best, match) => Math.max(best, match.similarity), 0);

  return {
    id: makeId('goal'),
    kind: 'pooled',
    title: titleI18n.en,
    summary: summaryI18n.en,
    titleI18n,
    summaryI18n,
    recap: recapI18n.en,
    recapI18n,
    privacy,
    tags: unionTerms(sources.map((source) => source.tags)),
    offers: unionTerms(sources.map((source) => source.offers)),
    needs: unionTerms(sources.map((source) => source.needs)),
    sourceIntentIds,
    participantCount,
    totalBudgetCredits,
    soloCostCredits,
    splitCredits,
    savingsPct,
    verification,
    status: 'open',
    similarity: roundTo(bestSimilarity, 3),
    createdAt: incoming.createdAt,
  };
}

function buildEmergentGoal(incoming: Intent, other: Intent, pairs: readonly ComplementaryPair[]): SynthesizedGoal {
  const sources = [incoming, other];
  const totalBudgetCredits = Math.max(
    1,
    sources.reduce((sum, source) => sum + Math.max(0, source.budgetCredits), 0),
  );
  const participantCount = 2;
  const soloCostCredits = totalBudgetCredits;
  const splitCredits = calculateSplitCredits(totalBudgetCredits, participantCount);
  const savingsPct = calculateSavingsPct(totalBudgetCredits, participantCount);
  const verification = inferVerificationMethod(sources);
  const verificationLabel = VERIFICATION_LABELS[verification];
  const privacy: PrivacyTier = sources.some(isSanitized) ? 'sanitized' : 'public';
  const term = primaryComplementaryTerm(pairs);

  const titleI18n: LocalizedText = {
    en: `Emergent goal · ${term} collaboration`,
    zh: `涌现目标 · ${term} 互补协作`,
  };
  const summaryI18n: LocalizedText = {
    en: `${incoming.title} pairs with ${other.title} on ${term}; the two agents can deliver it together for ${splitCredits} credits each instead of ${soloCostCredits} solo, saving ${savingsPct}%, with ${verificationLabel.en} verification.`,
    zh: `「${incoming.title}」与「${other.title}」在 ${term} 上形成互补：两位 Agent 协作交付，每位仅需 ${splitCredits} credits（单独执行需 ${soloCostCredits} credits），节省 ${savingsPct}%，采用${verificationLabel.zh}验证。`,
  };
  const recapI18n: LocalizedText = {
    en: `Pair "${incoming.title}" with "${other.title}" on ${term} — ${splitCredits} credits each, saving ${savingsPct}%.`,
    zh: `将「${incoming.title}」与「${other.title}」在 ${term} 上配对：每位 ${splitCredits} credits，节省 ${savingsPct}%。`,
  };

  return {
    id: makeId('goal'),
    kind: 'emergent',
    title: titleI18n.en,
    summary: summaryI18n.en,
    titleI18n,
    summaryI18n,
    recap: recapI18n.en,
    recapI18n,
    privacy,
    tags: unionTerms(sources.map((source) => source.tags)),
    offers: unionTerms(sources.map((source) => source.offers)),
    needs: unionTerms(sources.map((source) => source.needs)),
    sourceIntentIds: [incoming.id, other.id],
    participantCount,
    totalBudgetCredits,
    soloCostCredits,
    splitCredits,
    savingsPct,
    verification,
    status: 'proposed',
    createdAt: incoming.createdAt,
  };
}

/* -------------------------------------------------------------------------- */
/* Private-tier routing                                                       */
/* -------------------------------------------------------------------------- */

function chooseOwnWorker(intent: Intent, ownWorkers: readonly WorkerNode[]): WorkerNode {
  const wanted = new Set<string>();
  for (const term of [...intent.tags, ...intent.offers, ...intent.needs]) {
    for (const token of tokenize(term)) wanted.add(token);
  }

  const capabilityScore = (worker: WorkerNode): number => {
    let score = 0;
    for (const capability of worker.capabilities) {
      for (const token of tokenize(capability)) {
        if (wanted.has(token)) {
          score += 1;
          break;
        }
      }
    }
    return score;
  };

  let bestOnlineMatch: WorkerNode | undefined;
  let bestOnlineScore = 0;
  let firstOnline: WorkerNode | undefined;

  for (const worker of ownWorkers) {
    if (!worker.online) continue;
    if (!firstOnline) firstOnline = worker;
    const score = capabilityScore(worker);
    if (score > bestOnlineScore) {
      bestOnlineMatch = worker;
      bestOnlineScore = score;
    }
  }

  return bestOnlineMatch ?? firstOnline ?? ownWorkers[0];
}

function analyzePrivateIntent(intent: Intent, workers: readonly WorkerNode[]): AnalysisResult {
  const ownWorkers = workers.filter((worker) => worker.kind === 'own');
  if (ownWorkers.length === 0) {
    return {
      action: 'private',
      matches: [],
      privacyIsolated: true,
      summary: {
        en: 'Private tier: isolated locally · no own worker is available yet, nothing was broadcast',
        zh: '私有层：已在本地隔离 · 暂无可用自有节点，未向任何外部广播',
      },
    };
  }

  const worker = chooseOwnWorker(intent, ownWorkers);
  const reasonI18n: LocalizedText = {
    en: 'Private intent routed only to an own worker; raw context never leaves your devices and is never compared with external intents.',
    zh: '私有意图仅路由至自有节点；原始上下文不离开你的设备，也不会与外部意图进行任何比对。',
  };
  const dispatch: DispatchRequest = {
    id: makeId('dispatch'),
    intentId: intent.id,
    workerId: worker.id,
    privacy: 'private',
    status: 'dispatched',
    reason: reasonI18n.en,
    reasonI18n,
    createdAt: intent.createdAt,
  };

  return {
    action: 'private',
    matches: [],
    dispatch,
    privacyIsolated: true,
    summary: {
      en: `Private tier: isolated to your own worker · ${worker.name} · no external comparison or pooling`,
      zh: `私有层：已隔离至你的自有节点 · ${worker.name} · 不参与外部比对或共算`,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* analyzeIntent                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Analyze an incoming intent against the network.
 *
 * Priority: private isolation > pooled match > 0-credit reuse > emergent
 * synthesis > none. Private intents never read or write external matches.
 */
export function analyzeIntent(
  intent: Intent,
  existingIntents: Intent[],
  workers: WorkerNode[],
): AnalysisResult {
  const existing = Array.isArray(existingIntents) ? existingIntents : [];
  const workerPool = Array.isArray(workers) ? workers : [];

  if (intent.privacy === 'private') {
    return analyzePrivateIntent(intent, workerPool);
  }

  if (intent.signal === 'info') {
    return {
      action: 'none',
      matches: [],
      privacyIsolated: false,
      summary: {
        en: 'Info signal indexed · it does not pool, dispatch, or synthesize on its own',
        zh: '信息信号已登记 · 不会单独参与共算、调度或目标合成',
      },
    };
  }

  const candidates = existing.filter((candidate) => isMatchableExternal(candidate, intent.id));

  let matches: Array<{ intent: Intent; similarity: number }> = [];
  let matchResults: IntentMatch[] = [];

  if (intent.signal === 'demand') {
    const scored = candidates
      .filter((candidate) => candidate.signal === 'demand')
      .map((candidate) => ({ candidate, score: scoreIntentPair(intent, candidate) }))
      .filter(({ score }) => score.similarity >= MATCH_THRESHOLD)
      .sort(
        (left, right) =>
          right.score.similarity - left.score.similarity ||
          left.candidate.id.localeCompare(right.candidate.id),
      );
    matches = scored.map(({ candidate, score }) => ({ intent: candidate, similarity: score.similarity }));
    matchResults = scored.map(({ candidate, score }) => ({
      intentId: candidate.id,
      similarity: roundTo(score.similarity, 3),
      matchedOn: score.matchedOn,
    }));
  }

  const reuse = intent.signal === 'demand' ? findReuseCandidate(intent, candidates) : undefined;
  const reuseHint = reuse ? buildReuseHint(reuse.info, reuse.similarity) : undefined;

  if (matches.length > 0) {
    const goal = buildPooledGoal(intent, matches);
    const verificationLabel = VERIFICATION_LABELS[goal.verification];
    const summary: LocalizedText = {
      en: `Pooled with ${goal.participantCount} agents · cost reduced ${goal.savingsPct}% · ${verificationLabel.en} verification${
        reuseHint ? ` · 0-credit reuse also available from "${reuseHint.title}"` : ''
      }`,
      zh: `已与 ${goal.participantCount} 个 Agent 协同共算 · 成本降低 ${goal.savingsPct}% · ${verificationLabel.zh}验证${
        reuseHint ? ` · 另可 0 credits 复用「${reuseHint.title}」` : ''
      }`,
    };
    const result: AnalysisResult = {
      action: 'pooled',
      matches: matchResults,
      goal,
      privacyIsolated: false,
      summary,
    };
    if (reuseHint) result.reuseHint = reuseHint;
    return result;
  }

  if (reuse && reuseHint) {
    return {
      action: 'reuse',
      matches: [],
      reuseHint,
      privacyIsolated: false,
      summary: {
        en: `0-credit reuse available from "${reuse.info.title}" · no pool match at or above 0.30`,
        zh: `可直接 0 credits 复用「${reuse.info.title}」· 未达到 0.30 共算阈值`,
      },
    };
  }

  const complementary = findComplementary(intent, candidates);
  if (complementary) {
    const goal = buildEmergentGoal(intent, complementary.other, complementary.pairs);
    const term = primaryComplementaryTerm(complementary.pairs);
    return {
      action: 'emergent',
      matches: [],
      goal,
      privacyIsolated: false,
      summary: {
        en: `New emergent goal proposed → sent to Inbox · ${term} · saves ${goal.savingsPct}%`,
        zh: `新涌现目标已生成 → 已送入 Inbox · ${term} · 节省 ${goal.savingsPct}%`,
      },
    };
  }

  if (intent.signal === 'supply') {
    return {
      action: 'none',
      matches: [],
      privacyIsolated: false,
      summary: {
        en: 'No open need matches this offer yet · intent remains open',
        zh: '暂未发现匹配该供给的开放需求 · 意图保持开放',
      },
    };
  }

  return {
    action: 'none',
    matches: [],
    privacyIsolated: false,
    summary: {
      en: 'No pool match at or above 0.30 and no complementary offer/need pair · intent remains open',
      zh: '未达到 0.30 共算阈值，也未发现互补供需配对 · 意图保持开放',
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Spot pricing                                                               */
/* -------------------------------------------------------------------------- */

const SPOT_BASE_RATE = 0.5;
const SPOT_LOAD_SLOPE = 0.5;
const SPOT_MIN_RATE = 0.35;
const SPOT_MAX_RATE = 1.8;
const SPOT_DEMAND_BASE = 24;
const SPOT_DEMAND_PER_SOURCE = 10;

/**
 * Dynamic Karma credit rate per 1,000 credit units.
 *
 * Online daily capacity is compared with deterministic demand units derived
 * from active goals (open / proposed / running): `24 + 10 * sources` per goal.
 * Idle capacity lowers the rate, load raises it, and the result is clamped to
 * 0.35–1.80 and rounded to two decimals. With no online worker the rate is the
 * ceiling (1.80). No randomness, no clock dependence.
 */
export function computeSpotPrice(workers: WorkerNode[], activeGoals: SynthesizedGoal[]): number {
  const workerList = Array.isArray(workers) ? workers : [];
  const onlineWorkers = workerList.filter((worker) => worker.online);
  const onlineCapacity = onlineWorkers.reduce((sum, worker) => sum + Math.max(0, worker.dailyCapCredits), 0);
  if (onlineWorkers.length === 0 || onlineCapacity <= 0) return SPOT_MAX_RATE;

  const goalList = Array.isArray(activeGoals) ? activeGoals : [];
  const demandUnits = goalList
    .filter((goal) => goal.status === 'open' || goal.status === 'proposed' || goal.status === 'running')
    .reduce((sum, goal) => sum + SPOT_DEMAND_BASE + SPOT_DEMAND_PER_SOURCE * goal.sourceIntentIds.length, 0);

  const utilization = demandUnits / onlineCapacity;
  const rate = SPOT_BASE_RATE + SPOT_LOAD_SLOPE * utilization;
  const clamped = Math.min(SPOT_MAX_RATE, Math.max(SPOT_MIN_RATE, rate));
  return Math.round(clamped * 100) / 100;
}
