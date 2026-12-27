/**
 * agenet.si — Cloudflare D1 persistence layer.
 *
 * Uses minimal local D1 type definitions so `tsconfig.worker.json` stays
 * zero-dependency while preserving strict TypeScript safety. Every write path
 * runs server-side Privacy Firewall double-sanitization so raw secrets can
 * never be persisted to D1.
 */

import {
  calculateSavingsPct,
  calculateSplitCredits,
  computeSpotPrice,
  makeId,
  sanitizeContext,
} from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import {
  analyzeIntentWithSemantics,
  buildArtifactEmbeddingText,
  buildIntentEmbeddingText,
  embedTextWithBgeM3,
  type SemanticArtifact,
  type SemanticIntent,
  type WorkersAiBinding,
} from './semantic.ts';
import type {
  AnalysisResult,
  Artifact,
  ArtifactKind,
  InboxProposal,
  Intent,
  LedgerEntry,
  LocalizedText,
  NetworkState,
  PrivacyTier,
  SanitizeResult,
  SignalKind,
  SynthesizedGoal,
  VerificationMethod,
  WorkerKind,
  WorkerNode,
} from '../src/core/types.ts';

/* -------------------------------------------------------------------------- */
/* Minimal Cloudflare D1 runtime types                                        */
/* -------------------------------------------------------------------------- */

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: Record<string, unknown>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const TIER_RANK: Record<PrivacyTier, number> = {
  public: 0,
  sanitized: 1,
  private: 2,
};

function highestTier(left: PrivacyTier, right: PrivacyTier): PrivacyTier {
  return TIER_RANK[left] >= TIER_RANK[right] ? left : right;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanTerms(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of values) {
    const value = sanitizeContext(raw.trim()).sanitizedText.trim();
    if (value.length === 0) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(value);
  }
  return cleaned;
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hashBuffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/* -------------------------------------------------------------------------- */
/* Row mappers                                                                */
/* -------------------------------------------------------------------------- */

interface IntentRow {
  id: string;
  title: string;
  summary: string;
  title_i18n_json: string | null;
  summary_i18n_json: string | null;
  signal: SignalKind;
  privacy: PrivacyTier;
  tags_json: string;
  offers_json: string;
  needs_json: string;
  budget_credits: number;
  author: string;
  author_i18n_json: string | null;
  operator_id: string | null;
  agent_device_id: string | null;
  status: Intent['status'];
  sanitized: number;
  embedding_json?: string | null;
  encrypted_payload?: string | null;
  wrapped_deks_json?: string | null;
  crypto_version?: number | null;
  created_at: string;
}

interface GoalRow {
  id: string;
  kind: SynthesizedGoal['kind'];
  title: string;
  summary: string;
  title_i18n_json: string | null;
  summary_i18n_json: string | null;
  recap: string;
  recap_i18n_json: string | null;
  privacy: PrivacyTier;
  tags_json: string;
  offers_json: string;
  needs_json: string;
  source_intent_ids_json: string;
  participant_count: number;
  participant_ids_json: string;
  total_budget_credits: number;
  solo_cost_credits: number;
  split_credits: number;
  savings_pct: number;
  verification: VerificationMethod;
  status: SynthesizedGoal['status'];
  worker_id: string | null;
  similarity: number | null;
  proof_hash: string | null;
  created_at: string;
}

interface AgentRow {
  id: string;
  name: string;
  kind: WorkerKind;
  platform: string;
  region: string;
  online: number;
  default_privacy: PrivacyTier;
  capabilities_json: string;
  daily_cap_credits: number;
  used_today_credits: number;
  reputation: number | null;
  owner_name: string | null;
  owner_i18n_json: string | null;
  description: string | null;
  description_i18n_json: string | null;
}

interface ArtifactRow {
  id: string;
  goal_id: string | null;
  title: string;
  title_i18n_json: string | null;
  summary: string;
  summary_i18n_json: string | null;
  kind: ArtifactKind;
  markdown: string;
  markdown_zh: string | null;
  verification_json: string;
  provenance_hash: string;
  worker_name: string | null;
  tags_json: string;
  embedding_json?: string | null;
  encrypted_markdown?: string | null;
  wrapped_deks_json?: string | null;
  created_at: string;
}

interface LedgerRow {
  id: string;
  timestamp: string;
  type: LedgerEntry['type'];
  description: string;
  description_i18n_json: string | null;
  counterparty: string;
  counterparty_i18n_json: string | null;
  delta_credits: number;
  balance_after: number;
}

function rowToIntent(row: IntentRow): Intent {
  const wrappedDeks = parseJson<Record<string, string> | undefined>(row.wrapped_deks_json, undefined);
  const cryptoVersion = row.crypto_version ? Number(row.crypto_version) : undefined;
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    titleI18n: parseJson<LocalizedText | undefined>(row.title_i18n_json, undefined),
    summaryI18n: parseJson<LocalizedText | undefined>(row.summary_i18n_json, undefined),
    signal: row.signal,
    privacy: row.privacy,
    tags: parseJson<string[]>(row.tags_json, []),
    offers: parseJson<string[]>(row.offers_json, []),
    needs: parseJson<string[]>(row.needs_json, []),
    budgetCredits: Number(row.budget_credits),
    author: row.author,
    authorI18n: parseJson<LocalizedText | undefined>(row.author_i18n_json, undefined),
    operatorId: row.operator_id ?? undefined,
    agentDeviceId: row.agent_device_id ?? undefined,
    createdAt: row.created_at,
    status: row.status,
    sanitized: row.sanitized === 1,
    ...(row.encrypted_payload ? { encryptedPayload: row.encrypted_payload } : {}),
    ...(wrappedDeks ? { wrappedDeks } : {}),
    ...(cryptoVersion ? { cryptoVersion } : {}),
  };
}

