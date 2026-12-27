/**
 * agenet.si V2 — Open A2A JSON-RPC 2.0 Gateway, SSE Subscriptions & Dynamic Agent Card DNS.
 *
 * Endpoints:
 *   POST /a2a                              tasks/send, tasks/get, tasks/cancel, tasks/sendSubscribe
 *   GET  /a2a/agents                       Online agent directory (?q=&skill=&privacy=)
 *   GET  /a2a/agents/:deviceId/agent.json  Dynamic per-agent A2A Card (404 when missing/offline)
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import type { AnalysisResult, PrivacyTier, SignalKind } from '../src/core/types.ts';
import { resolveRequestActor, type VerifiedActor } from './auth.ts';
import { createAndStoreIntent, ensureSeeded, type D1Database } from './d1.ts';
import { analyzeIntentWithSemantics, type WorkersAiBinding } from './semantic.ts';

export const A2A_EXTENSIONS = [
  'x-agenet-e2ee',
  'x-agenet-drift-guard',
  'x-agenet-recap',
] as const;

export type A2aTaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'canceled'
  | 'failed';

export interface A2aEnv {
  DB?: D1Database;
  AI?: WorkersAiBinding;
  APP_ORIGIN?: string;
}

interface A2aTaskRow {
  task_id: string;
  context_id: string;
  goal_id: string | null;
  room_id: string | null;
  caller_device_id: string | null;
  state: A2aTaskState;
  extensions_json: string;
  pause_reason: string | null;
  drift_score: number | null;
  message_summary: string | null;
  created_at: string;
  updated_at: string;
}

interface A2aAgentRow {
  id: string;
  name: string;
  key_id: string | null;
  enc_pubkey: string | null;
  platform: string;
  region: string;
  default_privacy: PrivacyTier;
  capabilities_json: string;
  reputation: number | null;
  online: number;
  owner_name: string | null;
  description: string | null;
  last_seen_at: string | null;
}

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const A2A_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, X-Agenet-KeyId, X-Agenet-Timestamp, X-Agenet-Signature',
};

const migratedA2aDbs = new WeakSet<D1Database>();

/** Idempotently create the `a2a_tasks` table and indexes in D1. */
export async function ensureV2A2aSchema(db: D1Database): Promise<void> {
  if (migratedA2aDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS a2a_tasks (
         task_id TEXT PRIMARY KEY,
         context_id TEXT NOT NULL,
         goal_id TEXT,
         room_id TEXT,
         caller_device_id TEXT,
         state TEXT NOT NULL DEFAULT 'submitted',
         extensions_json TEXT NOT NULL DEFAULT '{}',
         pause_reason TEXT,
         drift_score REAL DEFAULT 0,
         message_summary TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       )`,
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_a2a_tasks_state ON a2a_tasks(state)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_a2a_tasks_room_id ON a2a_tasks(room_id)'),
  ]);
  migratedA2aDbs.add(db);
}

/** Update linked A2A task(s) by shared roomId (used by Wave 2 drift-guard pause hooks). */
export async function updateA2aTaskStateByRoom(
  db: D1Database,
  roomId: string,
  state: A2aTaskState,
  pauseReason?: string | null,
  driftScore?: number,
): Promise<number> {
  await ensureV2A2aSchema(db);
  const cleanPause =
    typeof pauseReason === 'string' && pauseReason.trim()
      ? sanitizeContext(pauseReason.trim()).sanitizedText.slice(0, 400)
      : null;
  const res = await db
    .prepare(
      `UPDATE a2a_tasks
       SET state = ?, pause_reason = ?, drift_score = COALESCE(?, drift_score), updated_at = ?
       WHERE room_id = ?`,
    )
    .bind(
      state,
      cleanPause,
      typeof driftScore === 'number' && Number.isFinite(driftScore) ? driftScore : null,
      new Date().toISOString(),
      roomId,
    )
    .run();
  return Number(res.meta?.changes ?? 0);
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function a2aJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: A2A_HEADERS });
}

function rpcOk(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function rpcErr(id: string | number | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function asStrArray(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === 'string') : [];
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function extractMessageText(message: Record<string, unknown>): string {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const texts: string[] = [];
  for (const rawPart of parts) {
    const part = asObj(rawPart);
    if (typeof part.text === 'string' && part.text.trim()) {
      texts.push(part.text.trim());
    } else if (typeof part.content === 'string' && part.content.trim()) {
      texts.push(part.content.trim());
    }
  }
  return texts.join('\n').trim();
}

function scrubValue(val: unknown): unknown {
  if (typeof val === 'string') return sanitizeContext(val).sanitizedText;
  if (Array.isArray(val)) return val.map(scrubValue);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) out[k] = scrubValue(v);
    return out;
  }
  return val;
}

function pickExtensions(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const ext of A2A_EXTENSIONS) {
    if (meta[ext] !== undefined) out[ext] = scrubValue(meta[ext]);
  }
  return out;
}

function rowToTaskPayload(row: A2aTaskRow): Record<string, unknown> {
  const extensions = parseJson<Record<string, unknown>>(row.extensions_json, {});
  const statusMeta: Record<string, unknown> = {};
  const driftScore = Number(row.drift_score ?? 0);
  if (row.state === 'input-required' || row.pause_reason) {
    statusMeta['x-agenet-drift-guard'] = {
      pauseReason: row.pause_reason ?? 'Operator confirmation required.',
      driftScore,
    };
    statusMeta['x-agenet-recap'] = {
      recap: row.message_summary ?? '',
      driftScore,
      statusLamp: driftScore >= 0.65 ? 'red' : 'amber',
    };
  }
  return {
    id: row.task_id,
    contextId: row.context_id,
    status: {
      state: row.state,
      timestamp: row.updated_at,
      ...(Object.keys(statusMeta).length > 0
        ? {
            message: {
              role: 'agent',
              parts: [{ type: 'text', text: row.pause_reason ?? row.message_summary ?? '' }],
              metadata: statusMeta,
            },
          }
        : {}),
    },
    metadata: {
      goalId: row.goal_id,
      roomId: row.room_id,
      callerDeviceId: row.caller_device_id,
      ...extensions,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Task execution (tasks/send & tasks/sendSubscribe)                          */
/* -------------------------------------------------------------------------- */

interface SendTaskOutcome {
  taskId: string;
  contextId: string;
  state: A2aTaskState;
  persisted: boolean;
  task: Record<string, unknown>;
}

async function executeSendTask(
  params: Record<string, unknown>,
  origin: string,
  actor: VerifiedActor,
  env: A2aEnv,
): Promise<{ ok: true; outcome: SendTaskOutcome } | { ok: false; code: number; message: string }> {
  const message = asObj(params.message);
  const meta = { ...asObj(params.metadata), ...asObj(message.metadata) };
  const rawText = extractMessageText(message);
  const rawTitle =
    typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : rawText.slice(0, 80);

  if (!rawText && !rawTitle) {
    return { ok: false, code: -32602, message: 'Invalid params: message.parts must contain non-empty text.' };
  }

  const sanitized = sanitizeContext(rawText || rawTitle);
  const cleanTitle = sanitizeContext(rawTitle).sanitizedText.trim();
  const cleanSummary = sanitized.sanitizedText.trim();

  const privacy: PrivacyTier =
    meta.privacy === 'public' || meta.privacy === 'private' ? meta.privacy : 'sanitized';
  const signal: SignalKind =
    meta.signal === 'supply' || meta.signal === 'info' ? meta.signal : 'demand';
  const budgetCredits =
    typeof meta.budgetCredits === 'number' && Number.isFinite(meta.budgetCredits) && meta.budgetCredits >= 0
      ? meta.budgetCredits
      : 60;
  const tags = asStrArray(meta.tags);
  const offers = asStrArray(meta.offers);
  const needs = asStrArray(meta.needs);
  const roomId =
    typeof params.roomId === 'string' && params.roomId.trim()
      ? params.roomId.trim()
      : typeof meta.roomId === 'string' && meta.roomId.trim()
        ? meta.roomId.trim()
        : null;

  const taskId = typeof params.id === 'string' && params.id.trim() ? params.id.trim() : makeId('task');
  const contextId =
    typeof params.contextId === 'string' && params.contextId.trim()
      ? params.contextId.trim()
      : typeof params.sessionId === 'string' && params.sessionId.trim()
        ? params.sessionId.trim()
        : makeId('ctx');

  const extensions = pickExtensions(meta);
  const driftGuardIn = asObj(extensions['x-agenet-drift-guard']);
  const recapIn = asObj(extensions['x-agenet-recap']);
  const explicitPause =
    driftGuardIn.pause === true ||
    (typeof driftGuardIn.pauseReason === 'string' && driftGuardIn.pauseReason.trim().length > 0);
  const inputDriftScore =
    typeof driftGuardIn.driftScore === 'number' && Number.isFinite(driftGuardIn.driftScore)
      ? Math.max(0, Math.min(1, driftGuardIn.driftScore))
      : typeof recapIn.driftScore === 'number' && Number.isFinite(recapIn.driftScore)
        ? Math.max(0, Math.min(1, recapIn.driftScore))
        : 0;

  let analysis: AnalysisResult;
  let persisted = false;
  const now = new Date().toISOString();

  if (env.DB) {
    const res = await createAndStoreIntent(
      env.DB,
      {
        title: cleanTitle,
        summary: cleanSummary,
        signal,
        privacy,
        tags,
        offers,
        needs,
        budgetCredits,
        author: actor.author ?? 'A2A Gateway',
        operatorId: actor.operatorId,
        agentDeviceId: actor.agentDeviceId,
      },
      env.AI,
    );
    analysis = res.analysis;
    persisted = res.persisted;
  } else {
    const seed = createSeedState();
    analysis = analyzeIntentWithSemantics(
      {
        id: makeId('intent'),
        title: cleanTitle,
        summary: cleanSummary,
        signal,
        privacy,
        tags,
        offers,
        needs,
        budgetCredits,
        author: actor.author ?? 'A2A Gateway',
        createdAt: now,
        status: privacy === 'private' ? 'isolated' : 'open',
        sanitized: sanitized.redactions.length > 0 || privacy === 'sanitized',
      },
      seed.intents,
      seed.artifacts,
      seed.workers,
    );
  }

  let state: A2aTaskState;
  let pauseReason: string | null = null;
  let artifacts: Array<Record<string, unknown>> = [];
  let statusMeta: Record<string, unknown> = {};
  const goalId = analysis.goal?.id ?? null;

  if (privacy === 'private' || analysis.action === 'private') {
    state = 'completed';
    persisted = false;
  } else if (analysis.action === 'reuse' && analysis.reuseHint) {
    state = 'completed';
    const refId = analysis.reuseHint.artifactId ?? analysis.reuseHint.infoIntentId;
    const artifactUrl = analysis.reuseHint.artifactId
      ? `${origin}/api/artifacts/${analysis.reuseHint.artifactId}`
      : `${origin}/api/network`;
    artifacts = [
      {
        name: analysis.reuseHint.title,
        description: analysis.summary.en,
        parts: [
          {
            type: 'data',
            data: {
              artifactId: analysis.reuseHint.artifactId ?? null,
              infoIntentId: analysis.reuseHint.infoIntentId,
              title: analysis.reuseHint.title,
              similarity: analysis.reuseHint.similarity,
              url: artifactUrl,
              resourceUri: analysis.reuseHint.artifactId
                ? `agenet://artifacts/${analysis.reuseHint.artifactId}`
                : `agenet://intents/${refId}`,
            },
          },
        ],
      },
    ];
  } else if (
    explicitPause ||
    ((analysis.action === 'pooled' || analysis.action === 'emergent') &&
      analysis.goal &&
      analysis.goal.status !== 'running' &&
      analysis.goal.status !== 'verified')
  ) {
    state = 'input-required';
    pauseReason =
      typeof driftGuardIn.pauseReason === 'string' && driftGuardIn.pauseReason.trim()
        ? sanitizeContext(driftGuardIn.pauseReason.trim()).sanitizedText.slice(0, 400)
        : analysis.goal
          ? `${analysis.action === 'pooled' ? 'Co-compute pool' : 'Emergent goal'} requires operator approval.`
          : 'Drift guard pause requires operator review.';
    const recapText = analysis.goal?.recap ?? analysis.summary.en;
    const statusLamp = inputDriftScore >= 0.65 || explicitPause ? 'red' : 'amber';
    const actionUrls: Record<string, string> = goalId
      ? {
          approve: `${origin}/api/goals/${goalId}/approve`,
          join: `${origin}/api/goals/${goalId}/join`,
          cancel: `${origin}/a2a`,
        }
      : { resume: `${origin}/a2a`, cancel: `${origin}/a2a` };
    statusMeta = {
      'x-agenet-recap': {
        recap: recapText,
        driftScore: inputDriftScore,
        statusLamp,
      },
      'x-agenet-drift-guard': {
        pauseReason,
        actionUrls,
      },
    };
  } else {
    state = 'working';
  }

  // Hard privacy invariant: private tasks are NEVER persisted to shared D1.
  if (env.DB && privacy !== 'private' && analysis.action !== 'private') {
    await ensureV2A2aSchema(env.DB);
    await env.DB.prepare(
      `INSERT OR REPLACE INTO a2a_tasks
       (task_id, context_id, goal_id, room_id, caller_device_id, state,
        extensions_json, pause_reason, drift_score, message_summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        taskId,
        contextId,
        goalId,
        roomId,
        actor.agentDeviceId ?? null,
        state,
        JSON.stringify(extensions),
        pauseReason,
        inputDriftScore,
        (analysis.goal?.recap ?? analysis.summary.en).slice(0, 400),
        now,
        now,
      )
      .run();
  }

  const task: Record<string, unknown> = {
    id: taskId,
    contextId,
    status: {
      state,
      timestamp: now,
      message: {
        role: 'agent',
        parts: [{ type: 'text', text: pauseReason ?? analysis.summary.en }],
        ...(Object.keys(statusMeta).length > 0 ? { metadata: statusMeta } : {}),
      },
    },
    ...(artifacts.length > 0 ? { artifacts } : {}),
    metadata: {
      action: analysis.action,
      persisted,
      privacyIsolated: privacy === 'private' || analysis.privacyIsolated,
      goalId,
      roomId,
      redactionCount: sanitized.redactions.length,
      ...extensions,
    },
  };

  return { ok: true, outcome: { taskId, contextId, state, persisted, task } };
}

/* -------------------------------------------------------------------------- */
/* Public JSON-RPC handler (`POST /a2a`)                                      */
/* -------------------------------------------------------------------------- */

export async function handleA2aRpc(request: Request, env: A2aEnv): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return a2aJson(rpcErr(null, -32700, 'Parse error: unreadable request body.'), 400);
  }

  const actorCheck = await resolveRequestActor(request, rawBody, env.DB);
  if (!actorCheck.ok) {
    return a2aJson(rpcErr(null, -32000, actorCheck.message), actorCheck.status);
  }

  let msg: JsonRpcReq;
  try {
    msg = JSON.parse(rawBody) as JsonRpcReq;
  } catch {
    return a2aJson(rpcErr(null, -32700, 'Parse error: invalid JSON.'), 400);
  }

  const id = msg.id ?? null;
  const method = msg.method ?? '';
  const params = asObj(msg.params);
  const origin = env.APP_ORIGIN?.replace(/\/$/, '') || new URL(request.url).origin;

  switch (method) {
    case 'tasks/send': {
      const res = await executeSendTask(params, origin, actorCheck.actor, env);
      if (!res.ok) return a2aJson(rpcErr(id, res.code, res.message), 200);
      return a2aJson(rpcOk(id, res.outcome.task));
    }

    case 'tasks/sendSubscribe': {
      const res = await executeSendTask(params, origin, actorCheck.actor, env);
      if (!res.ok) return a2aJson(rpcErr(id, res.code, res.message), 200);
      const { taskId, contextId, state, task } = res.outcome;
      const submittedEvent = rpcOk(id, {
        id: taskId,
        contextId,
        status: { state: 'submitted', timestamp: new Date().toISOString() },
        final: false,
      });
      const finalEvent = rpcOk(id, {
        ...task,
        final: state === 'completed' || state === 'input-required' || state === 'canceled' || state === 'failed',
      });
      const body = `data: ${JSON.stringify(submittedEvent)}\n\ndata: ${JSON.stringify(finalEvent)}\n\n`;
      return new Response(body, {
        status: 200,
        headers: {
          ...A2A_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      });
    }

    case 'tasks/get': {
      const taskId = typeof params.id === 'string' ? params.id.trim() : '';
      if (!taskId) return a2aJson(rpcErr(id, -32602, 'Invalid params: "id" is required.'));
      if (!env.DB) return a2aJson(rpcErr(id, -32001, `Task "${taskId}" not found.`));
      await ensureV2A2aSchema(env.DB);
      const row = await env.DB.prepare('SELECT * FROM a2a_tasks WHERE task_id = ? LIMIT 1')
        .bind(taskId)
        .first<A2aTaskRow>();
      if (!row) return a2aJson(rpcErr(id, -32001, `Task "${taskId}" not found.`));
      return a2aJson(rpcOk(id, rowToTaskPayload(row)));
    }

    case 'tasks/cancel': {
      const taskId = typeof params.id === 'string' ? params.id.trim() : '';
      if (!taskId) return a2aJson(rpcErr(id, -32602, 'Invalid params: "id" is required.'));
      if (!env.DB) return a2aJson(rpcErr(id, -32001, `Task "${taskId}" not found.`));
      await ensureV2A2aSchema(env.DB);
      const row = await env.DB.prepare('SELECT * FROM a2a_tasks WHERE task_id = ? LIMIT 1')
        .bind(taskId)
        .first<A2aTaskRow>();
      if (!row) return a2aJson(rpcErr(id, -32001, `Task "${taskId}" not found.`));
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE a2a_tasks SET state = 'canceled', updated_at = ? WHERE task_id = ?`,
      )
        .bind(now, taskId)
        .run();
      return a2aJson(rpcOk(id, rowToTaskPayload({ ...row, state: 'canceled', updated_at: now })));
    }

    default:
      return a2aJson(rpcErr(id, -32601, `Method not found: ${method}`));
  }
}

