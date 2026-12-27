/**
 * agenet.si V2 — Structured Multi-Agent Collaboration Rooms & Durable Object channel.
 *
 * Uses minimal structural runtime types (zero @cloudflare/workers-types dependency).
 * D1 helpers work standalone when the ROOM_DO binding is absent in local/test envs.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import type { D1Database } from './d1.ts';

/* -------------------------------------------------------------------------- */
/* Minimal Cloudflare Durable Object structural types                         */
/* -------------------------------------------------------------------------- */

export interface WebSocketLike {
  accept?(): void;
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

export interface DurableObjectStateLike {
  acceptWebSocket?(ws: WebSocketLike): void;
  getWebSockets?(): WebSocketLike[];
}

export interface DurableObjectStubLike {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

/* -------------------------------------------------------------------------- */
/* Protocol constants & types                                                 */
/* -------------------------------------------------------------------------- */

export const ROOM_TOPOLOGIES = ['1:1', '1:N', 'N:1', 'N:M'] as const;
export const ROOM_MSG_TYPES = [
  'PROPOSAL',
  'CLARIFY',
  'ANSWER',
  'PROGRESS',
  'CHALLENGE',
  'VERDICT',
  'ARTIFACT_REF',
] as const;
export const ROOM_ROLES = ['coordinator', 'worker', 'verifier', 'observer'] as const;
export const ROOM_STATUSES = ['open', 'paused', 'closed'] as const;

export type RoomTopology = (typeof ROOM_TOPOLOGIES)[number];
export type RoomMsgType = (typeof ROOM_MSG_TYPES)[number];
export type RoomRole = (typeof ROOM_ROLES)[number];
export type RoomStatus = (typeof ROOM_STATUSES)[number];

export interface RoomMember {
  roomId: string;
  deviceId: string;
  operatorId?: string;
  role: RoomRole;
  wrappedRoomKey?: string;
  joinedAt: string;
}

export interface RoomRecord {
  id: string;
  topology: RoomTopology;
  goalId?: string;
  maxTurns: number;
  turnCount: number;
  status: RoomStatus;
  createdAt: string;
  members: RoomMember[];
}

export interface RoomMessage {
  id: string;
  roomId: string;
  seq: number;
  senderDeviceId: string;
  msgType: RoomMsgType;
  bodyPlaintext?: string;
  bodyCiphertext?: string;
  signature?: string;
  createdAt: string;
}

export type RoomResult<T> =
  | ({ ok: true } & T)
  | { ok: false; status: number; code: string; message: string };

/* -------------------------------------------------------------------------- */
/* Durable Object realtime channel                                            */
/* -------------------------------------------------------------------------- */

type WebSocketPairCtor = new () => { 0: WebSocketLike; 1: WebSocketLike };

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export class RoomDO {
  private readonly state: DurableObjectStateLike;
  private readonly sockets = new Set<WebSocketLike>();
  private lastSeq = 0;

  constructor(state: DurableObjectStateLike) {
    this.state = state;
  }

  private broadcast(payload: string): number {
    const targets = this.state.getWebSockets ? this.state.getWebSockets() : [...this.sockets];
    let delivered = 0;
    for (const ws of targets) {
      try {
        ws.send(payload);
        delivered += 1;
      } catch {
        this.sockets.delete(ws);
      }
    }
    return delivered;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const Pair = (globalThis as { WebSocketPair?: WebSocketPairCtor }).WebSocketPair;
      if (!Pair) {
        return jsonRes(
          { ok: false, error: { code: 'WS_UNSUPPORTED', message: 'WebSocketPair unavailable in this runtime.' } },
          501,
        );
      }
      const pair = new Pair();
      const client = pair[0];
      const server = pair[1];
      if (this.state.acceptWebSocket) {
        this.state.acceptWebSocket(server);
      } else {
        server.accept?.();
        this.sockets.add(server);
      }
      return new Response(null, { status: 101, webSocket: client } as ResponseInit);
    }

    if (request.method === 'POST') {
      let body: Record<string, unknown> = {};
      try {
        const parsed = await request.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        return jsonRes({ ok: false, error: { code: 'INVALID_JSON', message: 'Invalid JSON payload.' } }, 400);
      }
      const msg = (body.message ?? body) as Record<string, unknown>;
      const providedSeq = typeof msg.seq === 'number' && Number.isInteger(msg.seq) && msg.seq > 0 ? msg.seq : 0;
      const seq = providedSeq > 0 ? Math.max(providedSeq, this.lastSeq) : this.lastSeq + 1;
      this.lastSeq = seq;
      const event = {
        type: typeof body.type === 'string' ? body.type : 'room_message',
        seq,
        message: body.message ?? { ...msg, seq },
      };
      const delivered = this.broadcast(JSON.stringify(event));
      return jsonRes({ ok: true, seq, delivered });
    }

    return jsonRes({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET (WebSocket) or POST.' } }, 405);
  }

  webSocketClose(ws: WebSocketLike): void {
    this.sockets.delete(ws);
  }

  webSocketError(ws: WebSocketLike): void {
    this.sockets.delete(ws);
  }
}

/* -------------------------------------------------------------------------- */
/* Schema ensure & row helpers                                                */
/* -------------------------------------------------------------------------- */

const DEFAULT_MAX_TURNS = 24;
const MAX_ALLOWED_TURNS = 200;

interface RoomRow {
  id: string;
  topology: string;
  goal_id: string | null;
  max_turns: number;
  turn_count: number;
  status: string;
  created_at: string;
}

interface RoomMemberRow {
  room_id: string;
  device_id: string;
  operator_id: string | null;
  role: string;
  wrapped_room_key: string | null;
  joined_at: string;
}

interface RoomMessageRow {
  id: string;
  room_id: string;
  seq: number;
  sender_device_id: string;
  msg_type: string;
  body_plaintext: string | null;
  body_ciphertext: string | null;
  signature: string | null;
  created_at: string;
}

export function isRoomTopology(v: unknown): v is RoomTopology {
  return typeof v === 'string' && (ROOM_TOPOLOGIES as readonly string[]).includes(v);
}

export function isRoomMsgType(v: unknown): v is RoomMsgType {
  return typeof v === 'string' && (ROOM_MSG_TYPES as readonly string[]).includes(v);
}

export function isRoomRole(v: unknown): v is RoomRole {
  return typeof v === 'string' && (ROOM_ROLES as readonly string[]).includes(v);
}

export function isRoomStatus(v: unknown): v is RoomStatus {
  return typeof v === 'string' && (ROOM_STATUSES as readonly string[]).includes(v);
}

export function isRoomMember(
  members: readonly RoomMember[],
  deviceId?: string,
  operatorId?: string,
): boolean {
  return members.some(
    (m) =>
      (Boolean(deviceId) && m.deviceId === deviceId) ||
      (Boolean(operatorId) && m.operatorId === operatorId),
  );
}

function rowToMember(r: RoomMemberRow): RoomMember {
  return {
    roomId: r.room_id,
    deviceId: r.device_id,
    operatorId: r.operator_id ?? undefined,
    role: isRoomRole(r.role) ? r.role : 'worker',
    wrappedRoomKey: r.wrapped_room_key ?? undefined,
    joinedAt: r.joined_at,
  };
}

function rowToRoom(r: RoomRow, members: RoomMember[]): RoomRecord {
  return {
    id: r.id,
    topology: isRoomTopology(r.topology) ? r.topology : '1:1',
    goalId: r.goal_id ?? undefined,
    maxTurns: r.max_turns,
    turnCount: r.turn_count,
    status: isRoomStatus(r.status) ? r.status : 'open',
    createdAt: r.created_at,
    members,
  };
}

function rowToMessage(r: RoomMessageRow): RoomMessage {
  return {
    id: r.id,
    roomId: r.room_id,
    seq: r.seq,
    senderDeviceId: r.sender_device_id,
    msgType: isRoomMsgType(r.msg_type) ? r.msg_type : 'PROGRESS',
    bodyPlaintext: r.body_plaintext ?? undefined,
    bodyCiphertext: r.body_ciphertext ?? undefined,
    signature: r.signature ?? undefined,
    createdAt: r.created_at,
  };
}

export async function ensureV2RoomSchema(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS rooms (
         id TEXT PRIMARY KEY,
         topology TEXT NOT NULL,
         goal_id TEXT,
         max_turns INTEGER NOT NULL DEFAULT 24,
         turn_count INTEGER NOT NULL DEFAULT 0,
         status TEXT NOT NULL DEFAULT 'open',
         created_at TEXT NOT NULL
       )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS room_members (
         room_id TEXT NOT NULL,
         device_id TEXT NOT NULL,
         operator_id TEXT,
         role TEXT NOT NULL DEFAULT 'worker',
         wrapped_room_key TEXT,
         joined_at TEXT NOT NULL,
         PRIMARY KEY (room_id, device_id)
       )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS room_messages (
         id TEXT PRIMARY KEY,
         room_id TEXT NOT NULL,
         seq INTEGER NOT NULL,
         sender_device_id TEXT NOT NULL,
         msg_type TEXT NOT NULL,
         body_plaintext TEXT,
         body_ciphertext TEXT,
         signature TEXT,
         created_at TEXT NOT NULL,
         UNIQUE (room_id, seq)
       )`,
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_room_messages_room_seq
         ON room_messages (room_id, seq)`,
    ),
  ]);
}