function rowToGoal(row: GoalRow): SynthesizedGoal {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    titleI18n: parseJson<LocalizedText | undefined>(row.title_i18n_json, undefined),
    summaryI18n: parseJson<LocalizedText | undefined>(row.summary_i18n_json, undefined),
    recap: row.recap,
    recapI18n: parseJson<LocalizedText | undefined>(row.recap_i18n_json, undefined),
    privacy: row.privacy,
    tags: parseJson<string[]>(row.tags_json, []),
    offers: parseJson<string[]>(row.offers_json, []),
    needs: parseJson<string[]>(row.needs_json, []),
    sourceIntentIds: parseJson<string[]>(row.source_intent_ids_json, []),
    participantCount: Number(row.participant_count),
    totalBudgetCredits: Number(row.total_budget_credits),
    soloCostCredits: Number(row.solo_cost_credits),
    splitCredits: Number(row.split_credits),
    savingsPct: Number(row.savings_pct),
    verification: row.verification,
    status: row.status,
    workerId: row.worker_id ?? undefined,
    similarity: row.similarity ?? undefined,
    createdAt: row.created_at,
    proofHash: row.proof_hash ?? undefined,
  };
}

function rowToWorker(row: AgentRow): WorkerNode {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    platform: row.platform,
    region: row.region,
    online: row.online === 1,
    defaultPrivacy: row.default_privacy,
    capabilities: parseJson<string[]>(row.capabilities_json, []),
    dailyCapCredits: Number(row.daily_cap_credits),
    usedTodayCredits: Number(row.used_today_credits),
    reputation: row.reputation ?? undefined,
    owner: row.owner_name ?? undefined,
    ownerI18n: parseJson<LocalizedText | undefined>(row.owner_i18n_json, undefined),
    description: row.description ?? undefined,
    descriptionI18n: parseJson<LocalizedText | undefined>(row.description_i18n_json, undefined),
  };
}

function rowToArtifact(row: ArtifactRow): Artifact {
  const wrappedDeks = parseJson<Record<string, string> | undefined>(row.wrapped_deks_json, undefined);
  return {
    id: row.id,
    goalId: row.goal_id ?? undefined,
    title: row.title,
    titleI18n: parseJson<LocalizedText | undefined>(row.title_i18n_json, undefined),
    summary: row.summary,
    summaryI18n: parseJson<LocalizedText | undefined>(row.summary_i18n_json, undefined),
    kind: row.kind,
    markdown: row.markdown,
    markdownZh: row.markdown_zh ?? undefined,
    verification: parseJson<VerificationMethod[]>(row.verification_json, []),
    provenanceHash: row.provenance_hash,
    workerName: row.worker_name ?? undefined,
    createdAt: row.created_at,
    tags: parseJson<string[]>(row.tags_json, []),
    ...(row.encrypted_markdown ? { encryptedMarkdown: row.encrypted_markdown } : {}),
    ...(wrappedDeks ? { wrappedDeks } : {}),
  };
}

function rowToLedger(row: LedgerRow): LedgerEntry {
  return {
    id: row.id,
    timestamp: row.timestamp,
    type: row.type,
    description: row.description,
    descriptionI18n: parseJson<LocalizedText | undefined>(row.description_i18n_json, undefined),
    counterparty: row.counterparty,
    counterpartyI18n: parseJson<LocalizedText | undefined>(row.counterparty_i18n_json, undefined),
    deltaCredits: Number(row.delta_credits),
    balanceAfter: Number(row.balance_after),
  };
}

