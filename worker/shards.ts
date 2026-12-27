/**
 * agenet.si V2 Task DAG & Goal Shards (1:N fan-out, N:1 fan-in reduce).
 *
 * Reuses `ensureSeeded` / `sha256Hex` / `D1Database` from `worker/d1.ts` and
 * `makeId` / `sanitizeContext` from `src/core/engine.ts`.
 * Private goals are strictly rejected from external sharding, claiming, and reducing.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import type { Artifact, LedgerEntry } from '../src/core/types.ts';
import {
  ensureSeeded,
  sha256Hex,
  type D1Database,
  type D1PreparedStatement,
} from './d1.ts';

export type ShardStatus = 'open' | 'leased' | 'submitted' | 'verified' | 'failed';
export type FanInPolicy = 'all' | 'quorum';

export interface GoalShard {
  id: string;
  goalId: string;
  shardIndex: number;
  title: string;
  status: ShardStatus;
  dependencyShardIds: string[];
  encryptedPayload?: string;
  wrappedDek?: string;
  workerDeviceId?: string;
  rewardCredits: number;
  resultArtifactId?: string;
  resultMarkdown?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ShardLease {
  goalId: string;
  shardId: string;
  deviceId: string;
  operatorId?: string;
  claimedAt: string;
  leaseExpiresAt: string;
  leaseSeconds: number;
}

export interface ShardProgress {
  total: number;
  open: number;
  leased: number;
  submitted: number;
  verified: number;
  failed: number;
  requiredForFanIn: number;
  fanInPolicy: FanInPolicy;
  readyToReduce: boolean;
}

export interface ShardSpecInput {
  title: string;
  dependencyShardIndices?: number[];
  encryptedPayload?: string;
  wrappedDek?: string;
  rewardCredits?: number;
}

export interface ClaimShardInput {
  deviceId: string;
  operatorId?: string;
  goalId?: string;
  leaseSeconds?: number;
}

export interface SubmitShardInput {
  deviceId: string;
  operatorId?: string;
  resultMarkdown?: string;
  resultArtifactId?: string;
  failed?: boolean;
}

export interface ReduceShardsInput {
  title?: string;
  summary?: string;
  markdown?: string;
  workerName?: string;
  operatorId?: string;
}

interface ShardRow {
  id: string;
  goal_id: string;
  shard_index: number;
  title: string;
  status: ShardStatus;
  dependency_shard_ids_json: string;
  encrypted_payload: string | null;
  wrapped_dek: string | null;
  worker_device_id: string | null;
  reward_credits: number;
  result_artifact_id: string | null;
  result_markdown: string | null;
  created_at: string;
  updated_at: string;
}

interface GoalRow {
  id: string;
  title: string;
  summary: string;
  privacy: string;
  tags_json: string;
  total_budget_credits: number;
  split_credits: number;
  status: string;
  fan_in_policy: string | null;
  proof_hash: string | null;
}

type ApiErr = { ok: false; status: number; code: string; message: string };

const DEFAULT_LEASE_SECONDS = 1800;
const MIN_LEASE_SECONDS = 60;
const MAX_LEASE_SECONDS = 7200;
const MAX_SHARDS = 64;

const SHARD_DDL = [
  `CREATE TABLE IF NOT EXISTS goal_shards (
     id TEXT PRIMARY KEY,
     goal_id TEXT NOT NULL,
     shard_index INTEGER NOT NULL,
     title TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open',
     dependency_shard_ids_json TEXT NOT NULL DEFAULT '[]',
     encrypted_payload TEXT,
     wrapped_dek TEXT,
     worker_device_id TEXT,
     reward_credits REAL NOT NULL DEFAULT 0,
     result_artifact_id TEXT,
     result_markdown TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_goal_shards_goal_id ON goal_shards(goal_id, shard_index)`,
  `CREATE INDEX IF NOT EXISTS idx_goal_shards_status ON goal_shards(status)`,
  `CREATE TABLE IF NOT EXISTS shard_leases (
     goal_id TEXT NOT NULL,
     shard_id TEXT NOT NULL,
     device_id TEXT NOT NULL,
     operator_id TEXT,
     claimed_at TEXT NOT NULL,
     lease_expires_at TEXT NOT NULL,
     PRIMARY KEY (goal_id, shard_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_shard_leases_expires ON shard_leases(lease_expires_at)`,
];

const SHARD_ALTERS = [
  'ALTER TABLE goals ADD COLUMN parent_goal_id TEXT',
  'ALTER TABLE goals ADD COLUMN fan_in_policy TEXT',
];

const migratedShardDbs = new WeakSet<D1Database>();

/** Idempotently create shard tables and goal DAG columns on older D1 databases. */
export async function ensureV2ShardSchema(db: D1Database): Promise<void> {
  if (migratedShardDbs.has(db)) return;
  for (const sql of SHARD_DDL) {
    await db.prepare(sql).run();
  }
  for (const sql of SHARD_ALTERS) {
    try {
      await db.prepare(sql).run();
    } catch {
      /* column already exists */
    }
  }
  migratedShardDbs.add(db);
}

