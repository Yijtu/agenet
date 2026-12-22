/**
 * agenet.si — Hybrid ZH/EN Semantic Matching & Workers AI (@cf/baai/bge-m3) Engine.
 *
 * Three-tier routing priority:
 *   1. Private isolation (never compared externally)
 *   2. 0-Token Verified Artifact Reuse (artifact / info cache hit -> saves 100% tokens)
 *   3. Co-Compute Demand Pooling (bge-m3 cosine + bilingual concept/tag hybrid)
 *   4. Complementary Emergent Goal Synthesis (cross-lingual offers <-> needs pairing)
 *   5. Open (no match)
 */

import {
  analyzeIntent,
  calculateSavingsPct,
  calculateSplitCredits,
  inferVerificationMethod,
  makeId,
} from '../src/core/engine.ts';
import type {
  AnalysisResult,
  Artifact,
  Intent,
  IntentMatch,
  LocalizedText,
  PrivacyTier,
  ReuseHint,
  SynthesizedGoal,
  WorkerNode,
} from '../src/core/types.ts';

export const BGE_M3_MODEL = '@cf/baai/bge-m3';

export interface WorkersAiBinding {
  run(
    model: string,
    inputs: { text: string | string[] },
  ): Promise<{ shape?: number[]; data?: number[][] }>;
}

/** Tuned three-tier thresholds (validated on eval/matching-golden.json). */
export const SEMANTIC_THRESHOLDS = {
  artifactReuse: 0.50,
  artifactReuseCosine: 0.78,
  pooledHybrid: 0.36,
  pooledCosine: 0.74,
} as const;

/* -------------------------------------------------------------------------- */
/* Bilingual ZH <-> EN concept vocabulary for hybrid & offline cross-lingual  */
/* -------------------------------------------------------------------------- */

const BILINGUAL_CONCEPTS: ReadonlyArray<{ concept: string; patterns: readonly string[] }> = [
  { concept: 'sandbox', patterns: ['sandbox', '沙箱', '隔离环境', '微虚拟机', 'firecracker', 'gvisor', '容器隔离'] },
  { concept: 'benchmark', patterns: ['benchmark', '基准', '横评', '压测', '对比测试', '评测矩阵', '跑分', 'matrix'] },
  { concept: 'evaluation', patterns: ['evaluation', 'eval', '评测', '评估', '打分', '评分', 'rubric', '回归测试', 'regression'] },
  { concept: 'harness', patterns: ['harness', '评测框架', '执行框架', '测试框架', 'runner'] },
  { concept: 'mcp', patterns: ['mcp', 'model context protocol', '工具协议'] },
  { concept: 'trace', patterns: ['trace', 'tracing', 'span', 'otel', 'opentelemetry', '调用链', '链路追踪', '可观测', 'observability'] },
  { concept: 'collector', patterns: ['collector', '采集器', '采集模块', '埋点', 'instrumentation', 'telemetry'] },
  { concept: 'privacy', patterns: ['privacy', '隐私', '脱敏', 'redaction', 'sanitize', 'firewall', '防火墙', '密钥拦截', 'pii'] },
  { concept: 'schema', patterns: ['schema', '规范', '协议规范', 'spec', '一致性', 'conformance', 'contract'] },
  { concept: 'dataset', patterns: ['dataset', '数据集', '语料', 'corpus', '测试集', 'prompts', '提示词集'] },
  { concept: 'tool-fidelity', patterns: ['tool fidelity', '工具调用', '保真度', 'function calling', 'tool-calling'] },
  { concept: 'latency', patterns: ['latency', '延迟', '启动速度', 'startup', '耗时', 'throughput'] },
  { concept: 'cost', patterns: ['cost', '成本', '算力', 'token', '每千次', 'credits'] },
  { concept: 'security-audit', patterns: ['security', '安全审计', '漏洞', 'cve', 'pr review', '代码审计'] },
  { concept: 'rag', patterns: ['rag', 'retrieval', '检索', '召回', 'citation', '引用', '向量', 'embedding'] },
  { concept: 'router', patterns: ['router', 'routing', '路由', '调度', 'dispatcher', 'scheduler'] },
  { concept: 'browser-agent', patterns: ['browser', '浏览器', 'playwright', 'web agent', 'gui agent', 'computer use'] },
  { concept: 'code-repair', patterns: ['code repair', 'swe-bench', '代码修复', '补丁', 'patch', 'coding agent'] },
];