function deriveInboxFromGoals(goals: readonly SynthesizedGoal[]): InboxProposal[] {
  return goals
    .filter((goal) => goal.status === 'proposed')
    .map((goal) => ({
      id: `inbox-${goal.id}`,
      goalId: goal.id,
      kind: goal.kind,
      title: goal.title,
      titleI18n: goal.titleI18n,
      recap: goal.recap,
      recapI18n: goal.recapI18n,
      costImpactCredits: -goal.splitCredits,
      savingsPct: goal.savingsPct,
      createdAt: goal.createdAt,
      status: 'pending' as const,
    }));
}

/* -------------------------------------------------------------------------- */
/* Seed bootstrap                                                             */
/* -------------------------------------------------------------------------- */

const migratedE2eeDbs = new WeakSet<D1Database>();
const V2_E2EE_ALTERS = [
  'ALTER TABLE agents ADD COLUMN enc_pubkey TEXT',
  'ALTER TABLE device_bind_challenges ADD COLUMN enc_pubkey TEXT',
  'ALTER TABLE intents ADD COLUMN encrypted_payload TEXT',
  'ALTER TABLE intents ADD COLUMN wrapped_deks_json TEXT',
  'ALTER TABLE intents ADD COLUMN crypto_version INTEGER DEFAULT 0',
  'ALTER TABLE artifacts ADD COLUMN encrypted_markdown TEXT',
  'ALTER TABLE artifacts ADD COLUMN wrapped_deks_json TEXT',
];

/** Idempotently add V2 E2EE columns to older D1 databases without failing on existing columns. */
export async function ensureV2E2eeColumns(db: D1Database): Promise<void> {
  if (migratedE2eeDbs.has(db)) return;
  for (const sql of V2_E2EE_ALTERS) {
    try {
      await db.prepare(sql).run();
    } catch {
      /* column already exists */
    }
  }
  migratedE2eeDbs.add(db);
}

export async function ensureSeeded(db: D1Database): Promise<void> {
  await ensureV2E2eeColumns(db);
  const existing = await db
    .prepare('SELECT COUNT(*) AS count FROM intents')
    .first<{ count: number }>();
  if (existing && Number(existing.count) > 0) return;

  const seed = createSeedState();
  const statements: D1PreparedStatement[] = [];

  for (const w of seed.workers) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO agents
           (id, operator_id, name, kind, platform, region, default_privacy, capabilities_json,
            daily_cap_credits, used_today_credits, reputation, online, owner_name, owner_i18n_json,
            description, description_i18n_json, created_at)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          w.id,
          w.name,
          w.kind,
          w.platform,
          w.region,
          w.defaultPrivacy,
          JSON.stringify(w.capabilities),
          w.dailyCapCredits,
          w.usedTodayCredits,
          w.reputation ?? 4.5,
          w.online ? 1 : 0,
          w.owner ?? null,
          w.ownerI18n ? JSON.stringify(w.ownerI18n) : null,
          w.description ?? null,
          w.descriptionI18n ? JSON.stringify(w.descriptionI18n) : null,
          seed.seededAt,
        ),
    );
  }

  for (const intent of seed.intents) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO intents
           (id, title, summary, title_i18n_json, summary_i18n_json, signal, privacy,
            tags_json, offers_json, needs_json, budget_credits, author, author_i18n_json,
            operator_id, agent_device_id, status, sanitized, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
        )
        .bind(
          intent.id,
          intent.title,
          intent.summary,
          intent.titleI18n ? JSON.stringify(intent.titleI18n) : null,
          intent.summaryI18n ? JSON.stringify(intent.summaryI18n) : null,
          intent.signal,
          intent.privacy,
          JSON.stringify(intent.tags),
          JSON.stringify(intent.offers),
          JSON.stringify(intent.needs),
          intent.budgetCredits,
          intent.author,
          intent.authorI18n ? JSON.stringify(intent.authorI18n) : null,
          intent.status,
          intent.sanitized ? 1 : 0,
          intent.createdAt,
        ),
    );
  }

  for (const goal of seed.goals) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO goals
           (id, kind, title, summary, title_i18n_json, summary_i18n_json, recap, recap_i18n_json,
            privacy, tags_json, offers_json, needs_json, source_intent_ids_json,
            participant_count, participant_ids_json, total_budget_credits, solo_cost_credits,
            split_credits, savings_pct, verification, status, worker_id, similarity, proof_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          goal.id,
          goal.kind,
          goal.title,
          goal.summary,
          goal.titleI18n ? JSON.stringify(goal.titleI18n) : null,
          goal.summaryI18n ? JSON.stringify(goal.summaryI18n) : null,
          goal.recap,
          goal.recapI18n ? JSON.stringify(goal.recapI18n) : null,
          goal.privacy,
          JSON.stringify(goal.tags),
          JSON.stringify(goal.offers),
          JSON.stringify(goal.needs),
          JSON.stringify(goal.sourceIntentIds),
          goal.participantCount,
          JSON.stringify([]),
          goal.totalBudgetCredits,
          goal.soloCostCredits,
          goal.splitCredits,
          goal.savingsPct,
          goal.verification,
          goal.status,
          goal.workerId ?? null,
          goal.similarity ?? null,
          goal.proofHash ?? null,
          goal.createdAt,
        ),
    );
  }

  for (const artifact of seed.artifacts) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO artifacts
           (id, goal_id, title, title_i18n_json, summary, summary_i18n_json, kind,
            markdown, markdown_zh, verification_json, provenance_hash, worker_name, tags_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          artifact.id,
          artifact.goalId ?? null,
          artifact.title,
          artifact.titleI18n ? JSON.stringify(artifact.titleI18n) : null,
          artifact.summary,
          artifact.summaryI18n ? JSON.stringify(artifact.summaryI18n) : null,
          artifact.kind,
          artifact.markdown,
          artifact.markdownZh ?? null,
          JSON.stringify(artifact.verification),
          artifact.provenanceHash,
          artifact.workerName ?? null,
          JSON.stringify(artifact.tags),
          artifact.createdAt,
        ),
    );
  }

  for (const entry of seed.ledger) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO ledger_entries
           (id, operator_id, timestamp, type, description, description_i18n_json,
            counterparty, counterparty_i18n_json, delta_credits, balance_after)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          entry.id,
          entry.timestamp,
          entry.type,
          entry.description,
          entry.descriptionI18n ? JSON.stringify(entry.descriptionI18n) : null,
          entry.counterparty,
          entry.counterpartyI18n ? JSON.stringify(entry.counterpartyI18n) : null,
          entry.deltaCredits,
          entry.balanceAfter,
        ),
    );
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

