/**
 * agenet.si V2 Commit-Reveal Delivery & Cross-Judge Verification.
 *
 * Reuses `makeId` / `sanitizeContext` from `src/core/engine.ts`,
 * `ensureSeeded` / `sha256Hex` / `D1Database` from `worker/d1.ts`, and
 * `extractBilingualConcepts` from `worker/semantic.ts`.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import type { LedgerEntry, SanitizeResult } from '../src/core/types.ts';
import {
  ensureSeeded,
  sha256Hex,
  type D1Database,
  type D1PreparedStatement,
} from './d1.ts';
import { extractBilingualConcepts } from './semantic.ts';

export type CommitStatus = 'committed' | 'revealed' | 'verified' | 'slashed';
export type VerdictKind = 'pass' | 'fail';

export interface ArtifactQualityScore {
  score: number;
  verdict: VerdictKind;
  reasons: string[];
}

export interface ArtifactCommit {
  id: string;
  goalId?: string;
  shardId?: string;
  workerDeviceId: string;
  operatorId?: string;
  commitHash: string;
  saltHint?: string;
  escrowCredits: number;
  revealedMarkdown?: string;
  status: CommitStatus;
  createdAt: string;
  revealedAt?: string;
}

export interface VerificationVerdict {
  id: string;
  commitId: string;
  verifierDeviceId?: string;
  score: number;
  verdict: VerdictKind;
  reasons: string[];
  createdAt: string;
}

export interface CommitArtifactInput {
  goalId?: string;
  shardId?: string;
  workerDeviceId: string;
  operatorId?: string;
  commitHash?: string;
  markdown?: string;
  salt?: string;
  saltHint?: string;
  escrowCredits?: number;
}

export interface RevealArtifactInput {
  commitId: string;
  markdown: string;
  salt: string;
  goalTitle?: string;
  goalTags?: readonly string[];
}

export interface SubmitVerdictInput {
  commitId: string;
  verifierDeviceId?: string;
  score: number;
  verdict: VerdictKind;
  reasons?: readonly string[];
}

interface CommitRow {
  id: string;
  goal_id: string | null;
  shard_id: string | null;
  worker_device_id: string;
  operator_id: string | null;
  commit_hash: string;
  salt_hint: string | null;
  escrow_credits: number;
  revealed_markdown: string | null;
  status: CommitStatus;
  created_at: string;
  revealed_at: string | null;
}

type ApiErr = { ok: false; status: number; code: string; message: string };

const SHA256_RE = /^[a-f0-9]{64}$/;
const PASS_THRESHOLD = 0.58;
const REPUTATION_FLOOR = 0.5;
const REPUTATION_CEILING = 5.0;
const REPUTATION_PENALTY = 0.5;

const VERIFICATION_DDL = [
  `CREATE TABLE IF NOT EXISTS artifact_commits (
     id TEXT PRIMARY KEY,
     goal_id TEXT,
     shard_id TEXT,
     worker_device_id TEXT NOT NULL,
     operator_id TEXT,
     commit_hash TEXT NOT NULL,
     salt_hint TEXT,
     escrow_credits REAL NOT NULL DEFAULT 0,
     revealed_markdown TEXT,
     status TEXT NOT NULL DEFAULT 'committed',
     created_at TEXT NOT NULL,
     revealed_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_artifact_commits_status ON artifact_commits(status)`,
  `CREATE INDEX IF NOT EXISTS idx_artifact_commits_goal_id ON artifact_commits(goal_id)`,
  `CREATE INDEX IF NOT EXISTS idx_artifact_commits_worker ON artifact_commits(worker_device_id)`,
  `CREATE TABLE IF NOT EXISTS verification_verdicts (
     id TEXT PRIMARY KEY,
     commit_id TEXT NOT NULL,
     verifier_device_id TEXT,
     score REAL NOT NULL,
     verdict TEXT NOT NULL,
     reasons_json TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_verification_verdicts_commit_id ON verification_verdicts(commit_id)`,
];

const migratedVerificationDbs = new WeakSet<D1Database>();

/** Idempotently create V2 commit-reveal verification tables on older D1 databases. */
export async function ensureV2VerificationSchema(db: D1Database): Promise<void> {
  if (migratedVerificationDbs.has(db)) return;
  for (const sql of VERIFICATION_DDL) {
    await db.prepare(sql).run();
  }
  migratedVerificationDbs.add(db);
}