function normalizePolicy(raw?: string | null): FanInPolicy {
  return raw === 'quorum' ? 'quorum' : 'all';
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function rowToShard(row: ShardRow): GoalShard {
  return {
    id: row.id,
    goalId: row.goal_id,
    shardIndex: Number(row.shard_index),
    title: row.title,
    status: row.status,
    dependencyShardIds: parseJsonArray(row.dependency_shard_ids_json),
    ...(row.encrypted_payload ? { encryptedPayload: row.encrypted_payload } : {}),
    ...(row.wrapped_dek ? { wrappedDek: row.wrapped_dek } : {}),
    ...(row.worker_device_id ? { workerDeviceId: row.worker_device_id } : {}),
    rewardCredits: Number(row.reward_credits),
    ...(row.result_artifact_id ? { resultArtifactId: row.result_artifact_id } : {}),
    ...(row.result_markdown ? { resultMarkdown: row.result_markdown } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function computeProgress(shards: readonly GoalShard[], policy: FanInPolicy): ShardProgress {
  let open = 0;
  let leased = 0;
  let submitted = 0;
  let verified = 0;
  let failed = 0;
  for (const s of shards) {
    if (s.status === 'open') open += 1;
    else if (s.status === 'leased') leased += 1;
    else if (s.status === 'submitted') submitted += 1;
    else if (s.status === 'verified') verified += 1;
    else if (s.status === 'failed') failed += 1;
  }
  const total = shards.length;
  const requiredForFanIn = policy === 'quorum' ? Math.ceil(total / 2) : total;
  return {
    total,
    open,
    leased,
    submitted,
    verified,
    failed,
    requiredForFanIn,
    fanInPolicy: policy,
    readyToReduce: total > 0 && submitted + verified >= requiredForFanIn,
  };
}

async function fetchGoalRow(db: D1Database, goalId: string): Promise<GoalRow | null> {
  return db
    .prepare(
      `SELECT id, title, summary, privacy, tags_json, total_budget_credits, split_credits,
              status, fan_in_policy, proof_hash
       FROM goals WHERE id = ? LIMIT 1`,
    )
    .bind(goalId)
    .first<GoalRow>();
}

async function fetchShardRows(db: D1Database, goalId: string): Promise<ShardRow[]> {
  const res = await db
    .prepare('SELECT * FROM goal_shards WHERE goal_id = ? ORDER BY shard_index ASC')
    .bind(goalId)
    .all<ShardRow>();
  return res.results;
}

async function operatorBalance(db: D1Database, operatorId: string): Promise<number> {
  const op = await db
    .prepare('SELECT karma_balance FROM operators WHERE id = ? LIMIT 1')
    .bind(operatorId)
    .first<{ karma_balance: number }>();
  return op ? Number(op.karma_balance) : 300;
}

export async function splitGoalIntoShards(
  db: D1Database,
  goalId: string,
  specs: readonly ShardSpecInput[],
  fanInPolicy: FanInPolicy = 'all',
): Promise<
  | { ok: true; goalId: string; fanInPolicy: FanInPolicy; shards: GoalShard[]; progress: ShardProgress }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2ShardSchema(db);

  if (!Array.isArray(specs) || specs.length === 0 || specs.length > MAX_SHARDS) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: `"shards" must contain between 1 and ${MAX_SHARDS} items.`,
    };
  }

  const goal = await fetchGoalRow(db, goalId);
  if (!goal) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal "${goalId}" not found.` };
  }
  if (goal.privacy === 'private') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Private goals cannot be sharded for external execution.',
    };
  }

  const policy = normalizePolicy(fanInPolicy);
  const existing = await fetchShardRows(db, goalId);
  if (existing.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: `Goal "${goalId}" is already split into ${existing.length} shards.`,
    };
  }

  const budget =
    Number(goal.total_budget_credits) > 0
      ? Number(goal.total_budget_credits)
      : Math.max(0, Number(goal.split_credits) || 0);
  const defaultReward = Number((budget / specs.length).toFixed(2));
  const ids = specs.map(() => makeId('shard'));
  const now = new Date().toISOString();
  const created: GoalShard[] = [];
  const statements: D1PreparedStatement[] = [];

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const cleanTitle =
      typeof spec.title === 'string' ? sanitizeContext(spec.title.trim()).sanitizedText.trim() : '';
    if (!cleanTitle) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: `shards[${i}].title must be a non-empty string.`,
      };
    }

    const depIds: string[] = [];
    if (Array.isArray(spec.dependencyShardIndices)) {
      const seen = new Set<string>();
      for (const idx of spec.dependencyShardIndices) {
        if (Number.isInteger(idx) && idx >= 0 && idx < specs.length && idx !== i && !seen.has(ids[idx])) {
          seen.add(ids[idx]);
          depIds.push(ids[idx]);
        }
      }
    }

    const rewardCredits =
      typeof spec.rewardCredits === 'number' && Number.isFinite(spec.rewardCredits) && spec.rewardCredits >= 0
        ? Number(spec.rewardCredits.toFixed(2))
        : defaultReward;
    const encryptedPayload =
      typeof spec.encryptedPayload === 'string' && spec.encryptedPayload.trim()
        ? spec.encryptedPayload.trim()
        : undefined;
    const wrappedDek =
      typeof spec.wrappedDek === 'string' && spec.wrappedDek.trim()
        ? spec.wrappedDek.trim()
        : undefined;

    const shard: GoalShard = {
      id: ids[i],
      goalId,
      shardIndex: i,
      title: cleanTitle,
      status: 'open',
      dependencyShardIds: depIds,
      ...(encryptedPayload ? { encryptedPayload } : {}),
      ...(wrappedDek ? { wrappedDek } : {}),
      rewardCredits,
      createdAt: now,
      updatedAt: now,
    };
    created.push(shard);

    statements.push(
      db
        .prepare(
          `INSERT INTO goal_shards
           (id, goal_id, shard_index, title, status, dependency_shard_ids_json,
            encrypted_payload, wrapped_dek, worker_device_id, reward_credits,
            result_artifact_id, result_markdown, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)`,
        )
        .bind(
          shard.id,
          goalId,
          i,
          shard.title,
          JSON.stringify(depIds),
          encryptedPayload ?? null,
          wrappedDek ?? null,
          rewardCredits,
          now,
          now,
        ),
    );
  }

  statements.push(
    db.prepare('UPDATE goals SET fan_in_policy = ? WHERE id = ?').bind(policy, goalId),
  );
  await db.batch(statements);

  return {
    ok: true,
    goalId,
    fanInPolicy: policy,
    shards: created,
    progress: computeProgress(created, policy),
  };
}

export async function listGoalShards(
  db: D1Database,
  goalId: string,
): Promise<
  | {
      ok: true;
      goalId: string;
      goalStatus: string;
      fanInPolicy: FanInPolicy;
      proofHash?: string;
      shards: GoalShard[];
      progress: ShardProgress;
    }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2ShardSchema(db);

  const goal = await fetchGoalRow(db, goalId);
  if (!goal) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal "${goalId}" not found.` };
  }
  const policy = normalizePolicy(goal.fan_in_policy);
  const shards = (await fetchShardRows(db, goalId)).map(rowToShard);
  return {
    ok: true,
    goalId,
    goalStatus: goal.status,
    fanInPolicy: policy,
    ...(goal.proof_hash ? { proofHash: goal.proof_hash } : {}),
    shards,
    progress: computeProgress(shards, policy),
  };
}

