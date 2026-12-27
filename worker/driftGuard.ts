/**
 * agenet.si V2 — Edge integration for @agenet/drift-guard.
 * Persists drift assessments, injects AMBER anchor reminders, and auto-pauses
 * rooms + linked A2A tasks on RED circuit-breaker trips.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import {
  evaluateDrift,
  type DriftAssessment,
  type DriftLevel,
  type DriftTelemetryHeader,
  type DriftTurn,
} from '../packages/drift-guard/src/index.ts';
import { updateA2aTaskStateByRoom } from './a2a.ts';
import type { D1Database } from './d1.ts';
import { updateRoomStatusInDb, type RoomMessage } from './roomDo.ts';

export const DRIFT_GUARD_SENDER = 'system:drift-guard';

export interface DriftEventRecord {
  id: string;
  roomId: string | null;
  taskId: string | null;
  turn: number;
  driftScore: number;
  alignmentScore: number;
  level: DriftLevel;
  reasons: string[];
  recap: string;
  createdAt: string;
}

interface DriftEventRow {
  id: string;
  room_id: string | null;
  task_id: string | null;
  turn: number;
  drift_score: number;
  alignment_score: number;
  level: string;
  reasons_json: string;
  recap: string;
  created_at: string;
}

const migratedDriftDbs = new WeakSet<D1Database>();

/** Idempotently create `drift_events` and its index in D1. */
export async function ensureV2DriftSchema(db: D1Database): Promise<void> {
  if (migratedDriftDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS drift_events (
         id TEXT PRIMARY KEY,
         room_id TEXT,
         task_id TEXT,
         turn INTEGER NOT NULL,
         drift_score REAL NOT NULL,
         alignment_score REAL NOT NULL,
         level TEXT NOT NULL,
         reasons_json TEXT NOT NULL DEFAULT '[]',
         recap TEXT NOT NULL,
         created_at TEXT NOT NULL
       )`,
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_drift_events_room_turn ON drift_events(room_id, turn)'),
  ]);
  migratedDriftDbs.add(db);
}

/** Validate an optional zero-plaintext E2EE telemetry header from a request body. */
export function parseDriftTelemetryHeader(raw: unknown, fallbackTurn: number, fallbackMsgType: string): DriftTelemetryHeader | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.anchorSimBucket !== 'number' || !Number.isFinite(o.anchorSimBucket)) return undefined;
  return {
    turn: typeof o.turn === 'number' && Number.isFinite(o.turn) ? o.turn : fallbackTurn,
    msgType: typeof o.msgType === 'string' && o.msgType.trim() ? o.msgType.trim() : fallbackMsgType,
    anchorSimBucket: o.anchorSimBucket,
    scopeFlags: Array.isArray(o.scopeFlags) ? o.scopeFlags.filter((s): s is string => typeof s === 'string') : undefined,
    tokenBurnDelta: typeof o.tokenBurnDelta === 'number' && Number.isFinite(o.tokenBurnDelta) ? o.tokenBurnDelta : undefined,
    selfSimBucket: typeof o.selfSimBucket === 'number' && Number.isFinite(o.selfSimBucket) ? o.selfSimBucket : undefined,
    roleplayFlag: typeof o.roleplayFlag === 'boolean' ? o.roleplayFlag : undefined,
  };
}

/**
 * Evaluate room drift over recent messages (or E2EE telemetry with zero plaintext egress),
 * record to `drift_events`, remind on AMBER, and auto-pause room + A2A task on RED.
 */
export async function evaluateAndRecordRoomDrift(
  db: D1Database,
  roomId: string,
  goalTitle: string,
  recentMessages: readonly RoomMessage[],
  telemetry?: DriftTelemetryHeader | readonly DriftTelemetryHeader[],
): Promise<DriftAssessment> {
  await ensureV2DriftSchema(db);

  const nonSystem = recentMessages.filter((m) => m.senderDeviceId !== DRIFT_GUARD_SENDER);
  const turns: DriftTurn[] = nonSystem.map((m) => ({
    turn: m.seq,
    msgType: m.msgType,
    text: telemetry ? undefined : m.bodyPlaintext,
    hasArtifact: m.msgType === 'ARTIFACT_REF',
    sender: m.senderDeviceId,
  }));

  const assessment = evaluateDrift(goalTitle, turns, telemetry ? { telemetry } : undefined);
  const now = new Date().toISOString();
  const cleanRecap = sanitizeContext(assessment.recap).sanitizedText;
  const cleanReasons = assessment.reasons.map((r) => sanitizeContext(r).sanitizedText);

  let taskId: string | null = null;
  try {
    const taskRow = await db
      .prepare('SELECT task_id FROM a2a_tasks WHERE room_id = ? LIMIT 1')
      .bind(roomId)
      .first<{ task_id: string }>();
    taskId = taskRow?.task_id ?? null;
  } catch {
    taskId = null;
  }

  await db
    .prepare(
      `INSERT INTO drift_events
       (id, room_id, task_id, turn, drift_score, alignment_score, level, reasons_json, recap, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      makeId('drift'),
      roomId,
      taskId,
      assessment.turn,
      assessment.driftScore,
      assessment.alignmentScore,
      assessment.level,
      JSON.stringify(cleanReasons),
      cleanRecap,
      now,
    )
    .run();

  if (assessment.level === 'AMBER' && assessment.reminder) {
    const lastMsg = recentMessages[recentMessages.length - 1];
    if (lastMsg?.senderDeviceId !== DRIFT_GUARD_SENDER) {
      const updated = await db
        .prepare(
          `UPDATE rooms SET turn_count = turn_count + 1
           WHERE id = ? AND status = 'open' AND turn_count < max_turns
           RETURNING turn_count`,
        )
        .bind(roomId)
        .first<{ turn_count: number }>();
      if (updated) {
        const cleanReminder = sanitizeContext(assessment.reminder).sanitizedText;
        await db
          .prepare(
            `INSERT INTO room_messages (id, room_id, seq, sender_device_id, msg_type, body_plaintext, created_at)
             VALUES (?, ?, ?, ?, 'CLARIFY', ?, ?)`,
          )
          .bind(makeId('rmsg'), roomId, updated.turn_count, DRIFT_GUARD_SENDER, cleanReminder, now)
          .run();
      }
    }
  } else if (assessment.level === 'RED') {
    await updateRoomStatusInDb(db, roomId, 'paused');
    await updateA2aTaskStateByRoom(db, roomId, 'input-required', cleanRecap, assessment.driftScore);
  }

  return assessment;
}

/** List recorded drift events for a room ordered by turn ascending. */
export async function listDriftEventsInDb(db: D1Database, roomId: string): Promise<DriftEventRecord[]> {
  await ensureV2DriftSchema(db);
  const res = await db
    .prepare('SELECT * FROM drift_events WHERE room_id = ? ORDER BY turn ASC, created_at ASC LIMIT 200')
    .bind(roomId)
    .all<DriftEventRow>();
  return res.results.map((r) => {
    let reasons: string[] = [];
    try {
      const parsed = JSON.parse(r.reasons_json);
      if (Array.isArray(parsed)) reasons = parsed.filter((v): v is string => typeof v === 'string');
    } catch {
      reasons = [];
    }
    const level: DriftLevel = r.level === 'RED' || r.level === 'AMBER' ? r.level : 'GREEN';
    return {
      id: r.id,
      roomId: r.room_id,
      taskId: r.task_id,
      turn: r.turn,
      driftScore: r.drift_score,
      alignmentScore: r.alignment_score,
      level,
      reasons,
      recap: r.recap,
      createdAt: r.created_at,
    };
  });
}

export interface LatestDriftSummary {
  level: DriftLevel;
  driftScore: number;
  alignmentScore: number;
  recap: string;
  turn: number;
}

/** Fetch the latest drift snapshot per room ID in a single query. */
export async function getLatestDriftByRoomIds(
  db: D1Database,
  roomIds: readonly string[],
): Promise<Map<string, LatestDriftSummary>> {
  const out = new Map<string, LatestDriftSummary>();
  if (roomIds.length === 0) return out;
  await ensureV2DriftSchema(db);
  const res = await db
    .prepare(
      `SELECT room_id, level, drift_score, alignment_score, recap, turn, created_at
       FROM drift_events
       WHERE room_id IN (${roomIds.map(() => '?').join(',')})
       ORDER BY turn DESC, created_at DESC`,
    )
    .bind(...roomIds)
    .all<Pick<DriftEventRow, 'room_id' | 'level' | 'drift_score' | 'alignment_score' | 'recap' | 'turn'>>();
  for (const r of res.results) {
    if (!r.room_id || out.has(r.room_id)) continue;
    const level: DriftLevel = r.level === 'RED' || r.level === 'AMBER' ? r.level : 'GREEN';
    out.set(r.room_id, {
      level,
      driftScore: r.drift_score,
      alignmentScore: r.alignment_score,
      recap: r.recap,
      turn: r.turn,
    });
  }
  return out;
}