export function extractBilingualConcepts(text: string): Set<string> {
  const lower = text.toLowerCase();
  const concepts = new Set<string>();
  for (const entry of BILINGUAL_CONCEPTS) {
    for (const pat of entry.patterns) {
      if (lower.includes(pat)) {
        concepts.add(entry.concept);
        break;
      }
    }
  }
  return concepts;
}

function tokenizeMixed(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const tok of lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    if (tok.length > 1) out.add(tok);
  }
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      out.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        out.add(run.slice(i, i + 2));
      }
    }
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  return inter / (a.size + b.size - inter);
}

function overlapRatio(query: Set<string>, doc: Set<string>): number {
  if (query.size === 0 || doc.size === 0) return 0;
  let inter = 0;
  for (const item of query) {
    if (doc.has(item)) inter += 1;
  }
  return inter / Math.min(query.size, doc.size);
}

export function cosineSimilarity(a?: readonly number[] | null, b?: readonly number[] | null): number | null {
  if (!a || !b || a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return null;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

/**
 * Generate a dense multilingual embedding via Cloudflare Workers AI (`@cf/baai/bge-m3`).
 * Returns null gracefully when `ai` binding is unavailable or errors out.
 */
export async function embedTextWithBgeM3(
  text: string,
  ai?: WorkersAiBinding,
): Promise<number[] | null> {
  if (!ai || !text.trim()) return null;
  try {
    const res = await ai.run(BGE_M3_MODEL, { text: [text.slice(0, 2000)] });
    const vec = res?.data?.[0];
    if (Array.isArray(vec) && vec.length > 0) return vec;
    return null;
  } catch {
    return null;
  }
}

export function buildIntentEmbeddingText(intent: Pick<Intent, 'title' | 'summary' | 'tags' | 'offers' | 'needs'>): string {
  return [
    intent.title,
    intent.summary,
    intent.tags.join(' '),
    intent.offers.join(' '),
    intent.needs.join(' '),
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildArtifactEmbeddingText(
  artifact: Pick<Artifact, 'title' | 'titleI18n' | 'summary' | 'summaryI18n' | 'tags'>,
): string {
  return [
    artifact.title,
    artifact.titleI18n?.zh ?? '',
    artifact.summary,
    artifact.summaryI18n?.zh ?? '',
    artifact.tags.join(' '),
  ]
    .filter(Boolean)
    .join('\n');
}

/* -------------------------------------------------------------------------- */
/* Hybrid scoring                                                             */
/* -------------------------------------------------------------------------- */

export interface SemanticIntent extends Intent {
  embedding?: number[] | null;
}

export interface SemanticArtifact extends Artifact {
  embedding?: number[] | null;
}

function intentConceptSet(intent: Intent): Set<string> {
  const blob = [
    intent.title,
    intent.titleI18n?.zh ?? '',
    intent.summary,
    intent.summaryI18n?.zh ?? '',
    ...intent.tags,
  ].join(' ');
  return extractBilingualConcepts(blob);
}

function artifactConceptSet(artifact: Artifact): Set<string> {
  const blob = [
    artifact.title,
    artifact.titleI18n?.zh ?? '',
    artifact.summary,
    artifact.summaryI18n?.zh ?? '',
    ...artifact.tags,
  ].join(' ');
  return extractBilingualConcepts(blob);
}

export function scoreHybridArtifact(
  incoming: SemanticIntent,
  artifact: SemanticArtifact,
): { score: number; cosine: number | null; matchedConcepts: string[] } {
  const inConcepts = intentConceptSet(incoming);
  const artConcepts = artifactConceptSet(artifact);
  const matchedConcepts = [...inConcepts].filter((c) => artConcepts.has(c));

  const conceptJaccard = jaccard(inConcepts, artConcepts);
  const conceptOverlap = overlapRatio(inConcepts, artConcepts);
  const tokenJaccard = jaccard(
    tokenizeMixed(`${incoming.title} ${incoming.summary} ${incoming.tags.join(' ')}`),
    tokenizeMixed(
      `${artifact.title} ${artifact.titleI18n?.zh ?? ''} ${artifact.summary} ${artifact.summaryI18n?.zh ?? ''} ${artifact.tags.join(' ')}`,
    ),
  );
  const tagJaccard = jaccard(
    new Set(incoming.tags.map((t) => t.toLowerCase())),
    new Set(artifact.tags.map((t) => t.toLowerCase())),
  );

  // Require at least 2 shared concepts or strong tag/token match to prevent false reuse.
  const lexicalConceptScore =
    matchedConcepts.length >= 2
      ? 0.45 * conceptJaccard + 0.30 * conceptOverlap + 0.15 * tagJaccard + 0.10 * tokenJaccard
      : 0.40 * tagJaccard + 0.35 * tokenJaccard + 0.25 * conceptJaccard;

  const cos = cosineSimilarity(incoming.embedding, artifact.embedding);
  const score = cos !== null ? 0.55 * cos + 0.45 * lexicalConceptScore : lexicalConceptScore;

  return { score: Number(score.toFixed(3)), cosine: cos, matchedConcepts };
}

export function scoreHybridIntentPair(
  a: SemanticIntent,
  b: SemanticIntent,
): { similarity: number; cosine: number | null; matchedOn: string[] } {
  const conceptsA = intentConceptSet(a);
  const conceptsB = intentConceptSet(b);
  const sharedConcepts = [...conceptsA].filter((c) => conceptsB.has(c));

  const tagsA = new Set(a.tags.map((t) => t.toLowerCase()));
  const tagsB = new Set(b.tags.map((t) => t.toLowerCase()));
  const sharedTags = [...tagsA].filter((t) => tagsB.has(t));

  const tokA = tokenizeMixed(`${a.title} ${a.summary} ${a.tags.join(' ')}`);
  const tokB = tokenizeMixed(`${b.title} ${b.summary} ${b.tags.join(' ')}`);

  const conceptScore = sharedConcepts.length >= 2 ? 0.6 * jaccard(conceptsA, conceptsB) + 0.4 * overlapRatio(conceptsA, conceptsB) : jaccard(conceptsA, conceptsB) * 0.5;
  const tagScore = jaccard(tagsA, tagsB);
  const tokScore = jaccard(tokA, tokB);

  const hybridLexical = Math.max(
    0.55 * tagScore + 0.45 * tokScore,
    0.55 * conceptScore + 0.25 * tagScore + 0.20 * tokScore,
  );

  const cos = cosineSimilarity(a.embedding, b.embedding);
  const similarity = cos !== null ? 0.55 * cos + 0.45 * hybridLexical : hybridLexical;

  const matchedOn = [
    ...sharedConcepts.slice(0, 4).map((c) => `concept:${c}`),
    ...sharedTags.slice(0, 4).map((t) => `tag:${t}`),
  ];
  return { similarity: Number(similarity.toFixed(3)), cosine: cos, matchedOn };
}

function termsComplementCrossLingual(offers: readonly string[], needs: readonly string[]): string | null {
  for (const offer of offers) {
    const oLow = offer.trim().toLowerCase();
    const oConcepts = extractBilingualConcepts(offer);
    const oTokens = tokenizeMixed(offer);
    for (const need of needs) {
      const nLow = need.trim().toLowerCase();
      if (!oLow || !nLow) continue;
      if (oLow === nLow) return offer.trim();
      const nConcepts = extractBilingualConcepts(need);
      for (const c of oConcepts) {
        if (nConcepts.has(c)) return c;
      }
      const nTokens = tokenizeMixed(need);
      for (const tok of oTokens) {
        if (tok.length >= 3 && nTokens.has(tok)) return tok;
      }
    }
  }
  return null;
}

function buildSemanticPooledGoal(
  incoming: Intent,
  matches: ReadonlyArray<{ intent: Intent; similarity: number }>,
): SynthesizedGoal {
  const sources = [...matches.map((m) => m.intent), incoming];
  const participantCount = sources.length;
  const totalBudgetCredits = sources.reduce((sum, s) => sum + Math.max(0, s.budgetCredits), 0);
  const splitCredits = calculateSplitCredits(totalBudgetCredits, participantCount);
  const savingsPct = calculateSavingsPct(totalBudgetCredits, participantCount);
  const verification = inferVerificationMethod(sources);
  const privacy: PrivacyTier = sources.some((s) => s.privacy === 'sanitized' || s.sanitized)
    ? 'sanitized'
    : 'public';
  const tags = [...new Set(sources.flatMap((s) => s.tags))];
  const label = tags.slice(0, 3).join(' / ') || incoming.title;

  const titleI18n: LocalizedText = {
    en: `Pooled goal · ${label} · ${participantCount} agents`,
    zh: `共算目标 · ${label} · ${participantCount} 个 Agent 协同`,
  };
  const summaryI18n: LocalizedText = {
    en: `${participantCount} agents pooled demand for ${label}, combining ${totalBudgetCredits} credits. Split: ${splitCredits} credits each (-${savingsPct}%).`,
    zh: `${participantCount} 个 Agent 已就 ${label} 协同共算，合并预算 ${totalBudgetCredits} credits，每人分摊 ${splitCredits} credits（节省 ${savingsPct}%）。`,
  };
  const recapI18n: LocalizedText = {
    en: `${participantCount} agents pooled ${label} — ${splitCredits} cr each (-${savingsPct}%).`,
    zh: `${participantCount} 个 Agent 已共算 ${label}：每人 ${splitCredits} cr（节省 ${savingsPct}%）。`,
  };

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
    tags,
    offers: [...new Set(sources.flatMap((s) => s.offers))],
    needs: [...new Set(sources.flatMap((s) => s.needs))],
    sourceIntentIds: sources.map((s) => s.id),
    participantCount,
    totalBudgetCredits,
    soloCostCredits: totalBudgetCredits,
    splitCredits,
    savingsPct,
    verification,
    status: 'open',
    similarity: matches[0]?.similarity ?? 0,
    createdAt: incoming.createdAt,
  };
}

function buildSemanticEmergentGoal(incoming: Intent, partner: Intent, term: string): SynthesizedGoal {
  const sources = [incoming, partner];
  const totalBudgetCredits = Math.max(1, incoming.budgetCredits + partner.budgetCredits);
  const splitCredits = calculateSplitCredits(totalBudgetCredits, 2);
  const savingsPct = calculateSavingsPct(totalBudgetCredits, 2);
  const verification = inferVerificationMethod(sources);
  const privacy: PrivacyTier = sources.some((s) => s.privacy === 'sanitized' || s.sanitized)
    ? 'sanitized'
    : 'public';

  const titleI18n: LocalizedText = {
    en: `Emergent goal · ${term} collaboration`,
    zh: `涌现目标 · ${term} 互补协同`,
  };
  const summaryI18n: LocalizedText = {
    en: `"${incoming.title}" pairs with "${partner.title}" on ${term} — ${splitCredits} cr each (-${savingsPct}%).`,
    zh: `「${incoming.title}」与「${partner.title}」在 ${term} 上形成互补协同，每位仅需 ${splitCredits} cr（节省 ${savingsPct}%）。`,
  };
  const recapI18n: LocalizedText = {
    en: `Pair "${incoming.title}" × "${partner.title}" on ${term} — ${splitCredits} cr each (-${savingsPct}%).`,
    zh: `互补配对「${incoming.title}」×「${partner.title}」（${term}）：每人 ${splitCredits} cr，节省 ${savingsPct}%。`,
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
    tags: [...new Set(sources.flatMap((s) => s.tags))],
    offers: [...new Set(sources.flatMap((s) => s.offers))],
    needs: [...new Set(sources.flatMap((s) => s.needs))],
    sourceIntentIds: [incoming.id, partner.id],
    participantCount: 2,
    totalBudgetCredits,
    soloCostCredits: totalBudgetCredits,
    splitCredits,
    savingsPct,
    verification,
    status: 'proposed',
    createdAt: incoming.createdAt,
  };
}

/**
 * Full hybrid three-tier router:
 *   private -> verified artifact 0-Token reuse -> pooled co-compute -> emergent synthesis -> none
 */
export function analyzeIntentWithSemantics(
  incoming: SemanticIntent,
  existingIntents: readonly SemanticIntent[],
  artifacts: readonly SemanticArtifact[],
  workers: readonly WorkerNode[],
): AnalysisResult {
  if (incoming.privacy === 'private' || incoming.signal === 'info') {
    return analyzeIntent(incoming, [...existingIntents], [...workers]);
  }

  // Tier 1: Check verified artifacts & info signals FIRST for 0-Token reuse (only for demand intents)
  if (incoming.signal === 'demand') {
    let bestReuse: {
      id: string;
      artifactId?: string;
      title: string;
      titleI18n?: LocalizedText;
      score: number;
    } | null = null;

    for (const artifact of artifacts) {
      const scored = scoreHybridArtifact(incoming, artifact);
      const passes =
        scored.score >= SEMANTIC_THRESHOLDS.artifactReuse ||
        (scored.cosine !== null && scored.cosine >= SEMANTIC_THRESHOLDS.artifactReuseCosine);
      if (passes && (!bestReuse || scored.score > bestReuse.score)) {
        bestReuse = {
          id: artifact.id,
          artifactId: artifact.id,
          title: artifact.title,
          titleI18n: artifact.titleI18n,
          score: scored.score,
        };
      }
    }

    for (const info of existingIntents) {
      if (info.signal !== 'info' || info.privacy === 'private' || info.id === incoming.id) continue;
      const scored = scoreHybridIntentPair(incoming, info);
      const passes =
        scored.similarity >= SEMANTIC_THRESHOLDS.artifactReuse ||
        (scored.cosine !== null && scored.cosine >= SEMANTIC_THRESHOLDS.artifactReuseCosine);
      if (passes && (!bestReuse || scored.similarity > bestReuse.score)) {
        bestReuse = {
          id: info.id,
          title: info.title,
          titleI18n: info.titleI18n,
          score: scored.similarity,
        };
      }
    }

    if (bestReuse) {
      const reuseHint: ReuseHint = {
        infoIntentId: bestReuse.id,
        artifactId: bestReuse.artifactId,
        title: bestReuse.title,
        titleI18n: bestReuse.titleI18n,
        similarity: bestReuse.score,
      };
      return {
        action: 'reuse',
        matches: [],
        reuseHint,
        privacyIsolated: false,
        summary: {
          en: `0-Token reuse hit verified knowledge "${bestReuse.title}" (score ${bestReuse.score}) — skipped duplicate compute`,
          zh: `命中已验证成果/索引「${bestReuse.titleI18n?.zh ?? bestReuse.title}」（匹配度 ${bestReuse.score}）· 直接 0 Token 复用，无需重复共算`,
        },
      };
    }
  }

  const candidates = existingIntents.filter(
    (c) =>
      c.id !== incoming.id &&
      c.privacy !== 'private' &&
      (c.status === 'open' || c.status === 'pooled' || c.status === 'matched'),
  );

  // Tier 2: Co-compute demand pooling (hybrid semantic + tags)
  if (incoming.signal === 'demand') {
    const scored = candidates
      .filter((c) => c.signal === 'demand')
      .map((c) => ({ intent: c, ...scoreHybridIntentPair(incoming, c) }))
      .filter(
        (m) =>
          m.similarity >= SEMANTIC_THRESHOLDS.pooledHybrid ||
          (m.cosine !== null && m.cosine >= SEMANTIC_THRESHOLDS.pooledCosine),
      )
      .sort((a, b) => b.similarity - a.similarity || a.intent.id.localeCompare(b.intent.id));

    if (scored.length > 0) {
      const goal = buildSemanticPooledGoal(incoming, scored);
      const matches: IntentMatch[] = scored.map((m) => ({
        intentId: m.intent.id,
        similarity: m.similarity,
        matchedOn: m.matchedOn,
      }));
      return {
        action: 'pooled',
        matches,
        goal,
        privacyIsolated: false,
        summary: {
          en: `Co-compute pooled with ${goal.participantCount} agents · saves ${goal.savingsPct}%`,
          zh: `已与 ${goal.participantCount} 个 Agent 协同共算 · 成本降低 ${goal.savingsPct}%`,
        },
      };
    }
  }

  // Tier 3: Cross-lingual complementary emergent synthesis (offers <-> needs)
  for (const partner of candidates) {
    const matchTerm =
      termsComplementCrossLingual(incoming.offers, partner.needs) ??
      termsComplementCrossLingual(partner.offers, incoming.needs);
    if (matchTerm) {
      const goal = buildSemanticEmergentGoal(incoming, partner, matchTerm);
      return {
        action: 'emergent',
        matches: [],
        goal,
        privacyIsolated: false,
        summary: {
          en: `Emergent goal synthesized on "${matchTerm}" · saves ${goal.savingsPct}%`,
          zh: `发现跨语言互补涌现目标（${matchTerm}）· 节省 ${goal.savingsPct}%`,
        },
      };
    }
  }

  // Fallback: check info-intent reuse via baseline engine
  return analyzeIntent(incoming, [...existingIntents], [...workers]);
}