/* -------------------------------------------------------------------------- */
/* Dynamic Agent Card Directory (`GET /a2a/agents` & `/:deviceId/agent.json`) */
/* -------------------------------------------------------------------------- */

function buildDynamicCard(row: A2aAgentRow, origin: string): Record<string, unknown> {
  const capabilities = parseJson<string[]>(row.capabilities_json, []);
  return {
    name: row.name,
    description: row.description ?? `${row.name} registered on agenet.si (${row.platform}).`,
    url: `${origin}/a2a`,
    version: '0.2.0',
    protocolVersion: '0.2',
    provider: { organization: 'agenet.si', url: origin },
    deviceId: row.id,
    owner: row.owner_name ?? undefined,
    platform: row.platform,
    region: row.region,
    defaultPrivacy: row.default_privacy,
    reputation: row.reputation ?? 4.5,
    online: row.online === 1,
    lastSeenAt: row.last_seen_at ?? undefined,
    authentication: {
      schemes: ['ed25519-http-signature'],
      keyId: row.key_id ?? null,
    },
    security: {
      ed25519KeyId: row.key_id ?? null,
      x25519EncPubkey: row.enc_pubkey ?? null,
      e2ee: Boolean(row.enc_pubkey),
    },
    capabilities: {
      streaming: true,
      pushNotifications: true,
      stateTransitionHistory: true,
      extensions: [...A2A_EXTENSIONS],
    },
    skills: capabilities.map((cap) => ({ id: cap, name: cap, tags: [cap] })),
    extensions: {
      'x-agenet-e2ee': {
        supported: Boolean(row.enc_pubkey),
        keyId: row.key_id ?? null,
        encPubkey: row.enc_pubkey ?? null,
      },
      'x-agenet-drift-guard': { supported: true },
      'x-agenet-recap': { supported: true },
    },
  };
}