export async function claimNextShard(
  db: D1Database,
  input: ClaimShardInput,
): Promise<
  | { ok: true; claimed: true; lease: ShardLease; shard: GoalShard }
  | { ok: true; claimed: false; lease: null; shard: null; reason: string }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2ShardSchema(db);

  const now = new Date();
  const nowIso = now.toISOString();
  const leaseSeconds = Math.min(
    MAX_LEASE_SECONDS,
    Math.max(MIN_LEASE_SECONDS, Math.round(input.leaseSeconds ?? DEFAULT_LEASE_SECONDS)),
  );

  // Reclaim expired shard leases so stalled workers release their shards.
  const expired = await db
    .prepare('SELECT goal_id, shard_id FROM shard_leases WHERE lease_expires_at <= ?')
    .bind(nowIso)
    .all<{ goal_id: string; shard_id: string }>();
  if (expired.results.length > 0) {
    await db.batch([
      db.prepare('DELETE FROM shard_leases WHERE lease_expires_at <= ?').bind(nowIso),
      ...expired.results.map((r) =>
        db
          .prepare(
            `UPDATE goal_shards SET status = 'open', worker_device_id = NULL, updated_at = ?
             WHERE id = ? AND goal_id = ? AND status = 'leased'`,
          )
          .bind(nowIso, r.shard_id, r.goal_id),
      ),
    ]);
  }

  if (input.goalId) {
    const goal = await fetchGoalRow(db, input.goalId);
    if (!goal) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal "${input.goalId}" not found.` };
    }
    if (goal.privacy === 'private') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Private goal shards cannot be claimed externally.',
      };
    }
  }

  const [shardsRes, activeRes] = await Promise.all([
    input.goalId
      ? db
          .prepare('SELECT * FROM goal_shards WHERE goal_id = ? ORDER BY shard_index ASC')
          .bind(input.goalId)
          .all<ShardRow>()
      : db
          .prepare(
            `SELECT s.* FROM goal_shards s
             JOIN goals g ON g.id = s.goal_id
             WHERE g.privacy != 'private'
             ORDER BY s.created_at ASC, s.shard_index ASC`,
          )
          .all<ShardRow>(),
    db
      .prepare('SELECT shard_id FROM shard_leases WHERE lease_expires_at > ?')
      .bind(nowIso)
      .all<{ shard_id: string }>(),
  ]);

  const activeLeases = new Set(activeRes.results.map((r) => r.shard_id));
  const byId = new Map<string, ShardRow>();
  for (const row of shardsRes.results) byId.set(row.id, row);

  const chosen = shardsRes.results.find((row) => {
    if (row.status !== 'open' || activeLeases.has(row.id)) return false;
    const deps = parseJsonArray(row.dependency_shard_ids_json);
    return deps.every((depId) => {
      const dep = byId.get(depId);
      return dep?.status === 'submitted' || dep?.status === 'verified';
    });
  });

  if (!chosen) {
    return {
      ok: true,
      claimed: false,
      lease: null,
      shard: null,
      reason: 'No unleased open shards with satisfied dependencies are available.',
    };
  }

  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
  const [, updateRes] = await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO shard_leases (goal_id, shard_id, device_id, operator_id, claimed_at, lease_expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(chosen.goal_id, chosen.id, input.deviceId, input.operatorId ?? null, nowIso, leaseExpiresAt),
    db
      .prepare(
        `UPDATE goal_shards SET status = 'leased', worker_device_id = ?, updated_at = ?
         WHERE id = ? AND status = 'open'`,
      )
      .bind(input.deviceId, nowIso, chosen.id),
  ]);

  const changes = Number((updateRes.meta as { changes?: number }).changes ?? 1);
  if (changes === 0) {
    return {
      ok: true,
      claimed: false,
      lease: null,
      shard: null,
      reason: 'Shard was claimed concurrently by another worker. Retry to pick the next shard.',
    };
  }

  return {
    ok: true,
    claimed: true,
    lease: {
      goalId: chosen.goal_id,
      shardId: chosen.id,
      deviceId: input.deviceId,
      ...(input.operatorId ? { operatorId: input.operatorId } : {}),
      claimedAt: nowIso,
      leaseExpiresAt,
      leaseSeconds,
    },
    shard: rowToShard({ ...chosen, status: 'leased', worker_device_id: input.deviceId, updated_at: nowIso }),
  };
}

export async function submitShardResult(
  db: D1Database,
  goalId: string,
  shardId: string,
  input: SubmitShardInput,
): Promise<
  | {
      ok: true;
      shard: GoalShard;
      progress: ShardProgress;
      goalStatus: string;
      ledgerEntries: LedgerEntry[];
    }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2ShardSchema(db);

  const shardRow = await db
    .prepare('SELECT * FROM goal_shards WHERE id = ? AND goal_id = ? LIMIT 1')
    .bind(shardId, goalId)
    .first<ShardRow>();
  if (!shardRow) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Shard "${shardId}" not found on goal "${goalId}".` };
  }

  const lease = await db
    .prepare('SELECT device_id, operator_id FROM shard_leases WHERE goal_id = ? AND shard_id = ? LIMIT 1')
    .bind(goalId, shardId)
    .first<{ device_id: string; operator_id: string | null }>();

  if (!lease) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Shard has no active lease. Claim it first via POST /api/jobs/claim with mode "shard".',
    };
  }

  const sameDevice = lease.device_id === input.deviceId;
  const sameOperator = Boolean(input.operatorId && lease.operator_id && lease.operator_id === input.operatorId);
  if (!sameDevice && !sameOperator) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only the lease holder device or operator can submit this shard.',
    };
  }

  const now = new Date().toISOString();
  const cleanMarkdown =
    typeof input.resultMarkdown === 'string' && input.resultMarkdown.trim()
      ? sanitizeContext(input.resultMarkdown.trim()).sanitizedText
      : null;
  const resultArtifactId =
    typeof input.resultArtifactId === 'string' && input.resultArtifactId.trim()
      ? input.resultArtifactId.trim()
      : null;
  const nextStatus: ShardStatus = input.failed ? 'failed' : 'submitted';

  await db.batch([
    db.prepare('DELETE FROM shard_leases WHERE goal_id = ? AND shard_id = ?').bind(goalId, shardId),
    db
      .prepare(
        `UPDATE goal_shards
         SET status = ?, result_artifact_id = ?, result_markdown = ?, updated_at = ?
         WHERE id = ? AND goal_id = ?`,
      )
      .bind(nextStatus, resultArtifactId, cleanMarkdown, now, shardId, goalId),
  ]);

  const [goal, allRows] = await Promise.all([fetchGoalRow(db, goalId), fetchShardRows(db, goalId)]);
  const policy = normalizePolicy(goal?.fan_in_policy);
  const allShards = allRows.map(rowToShard);
  const progress = computeProgress(allShards, policy);
  let goalStatus = goal?.status ?? 'running';
  const ledgerEntries: LedgerEntry[] = [];

  if (!input.failed && goal && progress.readyToReduce && goal.status !== 'verified' && goal.status !== 'ready_to_reduce') {
    goalStatus = 'ready_to_reduce';
    const settleStmts: D1PreparedStatement[] = [
      db.prepare(`UPDATE goals SET status = 'ready_to_reduce' WHERE id = ?`).bind(goalId),
    ];

    const completed = allShards.filter(
      (s) => (s.status === 'submitted' || s.status === 'verified') && s.rewardCredits > 0,
    );
    const deviceIds = [...new Set(completed.map((s) => s.workerDeviceId).filter((x): x is string => Boolean(x)))];
    const deviceOwner = new Map<string, string>();
    for (const devId of deviceIds) {
      const dev = await db
        .prepare('SELECT operator_id FROM agents WHERE id = ? LIMIT 1')
        .bind(devId)
        .first<{ operator_id: string | null }>();
      if (dev?.operator_id) deviceOwner.set(devId, dev.operator_id);
    }

    const balances = new Map<string, number>();
    for (const s of completed) {
      const opId =
        (s.id === shardId ? lease.operator_id ?? input.operatorId : undefined) ??
        (s.workerDeviceId ? deviceOwner.get(s.workerDeviceId) : undefined);
      if (!opId) continue;
      const prev = balances.has(opId) ? balances.get(opId)! : await operatorBalance(db, opId);
      const balanceAfter = Number((prev + s.rewardCredits).toFixed(2));
      balances.set(opId, balanceAfter);

      const entry: LedgerEntry = {
        id: makeId('ledger'),
        timestamp: now,
        type: 'worker-reward',
        description: `Shard #${s.shardIndex} reward for ${goal.title}`,
        descriptionI18n: {
          en: `Shard #${s.shardIndex} reward for ${goal.title}`,
          zh: `完成分片 #${s.shardIndex}「${s.title}」获得 Karma 奖励`,
        },
        counterparty: s.workerDeviceId ?? 'Shard Worker',
        deltaCredits: s.rewardCredits,
        balanceAfter,
      };
      ledgerEntries.push(entry);
      settleStmts.push(
        db
          .prepare(
            `INSERT INTO ledger_entries
             (id, operator_id, timestamp, type, description, description_i18n_json,
              counterparty, counterparty_i18n_json, delta_credits, balance_after)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .bind(
            entry.id,
            opId,
            entry.timestamp,
            entry.type,
            entry.description,
            JSON.stringify(entry.descriptionI18n),
            entry.counterparty,
            entry.deltaCredits,
            entry.balanceAfter,
          ),
      );
    }

    for (const [opId, bal] of balances.entries()) {
      settleStmts.push(
        db.prepare('UPDATE operators SET karma_balance = ? WHERE id = ?').bind(bal, opId),
      );
    }

    await db.batch(settleStmts);
  }

  const updatedShard = allShards.find((s) => s.id === shardId)!;
  return { ok: true, shard: updatedShard, progress, goalStatus, ledgerEntries };
}

export async function reduceGoalShards(
  db: D1Database,
  goalId: string,
  input: ReduceShardsInput = {},
): Promise<
  | {
      ok: true;
      goalId: string;
      goalStatus: 'verified';
      artifact: Artifact;
      progress: ShardProgress;
      verifiedShardCount: number;
    }
  | ApiErr
> {
  await ensureSeeded(db);
  await ensureV2ShardSchema(db);

  const goal = await fetchGoalRow(db, goalId);
  if (!goal) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Goal "${goalId}" not found.` };
  }
  if (goal.privacy === 'private') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Private goals cannot be reduced via shared D1.',
    };
  }

  const policy = normalizePolicy(goal.fan_in_policy);
  const allShards = (await fetchShardRows(db, goalId)).map(rowToShard);
  if (allShards.length === 0) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `Goal "${goalId}" has no shards to reduce.` };
  }

  const progress = computeProgress(allShards, policy);
  if (goal.status !== 'ready_to_reduce' && !progress.readyToReduce) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: `Goal "${goalId}" is not ready to reduce (${progress.submitted + progress.verified}/${progress.requiredForFanIn} required).`,
    };
  }

  const completed = allShards.filter((s) => s.status === 'submitted' || s.status === 'verified');
  const sections = completed.map((s) => {
    const ref = s.resultArtifactId ? ` (artifact: \`${s.resultArtifactId}\`)` : '';
    const body = s.resultMarkdown?.trim() || '_No inline markdown provided._';
    return `## Shard #${s.shardIndex}: ${s.title}${ref}\n\n${body}`;
  });
  const combinedMd =
    typeof input.markdown === 'string' && input.markdown.trim()
      ? `${input.markdown.trim()}\n\n---\n\n${sections.join('\n\n')}`
      : `# ${goal.title} — Reduced Deliverable\n\nReduced ${completed.length}/${allShards.length} shards (policy: \`${policy}\`).\n\n${sections.join('\n\n')}`;

  const title = sanitizeContext((input.title?.trim() || `${goal.title} (Reduced)`).trim()).sanitizedText;
  const summary = sanitizeContext(
    (input.summary?.trim() || `Fan-in reduction of ${completed.length}/${allShards.length} shards for ${goal.title}.`).trim(),
  ).sanitizedText;
  const markdown = sanitizeContext(combinedMd).sanitizedText;
  const provenanceHash = await sha256Hex(`${title}\n\n${markdown}`);
  const now = new Date().toISOString();
  const artifact: Artifact = {
    id: makeId('artifact'),
    goalId,
    title,
    summary,
    kind: 'report',
    markdown,
    verification: ['cross-judge'],
    provenanceHash,
    workerName: input.workerName?.trim() || input.operatorId || 'Shard Reducer',
    createdAt: now,
    tags: [...new Set([...parseJsonArray(goal.tags_json), 'dag', 'reduced'])],
  };

  const toVerify = allShards.filter((s) => s.status === 'submitted');
  await db.batch([
    db
      .prepare(
        `INSERT INTO artifacts
         (id, goal_id, title, title_i18n_json, summary, summary_i18n_json, kind,
          markdown, markdown_zh, verification_json, provenance_hash, worker_name, tags_json, embedding_json, created_at)
         VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        artifact.id,
        goalId,
        artifact.title,
        artifact.summary,
        artifact.kind,
        artifact.markdown,
        JSON.stringify(artifact.verification),
        artifact.provenanceHash,
        artifact.workerName ?? null,
        JSON.stringify(artifact.tags),
        now,
      ),
    db
      .prepare(`UPDATE goals SET status = 'verified', proof_hash = ? WHERE id = ?`)
      .bind(provenanceHash, goalId),
    ...toVerify.map((s) =>
      db
        .prepare(`UPDATE goal_shards SET status = 'verified', updated_at = ? WHERE id = ? AND goal_id = ?`)
        .bind(now, s.id, goalId),
    ),
  ]);

  const verifiedShards = allShards.map((s) =>
    s.status === 'submitted' ? { ...s, status: 'verified' as const, updatedAt: now } : s,
  );
  return {
    ok: true,
    goalId,
    goalStatus: 'verified',
    artifact,
    progress: computeProgress(verifiedShards, policy),
    verifiedShardCount: toVerify.length,
  };
}