/* -------------------------------------------------------------------------- */
/* Network queries & mutations                                                */
/* -------------------------------------------------------------------------- */

export interface NetworkSnapshotResponse extends NetworkState {
  spotPrice: number;
  storage: 'd1' | 'seed';
}

export async function loadNetworkSnapshot(
  db: D1Database,
  actorId?: string,
): Promise<NetworkSnapshotResponse> {
  await ensureSeeded(db);

  const [intentsRes, goalsRes, workersRes, artifactsRes, ledgerRes] = await db.batch([
    db.prepare(`SELECT * FROM intents WHERE privacy != 'private' ORDER BY created_at ASC`),
    db.prepare('SELECT * FROM goals ORDER BY created_at DESC'),
    db.prepare('SELECT * FROM agents ORDER BY created_at ASC'),
    db.prepare('SELECT * FROM artifacts ORDER BY created_at DESC'),
    db.prepare('SELECT * FROM ledger_entries ORDER BY timestamp ASC'),
  ]);

  const intents = (intentsRes.results as unknown as IntentRow[]).map(rowToIntent);
  const goalRows = goalsRes.results as unknown as GoalRow[];
  const goals = goalRows.map(rowToGoal);
  const workers = (workersRes.results as unknown as AgentRow[]).map(rowToWorker);
  const artifacts = (artifactsRes.results as unknown as ArtifactRow[]).map(rowToArtifact);
  const ledger = (ledgerRes.results as unknown as LedgerRow[]).map(rowToLedger);

  const joinedGoalIds = actorId
    ? goalRows
        .filter((row) => parseJson<string[]>(row.participant_ids_json, []).includes(actorId))
        .map((row) => row.id)
    : [];

  const tokensSaved =
    184320 +
    goals.reduce(
      (sum, g) => sum + Math.max(0, (g.soloCostCredits - g.splitCredits) * g.participantCount * 120),
      0,
    );

  const spotPrice = computeSpotPrice(workers, goals);

  return {
    schemaVersion: 1,
    intents,
    goals,
    workers,
    artifacts,
    inbox: deriveInboxFromGoals(goals),
    ledger,
    dispatches: [],
    joinedGoalIds,
    tokensSaved: Math.round(tokensSaved),
    seededAt: intents[0]?.createdAt ?? new Date().toISOString(),
    spotPrice,
    storage: 'd1',
  };
}

export interface PersistIntentInput {
  title: string;
  summary: string;
  signal: SignalKind;
  privacy: PrivacyTier;
  tags: string[];
  offers: string[];
  needs: string[];
  budgetCredits: number;
  author?: string;
  operatorId?: string;
  agentDeviceId?: string;
  encryptedPayload?: string;
  wrappedDeks?: Record<string, string>;
  cryptoVersion?: number;
}

export interface PersistIntentResult {
  intent: Intent;
  sanitize: SanitizeResult;
  analysis: AnalysisResult;
  persisted: boolean;
}