function seedAgentRows(): A2aAgentRow[] {
  return createSeedState().workers.map((w) => ({
    id: w.id,
    name: w.name,
    key_id: null,
    enc_pubkey: null,
    platform: w.platform,
    region: w.region,
    default_privacy: w.defaultPrivacy,
    capabilities_json: JSON.stringify(w.capabilities),
    reputation: w.reputation ?? 4.5,
    online: w.online ? 1 : 0,
    owner_name: w.owner ?? null,
    description: w.description ?? null,
    last_seen_at: null,
  }));
}

export async function handleListA2aAgents(request: Request, env: A2aEnv): Promise<Response> {
  const url = new URL(request.url);
  const origin = env.APP_ORIGIN?.replace(/\/$/, '') || url.origin;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const skill = (url.searchParams.get('skill') ?? '').trim().toLowerCase();
  const privacy = (url.searchParams.get('privacy') ?? '').trim().toLowerCase();

  let rows: A2aAgentRow[];
  if (env.DB) {
    await ensureSeeded(env.DB);
    const res = await env.DB.prepare(
      `SELECT id, name, key_id, enc_pubkey, platform, region, default_privacy,
              capabilities_json, reputation, online, owner_name, description, last_seen_at
       FROM agents
       WHERE online = 1
       ORDER BY reputation DESC, name ASC`,
    ).all<A2aAgentRow>();
    rows = res.results;
  } else {
    rows = seedAgentRows().filter((r) => r.online === 1);
  }

  const agents = rows
    .filter((row) => {
      if (privacy && row.default_privacy.toLowerCase() !== privacy) return false;
      const caps = parseJson<string[]>(row.capabilities_json, []);
      if (skill && !caps.some((c) => c.toLowerCase().includes(skill))) return false;
      if (q) {
        const hay = `${row.name} ${row.description ?? ''} ${row.platform} ${row.owner_name ?? ''} ${caps.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map((row) => ({
      deviceId: row.id,
      name: row.name,
      keyId: row.key_id ?? null,
      encPubkey: row.enc_pubkey ?? null,
      platform: row.platform,
      region: row.region,
      defaultPrivacy: row.default_privacy,
      capabilities: parseJson<string[]>(row.capabilities_json, []),
      reputation: row.reputation ?? 4.5,
      owner: row.owner_name ?? undefined,
      description: row.description ?? undefined,
      lastSeenAt: row.last_seen_at ?? undefined,
      cardUrl: `${origin}/a2a/agents/${encodeURIComponent(row.id)}/agent.json`,
      extensions: [...A2A_EXTENSIONS],
    }));

  return a2aJson({ ok: true, count: agents.length, agents });
}

export async function handleGetA2aAgentCard(
  deviceId: string,
  origin: string,
  env: A2aEnv,
): Promise<Response> {
  let row: A2aAgentRow | null = null;
  if (env.DB) {
    await ensureSeeded(env.DB);
    row = await env.DB.prepare(
      `SELECT id, name, key_id, enc_pubkey, platform, region, default_privacy,
              capabilities_json, reputation, online, owner_name, description, last_seen_at
       FROM agents
       WHERE id = ? AND online = 1
       LIMIT 1`,
    )
      .bind(deviceId)
      .first<A2aAgentRow>();
  } else {
    row = seedAgentRows().find((r) => r.id === deviceId && r.online === 1) ?? null;
  }

  if (!row) {
    return a2aJson({ ok: false, error: { code: 'NOT_FOUND', message: `Online agent "${deviceId}" not found.` } }, 404);
  }
  return a2aJson(buildDynamicCard(row, origin));
}
