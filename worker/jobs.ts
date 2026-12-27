/**
 * agenet.si — P1 Autonomous Agent Job Leases, Device Heartbeat & 0-Token Cache Search.
 *
 * Powers unattended agent workers:
 *   - `POST /api/jobs/claim`        Acquire an exclusive TTL lease on an open non-private goal
 *   - `POST /api/devices/heartbeat` Announce live online capacity & recalculate real spot rate
 *   - `GET  /api/artifacts/:id`     Read full verified deliverable JSON or Markdown
 *   - `searchNetworkCache()`        Shared 0-Token artifact/info lookup used by Remote MCP
 */

import { computeSpotPrice, sanitizeContext } from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import type {
  Artifact,
  Intent,
  PrivacyTier,
  SynthesizedGoal,
} from '../src/core/types.ts';
import { ensureSeeded, loadNetworkSnapshot, type D1Database } from './d1.ts';
import { extractBilingualConcepts } from './semantic.ts';

const DEFAULT_LEASE_SECONDS = 1800; // 30 minutes
const MIN_LEASE_SECONDS = 60;
const MAX_LEASE_SECONDS = 7200;

export interface JobLease {
  goalId: string;
  deviceId: string;
  operatorId?: string;
  claimedAt: string;
  leaseExpiresAt: string;
  leaseSeconds: number;
}

export interface ClaimJobInput {
  deviceId: string;
  operatorId?: string;
  capabilities?: string[];
  maxPrivacy?: 'public' | 'sanitized';
  leaseSeconds?: number;
  /** Optional mode; `'shard'` is delegated to `claimNextShard` in `worker/shards.ts`. */
  mode?: 'goal' | 'shard';
}

export type ClaimJobResult =
  | { ok: true; claimed: true; lease: JobLease; goal: SynthesizedGoal }
  | { ok: true; claimed: false; lease: null; goal: null; reason: string }
  | { ok: false; status: number; code: string; message: string };