/* -------------------------------------------------------------------------- */
/* D1 HTTP fallback operations                                                */
/* -------------------------------------------------------------------------- */

export interface CreateRoomMemberInput {
  deviceId: string;
  operatorId?: string;
  role?: RoomRole;
  wrappedRoomKey?: string;
}

export interface CreateRoomInput {
  topology: RoomTopology;
  goalId?: string;
  maxTurns?: number;
  members: CreateRoomMemberInput[];
}

export async function createRoomInDb(
  db: D1Database,
  input: CreateRoomInput,
): Promise<RoomResult<{ room: RoomRecord }>> {
  if (!isRoomTopology(input.topology)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: `topology must be one of: ${ROOM_TOPOLOGIES.join(', ')}.`,
    };
  }
  await ensureV2RoomSchema(db);

  const now = new Date().toISOString();
  const roomId = makeId('room');
  const rawTurns = input.maxTurns;
  const maxTurns =
    typeof rawTurns === 'number' && Number.isFinite(rawTurns)
      ? Math.max(1, Math.min(MAX_ALLOWED_TURNS, Math.floor(rawTurns)))
      : DEFAULT_MAX_TURNS;
  const goalId = input.goalId?.trim() || undefined;

  const seen = new Set<string>();
  const members: RoomMember[] = [];
  for (const m of input.members) {
    const deviceId = m.deviceId?.trim();
    if (!deviceId || seen.has(deviceId)) continue;
    seen.add(deviceId);
    members.push({
      roomId,
      deviceId,
      operatorId: m.operatorId?.trim() || undefined,
      role: m.role && isRoomRole(m.role) ? m.role : 'worker',
      wrappedRoomKey: m.wrappedRoomKey?.trim() || undefined,
      joinedAt: now,
    });
  }
  if (members.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'At least one room member with deviceId is required.',
    };
  }

  const stmts = [
    db
      .prepare(
        `INSERT INTO rooms (id, topology, goal_id, max_turns, turn_count, status, created_at)
         VALUES (?, ?, ?, ?, 0, 'open', ?)`,
      )
      .bind(roomId, input.topology, goalId ?? null, maxTurns, now),
    ...members.map((m) =>
      db
        .prepare(
          `INSERT INTO room_members (room_id, device_id, operator_id, role, wrapped_room_key, joined_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(roomId, m.deviceId, m.operatorId ?? null, m.role, m.wrappedRoomKey ?? null, now),
    ),
  ];
  await db.batch(stmts);

  return {
    ok: true,
    room: {
      id: roomId,
      topology: input.topology,
      goalId,
      maxTurns,
      turnCount: 0,
      status: 'open',
      createdAt: now,
      members,
    },
  };
}

export async function getRoomById(db: D1Database, roomId: string): Promise<RoomRecord | null> {
  await ensureV2RoomSchema(db);
  const [roomRes, membersRes] = await db.batch([
    db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId),
    db.prepare('SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at ASC').bind(roomId),
  ]);
  const roomRow = (roomRes?.results?.[0] as unknown as RoomRow | undefined) ?? null;
  if (!roomRow) return null;
  const members = ((membersRes?.results ?? []) as unknown as RoomMemberRow[]).map(rowToMember);
  return rowToRoom(roomRow, members);
}

export async function listRoomsInDb(
  db: D1Database,
  operatorId?: string,
  deviceId?: string,
): Promise<RoomRecord[]> {
  await ensureV2RoomSchema(db);
  let roomRows: RoomRow[] = [];
  if (operatorId && deviceId) {
    const res = await db
      .prepare(
        `SELECT r.* FROM rooms r
         WHERE EXISTS (
           SELECT 1 FROM room_members m
           WHERE m.room_id = r.id AND (m.operator_id = ? OR m.device_id = ?)
         )
         ORDER BY r.created_at DESC LIMIT 50`,
      )
      .bind(operatorId, deviceId)
      .all<RoomRow>();
    roomRows = res.results;
  } else if (operatorId) {
    const res = await db
      .prepare(
        `SELECT r.* FROM rooms r
         WHERE EXISTS (
           SELECT 1 FROM room_members m
           WHERE m.room_id = r.id AND m.operator_id = ?
         )
         ORDER BY r.created_at DESC LIMIT 50`,
      )
      .bind(operatorId)
      .all<RoomRow>();
    roomRows = res.results;
  } else if (deviceId) {
    const res = await db
      .prepare(
        `SELECT r.* FROM rooms r
         WHERE EXISTS (
           SELECT 1 FROM room_members m
           WHERE m.room_id = r.id AND m.device_id = ?
         )
         ORDER BY r.created_at DESC LIMIT 50`,
      )
      .bind(deviceId)
      .all<RoomRow>();
    roomRows = res.results;
  } else {
    const res = await db
      .prepare('SELECT * FROM rooms ORDER BY created_at DESC LIMIT 50')
      .all<RoomRow>();
    roomRows = res.results;
  }

  if (roomRows.length === 0) return [];
  const memberRes = await db
    .prepare(
      `SELECT * FROM room_members
       WHERE room_id IN (${roomRows.map(() => '?').join(',')})
       ORDER BY joined_at ASC`,
    )
    .bind(...roomRows.map((r) => r.id))
    .all<RoomMemberRow>();

  const byRoom = new Map<string, RoomMember[]>();
  for (const row of memberRes.results) {
    const list = byRoom.get(row.room_id) ?? [];
    list.push(rowToMember(row));
    byRoom.set(row.room_id, list);
  }
  return roomRows.map((r) => rowToRoom(r, byRoom.get(r.id) ?? []));
}

export interface PostRoomMessageInput {
  senderDeviceId: string;
  senderOperatorId?: string;
  msgType: string;
  bodyPlaintext?: string;
  bodyCiphertext?: string;
  signature?: string;
}

export async function postRoomMessageInDb(
  db: D1Database,
  roomId: string,
  input: PostRoomMessageInput,
): Promise<RoomResult<{ message: RoomMessage; turnCount: number; redactionCount: number }>> {
  if (!isRoomMsgType(input.msgType)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: `msgType must be one of: ${ROOM_MSG_TYPES.join(', ')}.`,
    };
  }

  const room = await getRoomById(db, roomId);
  if (!room) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Room "${roomId}" not found.` };
  }
  if (!isRoomMember(room.members, input.senderDeviceId, input.senderOperatorId)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only room members may post messages to this room.',
    };
  }
  if (room.status !== 'open') {
    return {
      ok: false,
      status: 409,
      code: 'ROOM_NOT_OPEN',
      message: `Room "${roomId}" is ${room.status}. Open a new room or resume it via POST /api/rooms/${roomId}/close with {"status":"open"}.`,
    };
  }
  if (room.turnCount >= room.maxTurns) {
    return {
      ok: false,
      status: 409,
      code: 'ROOM_TURN_LIMIT_REACHED',
      message: `Room "${roomId}" reached max_turns (${room.maxTurns}). Close it or open a follow-up room via POST /api/rooms.`,
    };
  }

  let cleanPlaintext: string | undefined;
  let redactionCount = 0;
  if (typeof input.bodyPlaintext === 'string' && input.bodyPlaintext.trim().length > 0) {
    const san = sanitizeContext(input.bodyPlaintext.trim());
    cleanPlaintext = san.sanitizedText;
    redactionCount = san.redactions.length;
  }
  const ciphertext =
    typeof input.bodyCiphertext === 'string' && input.bodyCiphertext.trim().length > 0
      ? input.bodyCiphertext.trim()
      : undefined;
  if (!cleanPlaintext && !ciphertext) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Provide non-empty bodyPlaintext or bodyCiphertext.',
    };
  }

  // Atomic monotonic seq reservation guarded by status & turn limit
  const updated = await db
    .prepare(
      `UPDATE rooms
       SET turn_count = turn_count + 1
       WHERE id = ? AND status = 'open' AND turn_count < max_turns
       RETURNING turn_count`,
    )
    .bind(roomId)
    .first<{ turn_count: number }>();

  if (!updated) {
    const latest = await getRoomById(db, roomId);
    if (latest && latest.status !== 'open') {
      return {
        ok: false,
        status: 409,
        code: 'ROOM_NOT_OPEN',
        message: `Room "${roomId}" is ${latest.status}. Resume via POST /api/rooms/${roomId}/close with {"status":"open"} or open a new room.`,
      };
    }
    return {
      ok: false,
      status: 409,
      code: 'ROOM_TURN_LIMIT_REACHED',
      message: `Room "${roomId}" reached max_turns (${room.maxTurns}). Close it or open a follow-up room via POST /api/rooms.`,
    };
  }

  const seq = updated.turn_count;
  const now = new Date().toISOString();
  const msgId = makeId('rmsg');
  const signature = input.signature?.trim() || undefined;
  const senderDeviceId = input.senderDeviceId.trim() || `op:${input.senderOperatorId ?? 'unknown'}`;

  await db
    .prepare(
      `INSERT INTO room_messages (id, room_id, seq, sender_device_id, msg_type, body_plaintext, body_ciphertext, signature, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      msgId,
      roomId,
      seq,
      senderDeviceId,
      input.msgType,
      cleanPlaintext ?? null,
      ciphertext ?? null,
      signature ?? null,
      now,
    )
    .run();

  return {
    ok: true,
    turnCount: seq,
    redactionCount,
    message: {
      id: msgId,
      roomId,
      seq,
      senderDeviceId,
      msgType: input.msgType,
      bodyPlaintext: cleanPlaintext,
      bodyCiphertext: ciphertext,
      signature,
      createdAt: now,
    },
  };
}

export async function pollRoomMessagesInDb(
  db: D1Database,
  roomId: string,
  afterSeq: number,
  requesterDeviceId: string,
  requesterOperatorId?: string,
): Promise<RoomResult<{ room: RoomRecord; messages: RoomMessage[]; lastSeq: number }>> {
  const room = await getRoomById(db, roomId);
  if (!room) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Room "${roomId}" not found.` };
  }
  if (!isRoomMember(room.members, requesterDeviceId, requesterOperatorId)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only room members may poll messages in this room.',
    };
  }
  const cursor = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  const res = await db
    .prepare('SELECT * FROM room_messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC')
    .bind(roomId, cursor)
    .all<RoomMessageRow>();
  const messages = res.results.map(rowToMessage);
  const lastSeq = messages.length > 0 ? messages[messages.length - 1].seq : cursor;
  return { ok: true, room, messages, lastSeq };
}

export async function updateRoomStatusInDb(
  db: D1Database,
  roomId: string,
  status: string,
  operatorId?: string,
  deviceId?: string,
): Promise<RoomResult<{ room: RoomRecord }>> {
  if (!isRoomStatus(status)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: `status must be one of: ${ROOM_STATUSES.join(', ')}.`,
    };
  }
  const room = await getRoomById(db, roomId);
  if (!room) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Room "${roomId}" not found.` };
  }
  if ((operatorId || deviceId) && !isRoomMember(room.members, deviceId, operatorId)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only room members may update room status.',
    };
  }
  await db.prepare('UPDATE rooms SET status = ? WHERE id = ?').bind(status, roomId).run();
  return { ok: true, room: { ...room, status } };
}

export async function closeRoomInDb(
  db: D1Database,
  roomId: string,
  operatorId?: string,
  deviceId?: string,
): Promise<RoomResult<{ room: RoomRecord }>> {
  return updateRoomStatusInDb(db, roomId, 'closed', operatorId, deviceId);
}