/* -------------------------------------------------------------------------- */
/* Deterministic heuristic cross-judge scorer                                 */
/* -------------------------------------------------------------------------- */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'are',
  'was', 'were', 'will', 'can', 'how', 'use', 'using', 'via', 'per', 'all',
  'our', 'your', 'not', 'but', 'than', 'then', 'when', 'what', 'which', 'out',
  'new', 'run', 'set', 'get', 'study', 'report', 'build', 'make', 'create',
]);

const BOILERPLATE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'lorem_ipsum', re: /\blorem\s+ipsum\b|\bdolor\s+sit\s+amet\b/i },
  { label: 'placeholder_token', re: /\b(?:tbd|todo|fixme|placeholder|coming\s+soon)\b|\bxxx+\b/i },
  { label: 'template_slot', re: /\[\s*(?:your|insert|add|fill|replace|title|summary|name|content|todo)\b[^\]\n]{0,40}\]|<\s*(?:insert|your|todo|placeholder)\b[^>\n]{0,40}>/i },
  { label: 'ai_refusal_or_filler', re: /\bas\s+an\s+(?:ai|artificial\s+intelligence|large\s+language\s+model)\b|\bi(?:'m|\s+am)\s+sorry,?\s+(?:but\s+)?i\s+(?:cannot|can't)\b|\bi\s+cannot\s+(?:complete|fulfill|provide|access|browse|run)\b|\bas\s+a\s+language\s+model\b/i },
  { label: 'zh_placeholder_or_refusal', re: /作为(?:一个)?\s*(?:ai|人工智能|大语言模型)|无法(?:完成|提供|访问|执行)|请自行(?:补充|填写|替换|完善)|待补充|占位符|示例文本|此处(?:填写|补充|省略)/i },
  { label: 'generic_filler_phrase', re: /\bin\s+this\s+section,?\s+we\s+will\s+discuss\b|\bmore\s+details\s+(?:will\s+be\s+added|to\s+follow)\b|\bcontent\s+goes\s+here\b/i },
];

function extractGoalTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  for (const tok of lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    if (!STOP_WORDS.has(tok) && tok.length >= 2) tokens.add(tok);
  }
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length >= 2) {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function measureUnitWeight(text: string): number {
  const enWords = (text.match(/[a-z0-9][a-z0-9_.-]*/gi) ?? []).length;
  const cjkChars = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return enWords + cjkChars * 0.6;
}

function checkRepetition(markdown: string): { repeatedLines: number; uniqueRatio: number } {
  const units = markdown
    .split(/[\n。！？!?]+/)
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter((s) => s.length >= 16 && !/^[-|:\s#=*`]+$/.test(s));
  if (units.length < 3) return { repeatedLines: 0, uniqueRatio: 1 };

  const counts = new Map<string, number>();
  for (const u of units) counts.set(u, (counts.get(u) ?? 0) + 1);
  let maxRepeat = 0;
  for (const c of counts.values()) {
    if (c > maxRepeat) maxRepeat = c;
  }
  return {
    repeatedLines: maxRepeat >= 3 ? maxRepeat : 0,
    uniqueRatio: counts.size / units.length,
  };
}

/**
 * Deterministic cross-judge quality scorer for revealed Markdown deliverables.
 * Checks substance length, boilerplate/refusal/placeholder patterns, repetition,
 * structural evidence (headings/tables/code/metrics), and ZH/EN goal alignment.
 */
export function scoreArtifactQuality(
  goalTitle: string,
  goalTags: readonly string[],
  markdown: string,
): ArtifactQualityScore {
  const trimmed = markdown.trim();
  const reasons: string[] = [];
  let hardFail = false;

  if (trimmed.length === 0) {
    return { score: 0, verdict: 'fail', reasons: ['empty_artifact'] };
  }

  // 1. Substance & length (0..0.28)
  const units = measureUnitWeight(trimmed);
  let lengthScore = 0;
  if (trimmed.length < 140 || units < 24) {
    hardFail = true;
    reasons.push('too_short');
    lengthScore = Math.min(0.08, (units / 24) * 0.08);
  } else if (units < 50) {
    lengthScore = 0.16;
    reasons.push('concise_length');
  } else {
    lengthScore = Math.min(0.28, 0.2 + ((units - 50) / 150) * 0.08);
  }

  // 2. Boilerplate, placeholder, and weak-model refusal detection
  const matchedFluff: string[] = [];
  for (const p of BOILERPLATE_PATTERNS) {
    if (p.re.test(trimmed)) matchedFluff.push(p.label);
  }
  if (matchedFluff.length > 0) {
    hardFail = true;
    reasons.push(...matchedFluff.map((f) => `fluff:${f}`));
  }

  // 3. Repetition / spam detection
  const rep = checkRepetition(trimmed);
  const isSpam = rep.repeatedLines >= 3 || rep.uniqueRatio < 0.62;
  if (isSpam) {
    hardFail = true;
    reasons.push('repetitive_spam');
  }

  // 4. Structure & empirical evidence (0..0.32)
  const headings = (trimmed.match(/^#{1,4}\s+\S/gm) ?? []).length;
  const tableRows = (trimmed.match(/^\|.+\|.+\|/gm) ?? []).length;
  const codeFences = Math.floor((trimmed.match(/```/g) ?? []).length / 2);
  const listItems = (trimmed.match(/^\s*(?:[-*+]|\d+\.)\s+\S/gm) ?? []).length;
  const metrics = (trimmed.match(/\b\d+(?:\.\d+)?\s*(?:%|ms|s|kb|mb|gb|x|tokens?|credits?|rps|qps|p95|p50)\b/gi) ?? []).length;
  const inlineCode = (trimmed.match(/`[^`\n]{2,}`/g) ?? []).length;

  let structureScore = 0;
  if (headings >= 1) structureScore += 0.08;
  if (headings >= 2) structureScore += 0.04;
  if (tableRows >= 2) structureScore += 0.09;
  if (codeFences >= 1) structureScore += 0.08;
  if (listItems >= 2) structureScore += 0.05;
  if (metrics >= 2 || inlineCode >= 2) structureScore += 0.06;
  structureScore = Math.min(0.32, structureScore);

  if (structureScore < 0.12) {
    reasons.push('weak_structure_or_evidence');
  }

  // 5. Goal keyword & bilingual concept overlap (0..0.40)
  const goalBlob = `${goalTitle} ${goalTags.join(' ')}`.trim();
  const goalConcepts = extractBilingualConcepts(goalBlob);
  const docConcepts = extractBilingualConcepts(trimmed);
  const matchedConcepts = [...goalConcepts].filter((c) => docConcepts.has(c));

  const goalTokens = extractGoalTokens(goalBlob);
  const docLower = trimmed.toLowerCase();
  let tokenHits = 0;
  for (const tok of goalTokens) {
    if (docLower.includes(tok)) tokenHits += 1;
  }
  const tokenRatio = goalTokens.size > 0 ? tokenHits / goalTokens.size : 0.5;
  const conceptRatio = goalConcepts.size > 0 ? matchedConcepts.length / goalConcepts.size : 0;

  let overlapScore = 0;
  if (goalBlob.length === 0) {
    overlapScore = 0.25;
  } else if (goalConcepts.size > 0) {
    overlapScore = Math.min(0.4, Math.max(conceptRatio, tokenRatio) * 0.32 + Math.min(conceptRatio, tokenRatio) * 0.12);
    if (matchedConcepts.length === 0 && tokenRatio < 0.25) {
      hardFail = true;
      reasons.push('off_topic');
    }
  } else {
    overlapScore = Math.min(0.4, tokenRatio * 0.42);
    if (goalTokens.size >= 2 && tokenRatio < 0.2) {
      hardFail = true;
      reasons.push('off_topic');
    }
  }

  // Combine score; penalize fluff/spam hard so fraudulent scores clearly drop.
  let raw = lengthScore + structureScore + overlapScore;
  if (matchedFluff.length > 0) raw *= 0.35;
  if (isSpam) raw *= 0.3;
  if (reasons.includes('off_topic')) raw = Math.min(raw, 0.32);
  if (reasons.includes('too_short')) raw = Math.min(raw, 0.28);
  if (hardFail) raw = Math.min(raw, PASS_THRESHOLD - 0.08);

  const score = Number(Math.max(0, Math.min(1, raw)).toFixed(3));
  const verdict: VerdictKind = !hardFail && score >= PASS_THRESHOLD ? 'pass' : 'fail';
  if (verdict === 'pass' && reasons.length === 0) {
    reasons.push('substance_verified', 'goal_aligned');
  }
  return { score, verdict, reasons };
}

/* -------------------------------------------------------------------------- */
/* D1 helpers & CRUD                                                          */
/* -------------------------------------------------------------------------- */

function rowToCommit(row: CommitRow): ArtifactCommit {
  return {
    id: row.id,
    ...(row.goal_id ? { goalId: row.goal_id } : {}),
    ...(row.shard_id ? { shardId: row.shard_id } : {}),
    workerDeviceId: row.worker_device_id,
    ...(row.operator_id ? { operatorId: row.operator_id } : {}),
    commitHash: row.commit_hash,
    ...(row.salt_hint ? { saltHint: row.salt_hint } : {}),
    escrowCredits: Number(row.escrow_credits),
    ...(row.revealed_markdown ? { revealedMarkdown: row.revealed_markdown } : {}),
    status: row.status,
    createdAt: row.created_at,
    ...(row.revealed_at ? { revealedAt: row.revealed_at } : {}),
  };
}

async function latestBalance(db: D1Database, operatorId?: string): Promise<number> {
  if (operatorId) {
    const op = await db
      .prepare('SELECT karma_balance FROM operators WHERE id = ? LIMIT 1')
      .bind(operatorId)
      .first<{ karma_balance: number }>();
    if (op) return Number(op.karma_balance);
  }
  const latest = await db
    .prepare('SELECT balance_after FROM ledger_entries ORDER BY timestamp DESC LIMIT 1')
    .first<{ balance_after: number }>();
  return latest ? Number(latest.balance_after) : 300;
}

export async function commitArtifactInDb(
  db: D1Database,
  input: CommitArtifactInput,
): Promise<{ ok: true; commit: ArtifactCommit } | ApiErr> {
  await ensureSeeded(db);
  await ensureV2VerificationSchema(db);

  const workerDeviceId = input.workerDeviceId.trim();
  if (!workerDeviceId) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '"workerDeviceId" must be a non-empty string.',
    };
  }

  let commitHash = typeof input.commitHash === 'string' ? input.commitHash.trim().toLowerCase() : '';
  if (!commitHash && typeof input.markdown === 'string' && typeof input.salt === 'string') {
    commitHash = await sha256Hex(`${input.markdown}:${input.salt}`);
  }
  if (!SHA256_RE.test(commitHash)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Provide a 64-char hex SHA-256 "commitHash" (sha256Hex(markdown + ":" + salt)).',
    };
  }

  if (input.goalId) {
    const goal = await db
      .prepare('SELECT privacy FROM goals WHERE id = ? LIMIT 1')
      .bind(input.goalId)
      .first<{ privacy: string }>();
    if (goal?.privacy === 'private') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Private goals cannot be committed to shared verification tables.',
      };
    }
  }

  const escrowCredits =
    typeof input.escrowCredits === 'number' && Number.isFinite(input.escrowCredits) && input.escrowCredits >= 0
      ? Number(input.escrowCredits.toFixed(2))
      : 0;
  const saltHint = input.saltHint?.trim()
    ? sanitizeContext(input.saltHint.trim()).sanitizedText.trim().slice(0, 64)
    : undefined;
  const now = new Date().toISOString();
  const commit: ArtifactCommit = {
    id: makeId('commit'),
    ...(input.goalId?.trim() ? { goalId: input.goalId.trim() } : {}),
    ...(input.shardId?.trim() ? { shardId: input.shardId.trim() } : {}),
    workerDeviceId,
    ...(input.operatorId?.trim() ? { operatorId: input.operatorId.trim() } : {}),
    commitHash,
    ...(saltHint ? { saltHint } : {}),
    escrowCredits,
    status: 'committed',
    createdAt: now,
  };

  await db
    .prepare(
      `INSERT INTO artifact_commits
       (id, goal_id, shard_id, worker_device_id, operator_id, commit_hash, salt_hint,
        escrow_credits, revealed_markdown, status, created_at, revealed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'committed', ?, NULL)`,
    )
    .bind(
      commit.id,
      commit.goalId ?? null,
      commit.shardId ?? null,
      commit.workerDeviceId,
      commit.operatorId ?? null,
      commit.commitHash,
      commit.saltHint ?? null,
      commit.escrowCredits,
      commit.createdAt,
    )
    .run();

  return { ok: true, commit };
}

export async function revealArtifactInDb(
  db: D1Database,
  input: RevealArtifactInput,
): Promise<
  | {
      ok: true;
      commit: ArtifactCommit;
      quality: ArtifactQualityScore;
      sanitize: SanitizeResult;
    }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2VerificationSchema(db);

  const commitId = input.commitId.trim();
  if (!commitId || typeof input.markdown !== 'string' || typeof input.salt !== 'string') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '"commitId", "markdown", and "salt" are required strings.',
    };
  }

  const row = await db
    .prepare('SELECT * FROM artifact_commits WHERE id = ? LIMIT 1')
    .bind(commitId)
    .first<CommitRow>();
  if (!row) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Commit "${commitId}" not found.` };
  }
  if (row.status !== 'committed') {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      message: `Commit "${commitId}" is already ${row.status}.`,
    };
  }

  const computedHash = await sha256Hex(`${input.markdown}:${input.salt}`);
  if (computedHash !== row.commit_hash.toLowerCase()) {
    return {
      ok: false,
      status: 400,
      code: 'COMMIT_HASH_MISMATCH',
      message: `SHA-256 mismatch: expected ${row.commit_hash}, computed ${computedHash}.`,
    };
  }

  // Server-side Privacy Firewall double-sanitization before storing revealed content.
  const sanitize = sanitizeContext(input.markdown);
  const revealedMarkdown = sanitize.sanitizedText;

  let goalTitle = input.goalTitle ?? '';
  let goalTags: string[] = input.goalTags ? [...input.goalTags] : [];
  if (row.goal_id) {
    const goal = await db
      .prepare('SELECT title, tags_json, privacy FROM goals WHERE id = ? LIMIT 1')
      .bind(row.goal_id)
      .first<{ title: string; tags_json: string; privacy: string }>();
    if (goal?.privacy === 'private') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Private goal artifacts cannot be revealed into shared D1.',
      };
    }
    if (goal) {
      if (!goalTitle) goalTitle = goal.title;
      if (goalTags.length === 0) {
        try {
          const parsed = JSON.parse(goal.tags_json) as unknown;
          if (Array.isArray(parsed)) goalTags = parsed.filter((x): x is string => typeof x === 'string');
        } catch {
          goalTags = [];
        }
      }
    }
  }

  const quality = scoreArtifactQuality(goalTitle, goalTags, revealedMarkdown);
  const revealedAt = new Date().toISOString();

  await db
    .prepare(
      `UPDATE artifact_commits
       SET revealed_markdown = ?, status = 'revealed', revealed_at = ?
       WHERE id = ? AND status = 'committed'`,
    )
    .bind(revealedMarkdown, revealedAt, commitId)
    .run();

  return {
    ok: true,
    commit: rowToCommit({
      ...row,
      revealed_markdown: revealedMarkdown,
      status: 'revealed',
      revealed_at: revealedAt,
    }),
    quality,
    sanitize,
  };
}

export async function submitVerificationVerdictInDb(
  db: D1Database,
  input: SubmitVerdictInput,
): Promise<
  | {
      ok: true;
      verdict: VerificationVerdict;
      commitStatus: CommitStatus;
      ledgerEntry: LedgerEntry | null;
      workerReputation: number | null;
    }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2VerificationSchema(db);

  const commitId = input.commitId.trim();
  if (!commitId || (input.verdict !== 'pass' && input.verdict !== 'fail')) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '"commitId" is required and "verdict" must be "pass" or "fail".',
    };
  }
  if (typeof input.score !== 'number' || !Number.isFinite(input.score) || input.score < 0 || input.score > 1) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '"score" must be a finite number between 0 and 1.',
    };
  }

  const row = await db
    .prepare('SELECT * FROM artifact_commits WHERE id = ? LIMIT 1')
    .bind(commitId)
    .first<CommitRow>();
  if (!row) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Commit "${commitId}" not found.` };
  }
  if (row.status !== 'revealed') {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      message: `Commit "${commitId}" must be "revealed" before verification (current: ${row.status}).`,
    };
  }

  const now = new Date().toISOString();
  const nextStatus: CommitStatus = input.verdict === 'pass' ? 'verified' : 'slashed';
  const cleanReasons = (input.reasons ?? [])
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map((r) => sanitizeContext(r.trim()).sanitizedText.trim());
  const verdict: VerificationVerdict = {
    id: makeId('verdict'),
    commitId,
    ...(input.verifierDeviceId?.trim() ? { verifierDeviceId: input.verifierDeviceId.trim() } : {}),
    score: Number(input.score.toFixed(3)),
    verdict: input.verdict,
    reasons: cleanReasons,
    createdAt: now,
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO verification_verdicts
         (id, commit_id, verifier_device_id, score, verdict, reasons_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        verdict.id,
        verdict.commitId,
        verdict.verifierDeviceId ?? null,
        verdict.score,
        verdict.verdict,
        JSON.stringify(verdict.reasons),
        verdict.createdAt,
      ),
    db
      .prepare(`UPDATE artifact_commits SET status = ? WHERE id = ? AND status = 'revealed'`)
      .bind(nextStatus, commitId),
  ];

  const agent = await db
    .prepare('SELECT operator_id, reputation FROM agents WHERE id = ? LIMIT 1')
    .bind(row.worker_device_id)
    .first<{ operator_id: string | null; reputation: number | null }>();
  const operatorId = row.operator_id ?? agent?.operator_id ?? undefined;
  const escrow = Number(row.escrow_credits);
  let ledgerEntry: LedgerEntry | null = null;
  let workerReputation: number | null = agent ? Number(agent.reputation ?? 4.5) : null;

  if (input.verdict === 'pass' && escrow > 0) {
    const prev = await latestBalance(db, operatorId);
    const balanceAfter = Number((prev + escrow).toFixed(2));
    ledgerEntry = {
      id: makeId('ledger'),
      timestamp: now,
      type: 'worker-reward',
      description: `Verified commit ${commitId} escrow release`,
      descriptionI18n: {
        en: `Verified commit ${commitId} escrow release`,
        zh: `交叉验算通过，释放承诺 ${commitId} 托管 Karma 奖励`,
      },
      counterparty: row.worker_device_id,
      deltaCredits: escrow,
      balanceAfter,
    };
    statements.push(
      db
        .prepare(
          `INSERT INTO ledger_entries
           (id, operator_id, timestamp, type, description, description_i18n_json,
            counterparty, counterparty_i18n_json, delta_credits, balance_after)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .bind(
          ledgerEntry.id,
          operatorId ?? null,
          ledgerEntry.timestamp,
          ledgerEntry.type,
          ledgerEntry.description,
          JSON.stringify(ledgerEntry.descriptionI18n),
          ledgerEntry.counterparty,
          ledgerEntry.deltaCredits,
          ledgerEntry.balanceAfter,
        ),
    );
    if (operatorId) {
      statements.push(
        db.prepare('UPDATE operators SET karma_balance = ? WHERE id = ?').bind(balanceAfter, operatorId),
      );
    }
  } else if (input.verdict === 'fail') {
    if (escrow > 0) {
      const prev = await latestBalance(db, operatorId);
      const balanceAfter = Number(Math.max(0, prev - escrow).toFixed(2));
      ledgerEntry = {
        id: makeId('ledger'),
        timestamp: now,
        type: 'adjustment',
        description: `Slashed escrow for failed commit ${commitId}`,
        descriptionI18n: {
          en: `Slashed escrow for failed commit ${commitId}`,
          zh: `交叉验算未通过，罚没承诺 ${commitId} 托管 Karma`,
        },
        counterparty: row.worker_device_id,
        deltaCredits: -escrow,
        balanceAfter,
      };
      statements.push(
        db
          .prepare(
            `INSERT INTO ledger_entries
             (id, operator_id, timestamp, type, description, description_i18n_json,
              counterparty, counterparty_i18n_json, delta_credits, balance_after)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .bind(
            ledgerEntry.id,
            operatorId ?? null,
            ledgerEntry.timestamp,
            ledgerEntry.type,
            ledgerEntry.description,
            JSON.stringify(ledgerEntry.descriptionI18n),
            ledgerEntry.counterparty,
            ledgerEntry.deltaCredits,
            ledgerEntry.balanceAfter,
          ),
      );
      if (operatorId) {
        statements.push(
          db.prepare('UPDATE operators SET karma_balance = ? WHERE id = ?').bind(balanceAfter, operatorId),
        );
      }
    }
    if (agent) {
      workerReputation = Number(
        Math.max(REPUTATION_FLOOR, Math.min(REPUTATION_CEILING, (agent.reputation ?? 4.5) - REPUTATION_PENALTY)).toFixed(2),
      );
      statements.push(
        db
          .prepare(
            'UPDATE agents SET reputation = MAX(?, MIN(?, COALESCE(reputation, 4.5) - ?)) WHERE id = ?',
          )
          .bind(REPUTATION_FLOOR, REPUTATION_CEILING, REPUTATION_PENALTY, row.worker_device_id),
      );
    }
  }

  await db.batch(statements);
  return { ok: true, verdict, commitStatus: nextStatus, ledgerEntry, workerReputation };
}