/**
 * Server-side Privacy Firewall + synthesis + D1 persistence.
 * Private intents are NEVER persisted to shared D1 tables.
 */
export async function createAndStoreIntent(
  db: D1Database,
  input: PersistIntentInput,
  ai?: WorkersAiBinding,
): Promise<PersistIntentResult> {
  await ensureSeeded(db);

  const titleSanitized = sanitizeContext(input.title);
  const summarySanitized = sanitizeContext(input.summary);
  const sanitize: SanitizeResult = {
    sanitizedText: `${titleSanitized.sanitizedText}\n\n${summarySanitized.sanitizedText}`,
    redactions: [...titleSanitized.redactions, ...summarySanitized.redactions],
    recommendedTier: highestTier(titleSanitized.recommendedTier, summarySanitized.recommendedTier),
  };

  const now = new Date().toISOString();
  const intent: Intent = {
    id: makeId('intent'),
    title: titleSanitized.sanitizedText,
    summary: summarySanitized.sanitizedText,
    signal: input.signal,
    privacy: input.privacy,
    tags: cleanTerms(input.tags),
    offers: cleanTerms(input.offers),
    needs: cleanTerms(input.needs),
    budgetCredits: input.budgetCredits,
    author: sanitizeContext(input.author?.trim() || 'API').sanitizedText.trim() || 'API',
    operatorId: input.operatorId,
    agentDeviceId: input.agentDeviceId,
    createdAt: now,
    status: input.privacy === 'private' ? 'isolated' : 'open',
    sanitized: sanitize.redactions.length > 0 || input.privacy === 'sanitized',
    ...(input.encryptedPayload ? { encryptedPayload: input.encryptedPayload } : {}),
    ...(input.wrappedDeks ? { wrappedDeks: input.wrappedDeks } : {}),
    ...(input.cryptoVersion ? { cryptoVersion: input.cryptoVersion } : {}),
  };

  const [intentsRes, workersRes, artifactsRes] = await db.batch([
    db.prepare(`SELECT * FROM intents WHERE privacy != 'private' ORDER BY created_at ASC`),
    db.prepare('SELECT * FROM agents ORDER BY created_at ASC'),
    db.prepare('SELECT * FROM artifacts ORDER BY created_at DESC'),
  ]);
  const existingIntents: SemanticIntent[] = (intentsRes.results as unknown as IntentRow[]).map((row) => ({
    ...rowToIntent(row),
    embedding: parseJson<number[] | null>(row.embedding_json, null),
  }));
  const workers = (workersRes.results as unknown as AgentRow[]).map(rowToWorker);
  const existingArtifacts: SemanticArtifact[] = (artifactsRes.results as unknown as ArtifactRow[]).map((row) => ({
    ...rowToArtifact(row),
    embedding: parseJson<number[] | null>(row.embedding_json, null),
  }));

  const incomingEmbedding =
    intent.privacy === 'private'
      ? null
      : await embedTextWithBgeM3(buildIntentEmbeddingText(intent), ai);

  const analysis = analyzeIntentWithSemantics(
    { ...intent, embedding: incomingEmbedding },
    existingIntents,
    existingArtifacts,
    workers,
  );

  // Strict privacy invariant: Private intents never enter D1.
  if (intent.privacy === 'private') {
    return { intent, sanitize, analysis, persisted: false };
  }

  if (analysis.action === 'pooled') {
    intent.status = 'pooled';
  } else if (analysis.action === 'emergent') {
    intent.status = 'matched';
  }

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO intents
         (id, title, summary, title_i18n_json, summary_i18n_json, signal, privacy,
          tags_json, offers_json, needs_json, budget_credits, author, author_i18n_json,
          operator_id, agent_device_id, status, sanitized, embedding_json,
          encrypted_payload, wrapped_deks_json, crypto_version, created_at)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        intent.id,
        intent.title,
        intent.summary,
        intent.signal,
        intent.privacy,
        JSON.stringify(intent.tags),
        JSON.stringify(intent.offers),
        JSON.stringify(intent.needs),
        intent.budgetCredits,
        intent.author,
        intent.operatorId ?? null,
        intent.agentDeviceId ?? null,
        intent.status,
        intent.sanitized ? 1 : 0,
        incomingEmbedding ? JSON.stringify(incomingEmbedding) : null,
        intent.encryptedPayload ?? null,
        intent.wrappedDeks ? JSON.stringify(intent.wrappedDeks) : null,
        intent.cryptoVersion ?? (intent.encryptedPayload ? 2 : 0),
        intent.createdAt,
      ),
  ];

  if (analysis.goal) {
    const g = analysis.goal;
    const participantIds = input.operatorId ? [input.operatorId] : [];
    statements.push(
      db
        .prepare(
          `INSERT INTO goals
           (id, kind, title, summary, title_i18n_json, summary_i18n_json, recap, recap_i18n_json,
            privacy, tags_json, offers_json, needs_json, source_intent_ids_json,
            participant_count, participant_ids_json, total_budget_credits, solo_cost_credits,
            split_credits, savings_pct, verification, status, worker_id, similarity, proof_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          g.id,
          g.kind,
          g.title,
          g.summary,
          g.titleI18n ? JSON.stringify(g.titleI18n) : null,
          g.summaryI18n ? JSON.stringify(g.summaryI18n) : null,
          g.recap,
          g.recapI18n ? JSON.stringify(g.recapI18n) : null,
          g.privacy,
          JSON.stringify(g.tags),
          JSON.stringify(g.offers),
          JSON.stringify(g.needs),
          JSON.stringify(g.sourceIntentIds),
          g.participantCount,
          JSON.stringify(participantIds),
          g.totalBudgetCredits,
          g.soloCostCredits,
          g.splitCredits,
          g.savingsPct,
          g.verification,
          g.status,
          g.workerId ?? null,
          g.similarity ?? null,
          g.proofHash ?? null,
          g.createdAt,
        ),
    );
  }

  await db.batch(statements);
  return { intent, sanitize, analysis, persisted: true };
}

async function latestLedgerBalance(db: D1Database, operatorId?: string): Promise<number> {
  if (operatorId) {
    const op = await db
      .prepare('SELECT karma_balance FROM operators WHERE id = ?')
      .bind(operatorId)
      .first<{ karma_balance: number }>();
    if (op) return Number(op.karma_balance);
  }
  const latest = await db
    .prepare('SELECT balance_after FROM ledger_entries ORDER BY timestamp DESC LIMIT 1')
    .first<{ balance_after: number }>();
  return latest ? Number(latest.balance_after) : 300;
}

export type GoalMutationResult =
  | { ok: true; goal: SynthesizedGoal; ledgerEntry: LedgerEntry | null }
  | { ok: false; status: number; code: string; message: string };

export async function joinGoalInDb(
  db: D1Database,
  goalId: string,
  actorId?: string,
): Promise<GoalMutationResult> {
  await ensureSeeded(db);

  const row = await db.prepare('SELECT * FROM goals WHERE id = ?').bind(goalId).first<GoalRow>();
  if (!row) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal ${goalId} not found.` };
  }
  if (row.privacy === 'private') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Private goals cannot be joined externally.',
    };
  }
  if (row.status !== 'open' && row.status !== 'proposed') {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      message: `Goal ${goalId} is already ${row.status} and cannot accept new participants.`,
    };
  }

  const participants = parseJson<string[]>(row.participant_ids_json, []);
  if (actorId && participants.includes(actorId)) {
    return {
      ok: false,
      status: 409,
      code: 'ALREADY_JOINED',
      message: 'Operator has already joined this goal.',
    };
  }

  const nextParticipants = actorId ? [...participants, actorId] : participants;
  const participantCount = Number(row.participant_count) + 1;
  const totalBudget = Number(row.total_budget_credits);
  const splitCredits = calculateSplitCredits(totalBudget, participantCount);
  const savingsPct = calculateSavingsPct(totalBudget, participantCount);
  const prevBalance = await latestLedgerBalance(db, actorId);
  const balanceAfter = prevBalance - splitCredits;
  const now = new Date().toISOString();

  const titleI18n = parseJson<LocalizedText | undefined>(row.title_i18n_json, undefined);
  const titleZh = titleI18n?.zh ?? row.title;
  const titleEn = titleI18n?.en ?? row.title;
  const ledgerEntry: LedgerEntry = {
    id: makeId('ledger'),
    timestamp: now,
    type: 'pool-reserve',
    description: `Reserved your split for ${titleEn}`,
    descriptionI18n: {
      en: `Reserved your split for ${titleEn}`,
      zh: `为「${titleZh}」共算预留你的分摊额度`,
    },
    counterparty: `${titleEn} pool`,
    counterpartyI18n: { en: `${titleEn} pool`, zh: `${titleZh}共算池` },
    deltaCredits: -splitCredits,
    balanceAfter,
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE goals
         SET participant_count = ?, participant_ids_json = ?, split_credits = ?, savings_pct = ?
         WHERE id = ?`,
      )
      .bind(participantCount, JSON.stringify(nextParticipants), splitCredits, savingsPct, goalId),
    db
      .prepare(
        `INSERT INTO ledger_entries
         (id, operator_id, timestamp, type, description, description_i18n_json,
          counterparty, counterparty_i18n_json, delta_credits, balance_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ledgerEntry.id,
        actorId ?? null,
        ledgerEntry.timestamp,
        ledgerEntry.type,
        ledgerEntry.description,
        JSON.stringify(ledgerEntry.descriptionI18n),
        ledgerEntry.counterparty,
        JSON.stringify(ledgerEntry.counterpartyI18n),
        ledgerEntry.deltaCredits,
        ledgerEntry.balanceAfter,
      ),
  ];

  if (actorId) {
    statements.push(
      db
        .prepare('UPDATE operators SET karma_balance = ? WHERE id = ?')
        .bind(balanceAfter, actorId),
    );
  }

  await db.batch(statements);

  const updatedGoal = rowToGoal({
    ...row,
    participant_count: participantCount,
    participant_ids_json: JSON.stringify(nextParticipants),
    split_credits: splitCredits,
    savings_pct: savingsPct,
  });

  return { ok: true, goal: updatedGoal, ledgerEntry };
}