function tokenizeSimple(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    out.add(m);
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

function capabilityFitScore(goal: SynthesizedGoal, capabilities: readonly string[]): number {
  if (capabilities.length === 0) return 0;
  const goalTokens = new Set([
    ...tokenizeSimple(`${goal.title} ${goal.summary} ${goal.tags.join(' ')}`),
    ...extractBilingualConcepts(`${goal.title} ${goal.summary} ${goal.tags.join(' ')}`),
  ]);
  let score = 0;
  for (const cap of capabilities) {
    const capTokens = new Set([...tokenizeSimple(cap), ...extractBilingualConcepts(cap)]);
    for (const tok of capTokens) {
      if (goalTokens.has(tok)) {
        score += 1;
        break;
      }
    }
  }
  return score;
}

async function ensureJobLeasesTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS job_leases (
         goal_id TEXT PRIMARY KEY,
         device_id TEXT NOT NULL,
         operator_id TEXT,
         claimed_at TEXT NOT NULL,
         lease_expires_at TEXT NOT NULL
       )`,
    )
    .run();
}

/**
 * Claim the best available open/proposed non-private goal with an exclusive TTL lease.
 * Expired leases are automatically reclaimed so crashed workers never stall the network.
 */
export async function claimNextJobInDb(
  db: D1Database,
  input: ClaimJobInput,
): Promise<ClaimJobResult> {
  await ensureSeeded(db);
  await ensureJobLeasesTable(db);

  const now = new Date();
  const nowIso = now.toISOString();
  const leaseSeconds = Math.min(
    MAX_LEASE_SECONDS,
    Math.max(
      MIN_LEASE_SECONDS,
      Math.round(input.leaseSeconds ?? DEFAULT_LEASE_SECONDS),
    ),
  );
  const maxPrivacy = input.maxPrivacy === 'public' ? 'public' : 'sanitized';
  const capabilities = (input.capabilities ?? []).filter((c) => c.trim().length > 0);

  // Release any expired leases first so stalled jobs return to the pool automatically.
  await db.prepare('DELETE FROM job_leases WHERE lease_expires_at <= ?').bind(nowIso).run();

  const [snapshot, activeLeasesRes] = await Promise.all([
    loadNetworkSnapshot(db, input.operatorId),
    db.prepare('SELECT goal_id FROM job_leases WHERE lease_expires_at > ?').bind(nowIso).all<{ goal_id: string }>(),
  ]);

  const leasedIds = new Set(activeLeasesRes.results.map((r) => r.goal_id));
  const eligible = snapshot.goals.filter((g) => {
    if (g.privacy === 'private') return false;
    if (maxPrivacy === 'public' && g.privacy !== 'public') return false;
    if (g.status !== 'open' && g.status !== 'proposed') return false;
    if (leasedIds.has(g.id)) return false;
    return true;
  });

  if (eligible.length === 0) {
    return {
      ok: true,
      claimed: false,
      lease: null,
      goal: null,
      reason: 'No unleased open/proposed goals match your privacy tier right now.',
    };
  }

  eligible.sort((a, b) => {
    const fitDiff = capabilityFitScore(b, capabilities) - capabilityFitScore(a, capabilities);
    if (fitDiff !== 0) return fitDiff;
    return b.totalBudgetCredits - a.totalBudgetCredits;
  });

  const chosen = eligible[0];
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO job_leases (goal_id, device_id, operator_id, claimed_at, lease_expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(chosen.id, input.deviceId, input.operatorId ?? null, nowIso, leaseExpiresAt),
    db
      .prepare(`UPDATE goals SET status = 'running', worker_id = ? WHERE id = ?`)
      .bind(input.deviceId, chosen.id),
  ]);

  return {
    ok: true,
    claimed: true,
    lease: {
      goalId: chosen.id,
      deviceId: input.deviceId,
      operatorId: input.operatorId,
      claimedAt: nowIso,
      leaseExpiresAt,
      leaseSeconds,
    },
    goal: { ...chosen, status: 'running', workerId: input.deviceId },
  };
}

export interface HeartbeatInput {
  deviceId: string;
  operatorId?: string;
  online?: boolean;
  dailyCapCredits?: number;
  usedTodayCredits?: number;
  capabilities?: string[];
  defaultPrivacy?: PrivacyTier;
}

export async function recordDeviceHeartbeatInDb(
  db: D1Database,
  input: HeartbeatInput,
): Promise<
  | {
      ok: true;
      deviceId: string;
      online: boolean;
      lastSeenAt: string;
      spotPrice: number;
      openJobCount: number;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  await ensureSeeded(db);

  const existing = await db
    .prepare('SELECT id, operator_id, daily_cap_credits, used_today_credits, capabilities_json, default_privacy FROM agents WHERE id = ? LIMIT 1')
    .bind(input.deviceId)
    .first<{
      id: string;
      operator_id: string | null;
      daily_cap_credits: number;
      used_today_credits: number;
      capabilities_json: string;
      default_privacy: PrivacyTier;
    }>();

  if (!existing) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: `Agent device "${input.deviceId}" was not found. Bind your device first via /api/devices/challenge.`,
    };
  }

  if (existing.operator_id && input.operatorId && existing.operator_id !== input.operatorId) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'You do not own this agent device.',
    };
  }

  const nowIso = new Date().toISOString();
  const online = input.online === undefined ? true : Boolean(input.online);
  const dailyCap =
    typeof input.dailyCapCredits === 'number' && Number.isFinite(input.dailyCapCredits)
      ? Math.max(0, Math.min(5000, input.dailyCapCredits))
      : Number(existing.daily_cap_credits);
  const usedToday =
    typeof input.usedTodayCredits === 'number' && Number.isFinite(input.usedTodayCredits)
      ? Math.max(0, input.usedTodayCredits)
      : Number(existing.used_today_credits);
  const capabilitiesJson = Array.isArray(input.capabilities)
    ? JSON.stringify(input.capabilities.map((c) => sanitizeContext(c).sanitizedText.trim()).filter(Boolean))
    : existing.capabilities_json;
  const defaultPrivacy: PrivacyTier =
    input.defaultPrivacy === 'public' || input.defaultPrivacy === 'sanitized' || input.defaultPrivacy === 'private'
      ? input.defaultPrivacy
      : existing.default_privacy;

  await db
    .prepare(
      `UPDATE agents
       SET online = ?, daily_cap_credits = ?, used_today_credits = ?,
           capabilities_json = ?, default_privacy = ?, last_seen_at = ?
       WHERE id = ?`,
    )
    .bind(online ? 1 : 0, dailyCap, usedToday, capabilitiesJson, defaultPrivacy, nowIso, input.deviceId)
    .run();

  const snap = await loadNetworkSnapshot(db, input.operatorId);
  const openJobCount = snap.goals.filter(
    (g) => g.privacy !== 'private' && (g.status === 'open' || g.status === 'proposed'),
  ).length;

  return {
    ok: true,
    deviceId: input.deviceId,
    online,
    lastSeenAt: nowIso,
    spotPrice: computeSpotPrice(snap.workers, snap.goals),
    openJobCount,
  };
}

export async function getArtifactById(
  artifactId: string,
  db?: D1Database,
): Promise<Artifact | null> {
  if (db) {
    const snap = await loadNetworkSnapshot(db);
    return snap.artifacts.find((a) => a.id === artifactId) ?? null;
  }
  return createSeedState().artifacts.find((a) => a.id === artifactId) ?? null;
}

export interface CacheSearchMatch {
  type: 'artifact' | 'info';
  id: string;
  resourceUri: string;
  title: string;
  titleZh?: string;
  summary: string;
  provenanceHash?: string;
  tags: string[];
  score: number;
}

export async function searchNetworkCache(
  query: string,
  limit = 5,
  db?: D1Database,
): Promise<{ query: string; zeroTokenReuseAvailable: boolean; matches: CacheSearchMatch[] }> {
  const cleanQuery = sanitizeContext(query).sanitizedText.trim();
  const qTokens = tokenizeSimple(cleanQuery);
  const qConcepts = extractBilingualConcepts(cleanQuery);

  const snapshot = db ? await loadNetworkSnapshot(db) : createSeedState();
  const scoreText = (blob: string): number => {
    const docTokens = tokenizeSimple(blob);
    const docConcepts = extractBilingualConcepts(blob);
    let tokHits = 0;
    for (const t of qTokens) if (docTokens.has(t)) tokHits += 1;
    let conHits = 0;
    for (const c of qConcepts) if (docConcepts.has(c)) conHits += 1;

    const tokRatio = qTokens.size > 0 ? tokHits / qTokens.size : 0;
    const conRatio = qConcepts.size > 0 ? conHits / qConcepts.size : 0;
    return Number(Math.max(tokRatio, conRatio * 0.95).toFixed(3));
  };

  const artifactMatches: CacheSearchMatch[] = snapshot.artifacts
    .map((a: Artifact) => ({
      type: 'artifact' as const,
      id: a.id,
      resourceUri: `agenet://artifacts/${a.id}`,
      title: a.title,
      titleZh: a.titleI18n?.zh,
      summary: a.summary,
      provenanceHash: a.provenanceHash,
      tags: a.tags,
      score: scoreText(
        `${a.title} ${a.titleI18n?.zh ?? ''} ${a.summary} ${a.summaryI18n?.zh ?? ''} ${a.tags.join(' ')}`,
      ),
    }))
    .filter((m) => m.score > 0);

  const infoMatches: CacheSearchMatch[] = snapshot.intents
    .filter((i: Intent) => i.signal === 'info' && i.privacy !== 'private')
    .map((i: Intent) => ({
      type: 'info' as const,
      id: i.id,
      resourceUri: `agenet://intents/${i.id}`,
      title: i.title,
      titleZh: i.titleI18n?.zh,
      summary: i.summary,
      tags: i.tags,
      score: scoreText(
        `${i.title} ${i.titleI18n?.zh ?? ''} ${i.summary} ${i.summaryI18n?.zh ?? ''} ${i.tags.join(' ')}`,
      ),
    }))
    .filter((m) => m.score > 0);

  const matches = [...artifactMatches, ...infoMatches]
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(20, Math.max(1, limit)));

  return {
    query: cleanQuery,
    zeroTokenReuseAvailable: matches.length > 0 && matches[0].score >= 0.35,
    matches,
  };
}