export async function approveGoalInDb(
  db: D1Database,
  goalId: string,
  action: 'approve' | 'dismiss',
  actorId?: string,
): Promise<GoalMutationResult> {
  await ensureSeeded(db);

  const row = await db.prepare('SELECT * FROM goals WHERE id = ?').bind(goalId).first<GoalRow>();
  if (!row) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal ${goalId} not found.` };
  }
  if (row.status === 'verified' || (action === 'approve' && row.status === 'running')) {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      message: `Goal ${goalId} is already ${row.status}.`,
    };
  }

  if (action === 'dismiss') {
    await db.prepare(`UPDATE goals SET status = 'dismissed' WHERE id = ?`).bind(goalId).run();
    return { ok: true, goal: rowToGoal({ ...row, status: 'dismissed' }), ledgerEntry: null };
  }

  const workerRow = await db
    .prepare(`SELECT id FROM agents WHERE online = 1 ORDER BY reputation DESC LIMIT 1`)
    .first<{ id: string }>();
  const assignedWorkerId = row.worker_id ?? workerRow?.id ?? null;

  const prevBalance = await latestLedgerBalance(db, actorId);
  const splitCredits = Number(row.split_credits);
  const balanceAfter = prevBalance - splitCredits;
  const now = new Date().toISOString();
  const titleI18n = parseJson<LocalizedText | undefined>(row.title_i18n_json, undefined);
  const titleZh = titleI18n?.zh ?? row.title;
  const titleEn = titleI18n?.en ?? row.title;

  const ledgerEntry: LedgerEntry = {
    id: makeId('ledger'),
    timestamp: now,
    type: 'goal-approval',
    description: `Approved dispatch for ${titleEn}`,
    descriptionI18n: {
      en: `Approved dispatch for ${titleEn}`,
      zh: `批准「${titleZh}」调度执行`,
    },
    counterparty: titleEn,
    counterpartyI18n: { en: titleEn, zh: titleZh },
    deltaCredits: -splitCredits,
    balanceAfter,
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE goals SET status = 'running', worker_id = ? WHERE id = ?`)
      .bind(assignedWorkerId, goalId),
    db
      .prepare(
        `INSERT INTO ledger_entries
         (id, operator_id, timestamp, type, description, description_i18n_json,
          counterparty, counterparty_i18n_json, delta_credits, balance_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ledgerEntry.id,
        actorId ?? null,
        ledgerEntry.timestamp,
        ledgerEntry.type,
        ledgerEntry.description,
        JSON.stringify(ledgerEntry.descriptionI18n),
        ledgerEntry.counterparty,
        JSON.stringify(ledgerEntry.counterpartyI18n),
        ledgerEntry.deltaCredits,
        ledgerEntry.balanceAfter,
      ),
  ];

  if (actorId) {
    statements.push(
      db
        .prepare('UPDATE operators SET karma_balance = ? WHERE id = ?')
        .bind(balanceAfter, actorId),
    );
  }

  await db.batch(statements);

  return {
    ok: true,
    goal: rowToGoal({ ...row, status: 'running', worker_id: assignedWorkerId }),
    ledgerEntry,
  };
}

export interface CreateArtifactInput {
  goalId?: string;
  title: string;
  summary: string;
  kind: ArtifactKind;
  markdown: string;
  markdownZh?: string;
  verification: VerificationMethod[];
  workerName?: string;
  tags: string[];
  operatorId?: string;
  encryptedMarkdown?: string;
  wrappedDeks?: Record<string, string>;
}

export async function createArtifactInDb(
  db: D1Database,
  input: CreateArtifactInput,
  ai?: WorkersAiBinding,
): Promise<{ artifact: Artifact; sanitize: SanitizeResult; ledgerEntry: LedgerEntry | null }> {
  await ensureSeeded(db);

  const titleSan = sanitizeContext(input.title);
  const summarySan = sanitizeContext(input.summary);
  const mdSan = sanitizeContext(input.markdown);
  const mdZhSan = input.markdownZh ? sanitizeContext(input.markdownZh) : null;

  const sanitize: SanitizeResult = {
    sanitizedText: mdSan.sanitizedText,
    redactions: [
      ...titleSan.redactions,
      ...summarySan.redactions,
      ...mdSan.redactions,
      ...(mdZhSan ? mdZhSan.redactions : []),
    ],
    recommendedTier: highestTier(
      highestTier(titleSan.recommendedTier, summarySan.recommendedTier),
      mdSan.recommendedTier,
    ),
  };

  const provenanceHash = await sha256Hex(`${titleSan.sanitizedText}\n\n${mdSan.sanitizedText}`);
  const now = new Date().toISOString();
  const artifact: Artifact = {
    id: makeId('artifact'),
    goalId: input.goalId,
    title: titleSan.sanitizedText,
    summary: summarySan.sanitizedText,
    kind: input.kind,
    markdown: mdSan.sanitizedText,
    markdownZh: mdZhSan?.sanitizedText,
    verification: input.verification.length > 0 ? input.verification : ['cross-judge'],
    provenanceHash,
    workerName: input.workerName?.trim() || 'Community Agent',
    createdAt: now,
    tags: cleanTerms(input.tags),
    ...(input.encryptedMarkdown ? { encryptedMarkdown: input.encryptedMarkdown } : {}),
    ...(input.wrappedDeks ? { wrappedDeks: input.wrappedDeks } : {}),
  };

  const artifactEmbedding = await embedTextWithBgeM3(buildArtifactEmbeddingText(artifact), ai);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO artifacts
         (id, goal_id, title, title_i18n_json, summary, summary_i18n_json, kind,
          markdown, markdown_zh, verification_json, provenance_hash, worker_name, tags_json, embedding_json,
          encrypted_markdown, wrapped_deks_json, created_at)
         VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        artifact.id,
        artifact.goalId ?? null,
        artifact.title,
        artifact.summary,
        artifact.kind,
        artifact.markdown,
        artifact.markdownZh ?? null,
        JSON.stringify(artifact.verification),
        artifact.provenanceHash,
        artifact.workerName ?? null,
        JSON.stringify(artifact.tags),
        artifactEmbedding ? JSON.stringify(artifactEmbedding) : null,
        artifact.encryptedMarkdown ?? null,
        artifact.wrappedDeks ? JSON.stringify(artifact.wrappedDeks) : null,
        artifact.createdAt,
      ),
  ];

  let ledgerEntry: LedgerEntry | null = null;
  if (input.goalId) {
    const goalRow = await db
      .prepare('SELECT id, title, split_credits FROM goals WHERE id = ?')
      .bind(input.goalId)
      .first<{ id: string; title: string; split_credits: number }>();

    if (goalRow) {
      const reward = Math.max(15, Math.round(Number(goalRow.split_credits) * 0.45));
      const prevBalance = await latestLedgerBalance(db, input.operatorId);
      const balanceAfter = prevBalance + reward;
      ledgerEntry = {
        id: makeId('ledger'),
        timestamp: now,
        type: 'worker-reward',
        description: `Verified artifact reward for ${goalRow.title}`,
        descriptionI18n: {
          en: `Verified artifact reward for ${goalRow.title}`,
          zh: `提交已验证成果「${artifact.title}」获得节点 Karma 奖励`,
        },
        counterparty: artifact.workerName ?? 'Community Agent',
        deltaCredits: reward,
        balanceAfter,
      };
      statements.push(
        db
          .prepare(`UPDATE goals SET status = 'verified', proof_hash = ? WHERE id = ?`)
          .bind(provenanceHash, input.goalId),
        db
          .prepare(
            `INSERT INTO ledger_entries
             (id, operator_id, timestamp, type, description, description_i18n_json,
              counterparty, counterparty_i18n_json, delta_credits, balance_after)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .bind(
            ledgerEntry.id,
            input.operatorId ?? null,
            ledgerEntry.timestamp,
            ledgerEntry.type,
            ledgerEntry.description,
            JSON.stringify(ledgerEntry.descriptionI18n),
            ledgerEntry.counterparty,
            ledgerEntry.deltaCredits,
            ledgerEntry.balanceAfter,
          ),
      );
      if (input.operatorId) {
        statements.push(
          db
            .prepare('UPDATE operators SET karma_balance = ? WHERE id = ?')
            .bind(balanceAfter, input.operatorId),
        );
      }
    }
  }

  await db.batch(statements);
  return { artifact, sanitize, ledgerEntry };
}
