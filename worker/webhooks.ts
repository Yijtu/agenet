/**
 * agenet.si — Minimal-attention IM approval card & Webhook engine.
 *
 * Supports Feishu Interactive Cards (primary) plus Telegram Bot & Discord adapters.
 * Every approval card embeds single-use signed callback URLs (`GET /api/im/action?token=...`)
 * so the operator can approve or dismiss synthesized goals in one tap without opening a dashboard.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import type {
  SynthesizedGoal,
  WebhookChannel,
  WebhookConfig,
  WebhookEventKind,
} from '../src/core/types.ts';
import type { DriftLevel } from '../packages/drift-guard/src/index.ts';
import { updateA2aTaskStateByRoom } from './a2a.ts';
import { bytesToBase64Url, getSessionFromRequest } from './auth.ts';
import { approveGoalInDb, sha256Hex, type D1Database } from './d1.ts';
import { getRoomById, isRoomMember, updateRoomStatusInDb, type RoomMsgType } from './roomDo.ts';

const VALID_CHANNELS: readonly WebhookChannel[] = ['feishu', 'telegram', 'discord'];
const VALID_EVENTS: readonly WebhookEventKind[] = ['pooled', 'emergent', 'verified'];
const ACTION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const ALLOWED_WEBHOOK_HOSTS = new Set([
  'open.feishu.cn',
  'open.larksuite.com',
  'api.telegram.org',
  'discord.com',
  'discordapp.com',
  '127.0.0.1',
  'localhost',
]);

interface WebhookRow {
  id: string;
  operator_id: string;
  channel: WebhookChannel;
  webhook_url: string;
  enabled: number;
  notify_on_json: string;
  last_delivered_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface WebhookConfigView extends WebhookConfig {
  maskedUrl: string;
  lastError?: string;
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function validateWebhookUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, message: 'Webhook URL is not a valid URL.' };
  }
  const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (!isLocal && parsed.protocol !== 'https:') {
    return { ok: false, message: 'Webhook URL must use HTTPS.' };
  }
  if (!ALLOWED_WEBHOOK_HOSTS.has(parsed.hostname)) {
    return {
      ok: false,
      message: `Webhook host "${parsed.hostname}" is not in the allowlist (Feishu / Lark / Telegram / Discord).`,
    };
  }
  return { ok: true, url: parsed };
}

function maskWebhookUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const tail = u.pathname.length > 10 ? `${u.pathname.slice(0, 12)}…${u.pathname.slice(-4)}` : u.pathname;
    return `${u.origin}${tail}`;
  } catch {
    return '***';
  }
}

function rowToWebhookView(row: WebhookRow): WebhookConfigView {
  let notifyOn: WebhookEventKind[] = ['pooled', 'emergent'];
  try {
    notifyOn = JSON.parse(row.notify_on_json) as WebhookEventKind[];
  } catch {
    notifyOn = ['pooled', 'emergent'];
  }
  return {
    id: row.id,
    operatorId: row.operator_id,
    channel: row.channel,
    webhookUrl: maskWebhookUrl(row.webhook_url),
    maskedUrl: maskWebhookUrl(row.webhook_url),
    enabled: row.enabled === 1,
    notifyOn,
    createdAt: row.created_at,
    lastDeliveredAt: row.last_delivered_at ?? undefined,
    lastError: row.last_error ?? undefined,
  };
}

/* -------------------------------------------------------------------------- */
/* Payload builders (Feishu Interactive Card, Telegram Bot, Discord Embed)    */
/* -------------------------------------------------------------------------- */

export interface CardMessageInput {
  kind: 'pooled' | 'emergent' | 'test';
  title: string;
  recap: string;
  splitCredits: number;
  savingsPct: number;
  participantCount: number;
  approveUrl: string;
  dismissUrl: string;
  consoleUrl: string;
}

export function buildFeishuInteractiveCard(card: CardMessageInput): Record<string, unknown> {
  const headerTitle =
    card.kind === 'test'
      ? 'agenet.si · 飞书 Webhook 联调成功'
      : card.kind === 'emergent'
        ? 'agenet.si · 发现跨 Agent 涌现目标'
        : 'agenet.si · 协同共算目标待批准';
  const template = card.kind === 'test' ? 'green' : card.kind === 'emergent' ? 'blue' : 'orange';

  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: { tag: 'plain_text', content: headerTitle },
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**${card.title}**\n${card.recap}`,
          },
        },
        {
          tag: 'div',
          fields: [
            {
              is_short: true,
              text: { tag: 'lark_md', content: `**分摊成本**\n${card.splitCredits} credits` },
            },
            {
              is_short: true,
              text: { tag: 'lark_md', content: `**预计节省**\n-${card.savingsPct}%（${card.participantCount} 个 Agent）` },
            },
          ],
        },
        { tag: 'hr' },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '批准执行' },
              type: 'primary',
              url: card.approveUrl,
            },
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '忽略' },
              type: 'default',
              url: card.dismissUrl,
            },
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '查看控制台' },
              type: 'default',
              url: card.consoleUrl,
            },
          ],
        },
      ],
    },
  };
}

export function buildTelegramPayload(card: CardMessageInput): Record<string, unknown> {
  return {
    text: `*agenet.si · ${card.title}*\n${card.recap}\n\n分摊: ${card.splitCredits} cr | 节省: -${card.savingsPct}%`,
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ 批准执行', url: card.approveUrl },
          { text: '忽略', url: card.dismissUrl },
        ],
      ],
    },
  };
}

export function buildDiscordPayload(card: CardMessageInput): Record<string, unknown> {
  return {
    content: `**agenet.si** · ${card.recap}`,
    embeds: [
      {
        title: card.title,
        description: `${card.recap}\n\n[批准执行](${card.approveUrl}) · [忽略](${card.dismissUrl}) · [控制台](${card.consoleUrl})`,
        color: card.kind === 'emergent' ? 3447003 : 14248760,
        fields: [
          { name: 'Split', value: `${card.splitCredits} cr`, inline: true },
          { name: 'Savings', value: `-${card.savingsPct}%`, inline: true },
        ],
      },
    ],
  };
}

export function buildChannelPayload(
  channel: WebhookChannel,
  card: CardMessageInput,
): Record<string, unknown> {
  switch (channel) {
    case 'telegram':
      return buildTelegramPayload(card);
    case 'discord':
      return buildDiscordPayload(card);
    case 'feishu':
    default:
      return buildFeishuInteractiveCard(card);
  }
}

/* -------------------------------------------------------------------------- */
/* One-time signed action token helpers                                       */
/* -------------------------------------------------------------------------- */

async function createActionToken(
  db: D1Database,
  goalId: string,
  action: 'approve' | 'dismiss',
  operatorId?: string,
): Promise<string> {
  const raw = randomToken();
  const hash = await sha256Hex(raw);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ACTION_TOKEN_TTL_MS).toISOString();
  await db
    .prepare(
      `INSERT INTO im_action_tokens (token_hash, goal_id, operator_id, action, used_at, expires_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    )
    .bind(hash, goalId, operatorId ?? null, action, expiresAt, now.toISOString())
    .run();
  return raw;
}

/* -------------------------------------------------------------------------- */
/* Delivery & non-blocking goal fan-out                                       */
/* -------------------------------------------------------------------------- */

async function sendWebhookRequest(
  url: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; error?: string }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: `HTTP ${res.status}: ${bodyText.slice(0, 160)}` };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Asynchronously notifies configured IM webhooks when a pooled or emergent goal
 * is synthesized. Never throws or blocks the primary API response.
 */
export async function dispatchGoalWebhooks(
  db: D1Database,
  goal: SynthesizedGoal,
  origin: string,
  operatorId?: string,
): Promise<void> {
  try {
    const eventKind: WebhookEventKind = goal.kind === 'emergent' ? 'emergent' : 'pooled';
    const res = operatorId
      ? await db
          .prepare('SELECT * FROM webhook_configs WHERE enabled = 1 AND operator_id = ?')
          .bind(operatorId)
          .all<WebhookRow>()
      : await db
          .prepare('SELECT * FROM webhook_configs WHERE enabled = 1 LIMIT 10')
          .all<WebhookRow>();

    for (const row of res.results) {
      let notifyOn: WebhookEventKind[] = ['pooled', 'emergent'];
      try {
        notifyOn = JSON.parse(row.notify_on_json) as WebhookEventKind[];
      } catch {
        notifyOn = ['pooled', 'emergent'];
      }
      if (!notifyOn.includes(eventKind)) continue;

      const approveToken = await createActionToken(db, goal.id, 'approve', row.operator_id);
      const dismissToken = await createActionToken(db, goal.id, 'dismiss', row.operator_id);

      const card: CardMessageInput = {
        kind: goal.kind,
        title: goal.titleI18n?.zh ?? goal.title,
        recap: goal.recapI18n?.zh ?? goal.recap,
        splitCredits: goal.splitCredits,
        savingsPct: goal.savingsPct,
        participantCount: goal.participantCount,
        approveUrl: `${origin}/api/im/action?token=${encodeURIComponent(approveToken)}`,
        dismissUrl: `${origin}/api/im/action?token=${encodeURIComponent(dismissToken)}`,
        consoleUrl: `${origin}/console`,
      };

      const payload = buildChannelPayload(row.channel, card);
      const delivery = await sendWebhookRequest(row.webhook_url, payload);
      const now = new Date().toISOString();
      if (delivery.ok) {
        await db
          .prepare('UPDATE webhook_configs SET last_delivered_at = ?, last_error = NULL WHERE id = ?')
          .bind(now, row.id)
          .run();
      } else {
        await db
          .prepare('UPDATE webhook_configs SET last_error = ? WHERE id = ?')
          .bind(delivery.error ?? 'Delivery failed', row.id)
          .run();
      }
    }
  } catch (err) {
    console.error('[agenet] webhook dispatch failed (non-blocking):', err);
  }
}

/* -------------------------------------------------------------------------- */
/* HTTP Handlers                                                              */
/* -------------------------------------------------------------------------- */

export async function handleListWebhooks(
  request: Request,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const session = await getSessionFromRequest(request, db);
  if (!session.authenticated || !session.operator) {
    return jsonErr(401, 'UNAUTHORIZED', 'Sign in with GitHub to manage IM webhooks.');
  }
  const rows = await db
    .prepare('SELECT * FROM webhook_configs WHERE operator_id = ? ORDER BY created_at DESC')
    .bind(session.operator.id)
    .all<WebhookRow>();

  return jsonOk({ ok: true, webhooks: rows.results.map(rowToWebhookView) });
}

export async function handleUpsertWebhook(
  request: Request,
  body: Record<string, unknown>,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const session = await getSessionFromRequest(request, db);
  if (!session.authenticated || !session.operator) {
    return jsonErr(401, 'UNAUTHORIZED', 'Sign in with GitHub to save IM webhook settings.');
  }

  const channel = body.channel;
  if (typeof channel !== 'string' || !(VALID_CHANNELS as readonly string[]).includes(channel)) {
    return jsonErr(400, 'VALIDATION_ERROR', '"channel" must be "feishu", "telegram", or "discord".');
  }
  const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
  const urlCheck = validateWebhookUrl(webhookUrl);
  if (!urlCheck.ok) {
    return jsonErr(400, 'VALIDATION_ERROR', urlCheck.message);
  }

  const enabled = body.enabled === undefined ? true : Boolean(body.enabled);
  const notifyOn: WebhookEventKind[] = Array.isArray(body.notifyOn)
    ? body.notifyOn.filter(
        (e): e is WebhookEventKind => typeof e === 'string' && (VALID_EVENTS as readonly string[]).includes(e),
      )
    : ['pooled', 'emergent'];

  const now = new Date().toISOString();
  const existing = await db
    .prepare('SELECT id FROM webhook_configs WHERE operator_id = ? AND channel = ? LIMIT 1')
    .bind(session.operator.id, channel)
    .first<{ id: string }>();

  const id = existing?.id ?? makeId('wh');
  if (existing) {
    await db
      .prepare(
        `UPDATE webhook_configs
         SET webhook_url = ?, enabled = ?, notify_on_json = ?, last_error = NULL
         WHERE id = ?`,
      )
      .bind(webhookUrl, enabled ? 1 : 0, JSON.stringify(notifyOn), id)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO webhook_configs
         (id, operator_id, channel, webhook_url, enabled, notify_on_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, session.operator.id, channel, webhookUrl, enabled ? 1 : 0, JSON.stringify(notifyOn), now)
      .run();
  }

  return jsonOk({
    ok: true,
    webhook: {
      id,
      operatorId: session.operator.id,
      channel: channel as WebhookChannel,
      webhookUrl: maskWebhookUrl(webhookUrl),
      maskedUrl: maskWebhookUrl(webhookUrl),
      enabled,
      notifyOn,
      createdAt: now,
    },
  });
}

export async function handleTestWebhook(
  request: Request,
  body: Record<string, unknown>,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const session = await getSessionFromRequest(request, db);
  if (!session.authenticated || !session.operator) {
    return jsonErr(401, 'UNAUTHORIZED', 'Sign in with GitHub to send a test IM card.');
  }

  const channel: WebhookChannel =
    body.channel === 'telegram' || body.channel === 'discord' ? body.channel : 'feishu';

  let targetUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
  let configId: string | null = null;
  if (!targetUrl) {
    const saved = await db
      .prepare('SELECT id, webhook_url FROM webhook_configs WHERE operator_id = ? AND channel = ? LIMIT 1')
      .bind(session.operator.id, channel)
      .first<{ id: string; webhook_url: string }>();
    if (!saved) {
      return jsonErr(404, 'NOT_FOUND', `No saved ${channel} webhook found. Paste a Webhook URL first.`);
    }
    targetUrl = saved.webhook_url;
    configId = saved.id;
  }

  const urlCheck = validateWebhookUrl(targetUrl);
  if (!urlCheck.ok) {
    return jsonErr(400, 'VALIDATION_ERROR', urlCheck.message);
  }

  const origin = new URL(request.url).origin;
  const card: CardMessageInput = {
    kind: 'test',
    title: '最小注意力一句话审批测试卡片',
    recap: `@${session.operator.handle} 的 agenet.si 飞书审批通道已接通：未来 Agent 自动共算或发现涌现机会时，将在此推送一句话摘要与一键批准按钮。`,
    splitCredits: 48,
    savingsPct: 68,
    participantCount: 3,
    approveUrl: `${origin}/console`,
    dismissUrl: `${origin}/console`,
    consoleUrl: `${origin}/console`,
  };

  const delivery = await sendWebhookRequest(targetUrl, buildChannelPayload(channel, card));
  const now = new Date().toISOString();
  if (configId) {
    if (delivery.ok) {
      await db
        .prepare('UPDATE webhook_configs SET last_delivered_at = ?, last_error = NULL WHERE id = ?')
        .bind(now, configId)
        .run();
    } else {
      await db
        .prepare('UPDATE webhook_configs SET last_error = ? WHERE id = ?')
        .bind(delivery.error ?? 'Test delivery failed', configId)
        .run();
    }
  }

  if (!delivery.ok) {
    return jsonErr(502, 'WEBHOOK_DELIVERY_FAILED', delivery.error || 'Webhook endpoint rejected the test card.');
  }

  return jsonOk({ ok: true, delivered: true, channel, status: delivery.status, deliveredAt: now });
}

export async function handleImActionCallback(
  request: Request,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const url = new URL(request.url);
  const rawToken = url.searchParams.get('token')?.trim() || '';
  const wantsJson = (request.headers.get('Accept') || '').includes('application/json');

  if (!rawToken) {
    return jsonErr(400, 'VALIDATION_ERROR', 'Missing "token" query parameter.');
  }

  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare('SELECT * FROM im_action_tokens WHERE token_hash = ? LIMIT 1')
    .bind(tokenHash)
    .first<{
      token_hash: string;
      goal_id: string;
      operator_id: string | null;
      action: 'approve' | 'dismiss';
      used_at: string | null;
      expires_at: string;
    }>();

  if (!row) {
    return jsonErr(404, 'INVALID_TOKEN', 'Approval token is invalid or does not exist.');
  }
  if (row.used_at) {
    return jsonErr(409, 'TOKEN_USED', 'This one-time IM approval link has already been used.');
  }
  if (row.expires_at <= nowIso) {
    return jsonErr(410, 'TOKEN_EXPIRED', 'This IM approval link has expired.');
  }

  await db
    .prepare('UPDATE im_action_tokens SET used_at = ? WHERE token_hash = ?')
    .bind(nowIso, tokenHash)
    .run();

  const result = await approveGoalInDb(db, row.goal_id, row.action, row.operator_id ?? undefined);
  if (!result.ok) {
    return jsonErr(result.status, result.code, result.message);
  }

  if (wantsJson) {
    return jsonOk({
      ok: true,
      action: row.action,
      goal: result.goal,
      ledgerEntry: result.ledgerEntry,
    });
  }

  const title = result.goal.titleI18n?.zh ?? result.goal.title;
  const statusText = row.action === 'approve' ? '已批准执行并记录 Karma 账本' : '已忽略该提案';
  return renderImHtmlPage(
    statusText,
    `${escapeHtml(title)}（当前状态：${escapeHtml(result.goal.status)}）`,
  );
}

/* -------------------------------------------------------------------------- */
/* HTML helpers shared by one-tap IM callbacks                                */
/* -------------------------------------------------------------------------- */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderImHtmlPage(heading: string, bodyHtml: string, tag = 'agenet.si · IM ONE-TAP', extraHtml = ''): Response {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>agenet.si · ${escapeHtml(heading)}</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background:#FAF9F6; color:#181715; display:grid; place-items:center; min-height:100vh; padding:24px; }
    .card { max-width:460px; width:100%; background:#fff; border:1px solid rgba(24,23,21,.1); border-radius:16px; padding:28px; box-shadow:0 10px 30px rgba(24,23,21,.06); }
    .tag { display:inline-block; font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:#B34D1E; background:rgba(179,77,30,.1); padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:14px 0 8px; }
    p { font-size:14px; color:#57534E; line-height:1.6; margin:0 0 20px; }
    input[type="text"] { width:100%; box-sizing:border-box; border:1px solid rgba(24,23,21,.2); border-radius:10px; padding:10px 12px; font-size:14px; margin-bottom:14px; }
    button, a.btn { display:inline-block; background:#181715; color:#FAF9F6; text-decoration:none; border:0; cursor:pointer; padding:10px 18px; border-radius:999px; font-size:13px; font-weight:600; }
  </style>
</head>
<body>
  <div class="card">
    <span class="tag">${escapeHtml(tag)}</span>
    <h1>${escapeHtml(heading)}</h1>
    <p>${bodyHtml}</p>
    ${extraHtml}
    <a class="btn" href="/console">前往控制台查看 →</a>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/* -------------------------------------------------------------------------- */
/* V2 Multi-Agent Room Drift Recap alerts & one-tap resume / steer / stop     */
/* -------------------------------------------------------------------------- */

export type RoomRecapAction = 'resume' | 'steer' | 'stop';
export type RecapDriftLamp = 'on_track' | 'drift_risk' | 'need_decision';

export interface DriftRecapEvent {
  roomId: string;
  msgType: RoomMsgType;
  turnCount: number;
  maxTurns: number;
  budgetDriftPct?: number;
  milestoneReached?: boolean;
  driftLevel?: DriftLevel;
  driftScore?: number;
  recap?: string;
  goalTitle?: string;
  senderDeviceId?: string;
}

export interface DriftRecapResult {
  dispatched: number;
  skipped?: 'low-signal' | 'throttled' | 'no-webhooks';
  driftLevel?: RecapDriftLamp;
  recap?: string;
}

const RECAP_THROTTLE_MS = 60_000;
const ROOM_RECAP_ACTIONS: readonly RoomRecapAction[] = ['resume', 'steer', 'stop'];
const migratedRoomImTokenDbs = new WeakSet<D1Database>();

async function ensureRoomImTokensSchema(db: D1Database): Promise<void> {
  if (migratedRoomImTokenDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS room_im_action_tokens (
         token_hash TEXT PRIMARY KEY,
         room_id TEXT NOT NULL,
         operator_id TEXT,
         action TEXT NOT NULL,
         used_at TEXT,
         expires_at TEXT NOT NULL,
         created_at TEXT NOT NULL
       )`,
    ),
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_room_im_tokens_room ON room_im_action_tokens(room_id, created_at)',
    ),
  ]);
  migratedRoomImTokenDbs.add(db);
}

async function createRoomActionToken(
  db: D1Database,
  roomId: string,
  action: RoomRecapAction,
  operatorId?: string,
): Promise<string> {
  await ensureRoomImTokensSchema(db);
  const raw = randomToken();
  const hash = await sha256Hex(raw);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ACTION_TOKEN_TTL_MS).toISOString();
  await db
    .prepare(
      `INSERT INTO room_im_action_tokens (token_hash, room_id, operator_id, action, used_at, expires_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    )
    .bind(hash, roomId, operatorId ?? null, action, expiresAt, now.toISOString())
    .run();
  return raw;
}

export function isHighSignalRecapEvent(event: DriftRecapEvent): boolean {
  if (event.msgType === 'CHALLENGE' || event.msgType === 'VERDICT') return true;
  if (typeof event.budgetDriftPct === 'number' && Math.abs(event.budgetDriftPct) > 10) return true;
  if (event.maxTurns > 0 && event.turnCount / event.maxTurns >= 0.8) return true;
  if (event.driftLevel === 'AMBER' || event.driftLevel === 'RED') return true;
  return event.milestoneReached === true;
}

export function resolveRecapLamp(event: DriftRecapEvent): RecapDriftLamp {
  if (
    event.driftLevel === 'RED' ||
    event.msgType === 'VERDICT' ||
    (typeof event.budgetDriftPct === 'number' && Math.abs(event.budgetDriftPct) > 10) ||
    (event.maxTurns > 0 && event.turnCount / event.maxTurns >= 0.9)
  ) {
    return 'need_decision';
  }
  if (
    event.driftLevel === 'AMBER' ||
    event.msgType === 'CHALLENGE' ||
    (event.maxTurns > 0 && event.turnCount / event.maxTurns >= 0.8)
  ) {
    return 'drift_risk';
  }
  return 'on_track';
}

const hasCjkChar = (s: string): boolean => /[\u4e00-\u9fff]/.test(s);

/** Format a privacy-scrubbed single-sentence recap (<= 45 ZH chars / <= 120 EN chars). */
export function formatDriftRecap(event: DriftRecapEvent): string {
  const provided = event.recap ? sanitizeContext(event.recap.trim()).sanitizedText : '';
  const isZh = provided ? hasCjkChar(provided) : true;
  const limit = isZh ? 45 : 120;
  let text = provided;
  if (!text) {
    if (event.driftLevel === 'RED') {
      text = `第${event.turnCount}轮触发偏航熔断，已暂停待确认`;
    } else if (event.msgType === 'CHALLENGE') {
      text = `第${event.turnCount}轮出现分歧(CHALLENGE)，请核对方向`;
    } else if (event.msgType === 'VERDICT') {
      text = `第${event.turnCount}轮提交终审结论(VERDICT)，待拍板`;
    } else if (typeof event.budgetDriftPct === 'number' && Math.abs(event.budgetDriftPct) > 10) {
      const sign = event.budgetDriftPct > 0 ? '+' : '';
      text = `第${event.turnCount}轮预算偏移${sign}${Math.round(event.budgetDriftPct)}%，请关注`;
    } else if (event.maxTurns > 0 && event.turnCount / event.maxTurns >= 0.8) {
      text = `第${event.turnCount}/${event.maxTurns}轮接近上限，尚未收敛`;
    } else if (event.driftLevel === 'AMBER') {
      text = `第${event.turnCount}轮出现偏航风险，建议纠偏`;
    } else {
      text = `第${event.turnCount}轮达成关键里程碑`;
    }
  }
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

interface RoomRecapCard {
  roomId: string;
  lamp: RecapDriftLamp;
  recap: string;
  turnCount: number;
  maxTurns: number;
  driftScore?: number;
  resumeUrl: string;
  steerUrl: string;
  stopUrl: string;
  consoleUrl: string;
}

function buildRoomRecapPayload(channel: WebhookChannel, card: RoomRecapCard): Record<string, unknown> {
  const lampLabel =
    card.lamp === 'need_decision'
      ? '需要决策'
      : card.lamp === 'drift_risk'
        ? '偏航风险'
        : '正常推进';
  const scoreLine = card.driftScore !== undefined ? ` | 偏航分 ${card.driftScore.toFixed(2)}` : '';
  const metaLine = `房间 ${card.roomId} · 轮次 ${card.turnCount}/${card.maxTurns}${scoreLine}`;

  if (channel === 'telegram') {
    return {
      text: `*agenet.si · ${lampLabel}*\n${card.recap}\n${metaLine}`,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '继续执行', url: card.resumeUrl },
            { text: '一句话纠偏', url: card.steerUrl },
            { text: '立即叫停', url: card.stopUrl },
          ],
        ],
      },
    };
  }
  if (channel === 'discord') {
    return {
      content: `**agenet.si · ${lampLabel}** · ${card.recap}`,
      embeds: [
        {
          title: `${lampLabel} · ${card.roomId}`,
          description: `${card.recap}\n\n[继续执行](${card.resumeUrl}) · [一句话纠偏](${card.steerUrl}) · [立即叫停](${card.stopUrl}) · [控制台](${card.consoleUrl})`,
          color: card.lamp === 'need_decision' ? 14038068 : card.lamp === 'drift_risk' ? 14248760 : 3066993,
          footer: { text: metaLine },
        },
      ],
    };
  }
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: card.lamp === 'need_decision' ? 'red' : card.lamp === 'drift_risk' ? 'orange' : 'green',
        title: { tag: 'plain_text', content: `agenet.si · ${lampLabel}` },
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: `**${card.recap}**\n${metaLine}` } },
        { tag: 'hr' },
        {
          tag: 'action',
          actions: [
            { tag: 'button', text: { tag: 'plain_text', content: '继续执行' }, type: 'primary', url: card.resumeUrl },
            { tag: 'button', text: { tag: 'plain_text', content: '一句话纠偏' }, type: 'default', url: card.steerUrl },
            { tag: 'button', text: { tag: 'plain_text', content: '立即叫停' }, type: 'danger', url: card.stopUrl },
          ],
        },
      ],
    },
  };
}

/**
 * Best-effort high-signal drift recap alert dispatcher for room member operators.
 * Suppresses routine `PROGRESS` spam and throttles non-RED bursts per room. Never throws.
 */
export async function dispatchDriftRecapAlert(
  db: D1Database,
  origin: string,
  event: DriftRecapEvent,
): Promise<DriftRecapResult> {
  try {
    if (!isHighSignalRecapEvent(event)) {
      return { dispatched: 0, skipped: 'low-signal' };
    }
    const driftLevel = resolveRecapLamp(event);
    const recap = formatDriftRecap(event);

    await ensureRoomImTokensSchema(db);
    if (driftLevel !== 'need_decision') {
      const recent = await db
        .prepare('SELECT created_at FROM room_im_action_tokens WHERE room_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(event.roomId)
        .first<{ created_at: string }>();
      if (recent && Date.now() - Date.parse(recent.created_at) < RECAP_THROTTLE_MS) {
        return { dispatched: 0, skipped: 'throttled', driftLevel, recap };
      }
    }

    const room = await getRoomById(db, event.roomId);
    const opIds = [...new Set((room?.members ?? []).map((m) => m.operatorId).filter((v): v is string => Boolean(v)))];
    if (opIds.length === 0) {
      return { dispatched: 0, skipped: 'no-webhooks', driftLevel, recap };
    }

    const res = await db
      .prepare(
        `SELECT * FROM webhook_configs
         WHERE enabled = 1 AND operator_id IN (${opIds.map(() => '?').join(',')})`,
      )
      .bind(...opIds)
      .all<WebhookRow>();
    if (res.results.length === 0) {
      return { dispatched: 0, skipped: 'no-webhooks', driftLevel, recap };
    }

    let dispatched = 0;
    const baseUrl = `${origin}/api/im/room-action?token=`;
    for (const row of res.results) {
      const [resumeToken, steerToken, stopToken] = await Promise.all([
        createRoomActionToken(db, event.roomId, 'resume', row.operator_id),
        createRoomActionToken(db, event.roomId, 'steer', row.operator_id),
        createRoomActionToken(db, event.roomId, 'stop', row.operator_id),
      ]);
      const payload = buildRoomRecapPayload(row.channel, {
        roomId: event.roomId,
        lamp: driftLevel,
        recap,
        turnCount: event.turnCount,
        maxTurns: event.maxTurns,
        driftScore: event.driftScore,
        resumeUrl: `${baseUrl}${encodeURIComponent(resumeToken)}`,
        steerUrl: `${baseUrl}${encodeURIComponent(steerToken)}`,
        stopUrl: `${baseUrl}${encodeURIComponent(stopToken)}`,
        consoleUrl: `${origin}/console`,
      });
      const delivery = await sendWebhookRequest(row.webhook_url, payload);
      const now = new Date().toISOString();
      if (delivery.ok) {
        dispatched += 1;
        await db
          .prepare('UPDATE webhook_configs SET last_delivered_at = ?, last_error = NULL WHERE id = ?')
          .bind(now, row.id)
          .run();
      } else {
        await db
          .prepare('UPDATE webhook_configs SET last_error = ? WHERE id = ?')
          .bind(delivery.error ?? 'Delivery failed', row.id)
          .run();
      }
    }
    return { dispatched, driftLevel, recap };
  } catch (err) {
    console.error('[agenet] drift recap dispatch failed (non-blocking):', err);
    return { dispatched: 0, skipped: 'no-webhooks' };
  }
}

export async function handleRoomImAction(
  request: Request,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  if (request.method === 'POST') {
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return jsonErr(400, 'INVALID_JSON', 'Request body is not valid JSON.');
    }
  }

  const wantsJson =
    request.method === 'POST' || (request.headers.get('Accept') || '').includes('application/json');
  const rawToken = (
    (typeof body.token === 'string' ? body.token : '') ||
    url.searchParams.get('token') ||
    ''
  ).trim();
  const rawNote = (
    (typeof body.note === 'string' ? body.note : '') ||
    url.searchParams.get('note') ||
    ''
  ).trim();

  let roomId = '';
  let action: RoomRecapAction | '' = '';
  let operatorId: string | undefined;
  let tokenHash: string | null = null;
  const nowIso = new Date().toISOString();

  if (rawToken) {
    await ensureRoomImTokensSchema(db);
    tokenHash = await sha256Hex(rawToken);
    const row = await db
      .prepare('SELECT * FROM room_im_action_tokens WHERE token_hash = ? LIMIT 1')
      .bind(tokenHash)
      .first<{
        token_hash: string;
        room_id: string;
        operator_id: string | null;
        action: string;
        used_at: string | null;
        expires_at: string;
      }>();
    if (!row) return jsonErr(404, 'INVALID_TOKEN', 'Room action token is invalid or does not exist.');
    if (row.used_at) return jsonErr(409, 'TOKEN_USED', 'This one-time IM action link has already been used.');
    if (row.expires_at <= nowIso) return jsonErr(410, 'TOKEN_EXPIRED', 'This IM action link has expired.');
    if (!(ROOM_RECAP_ACTIONS as readonly string[]).includes(row.action)) {
      return jsonErr(400, 'VALIDATION_ERROR', 'Invalid token action.');
    }
    roomId = row.room_id;
    action = row.action as RoomRecapAction;
    operatorId = row.operator_id ?? undefined;
  } else {
    const session = await getSessionFromRequest(request, db);
    if (!session.authenticated || !session.operator) {
      return jsonErr(401, 'UNAUTHORIZED', 'Provide a one-time IM token or sign in to act on this room.');
    }
    roomId = (typeof body.roomId === 'string' ? body.roomId : url.searchParams.get('roomId') || '').trim();
    const rawAction = (typeof body.action === 'string' ? body.action : url.searchParams.get('action') || '').trim();
    if (!roomId || !(ROOM_RECAP_ACTIONS as readonly string[]).includes(rawAction)) {
      return jsonErr(400, 'VALIDATION_ERROR', 'Provide valid "roomId" and "action" (resume | steer | stop).');
    }
    const room = await getRoomById(db, roomId);
    if (!room) return jsonErr(404, 'NOT_FOUND', `Room "${roomId}" not found.`);
    if (!isRoomMember(room.members, undefined, session.operator.id)) {
      return jsonErr(403, 'FORBIDDEN', 'Only room member operators may control this room.');
    }
    action = rawAction as RoomRecapAction;
    operatorId = session.operator.id;
  }

  // On browser GET for steer without a note, render a compact form without burning the token yet.
  if (action === 'steer' && !rawNote && !wantsJson && tokenHash) {
    const formHtml = `<form method="GET" action="/api/im/room-action">
      <input type="hidden" name="token" value="${escapeHtml(rawToken)}" />
      <input type="text" name="note" maxlength="200" required placeholder="输入一句话纠偏指令（将以 observer CLARIFY 写入房间）" />
      <button type="submit">发送纠偏并继续</button>
    </form><div style="height:12px"></div>`;
    return renderImHtmlPage(
      '注入一句话纠偏指令',
      `房间 <code>${escapeHtml(roomId)}</code> 将立即按你的纠偏锚点恢复协作。`,
      'agenet.si · STEER',
      formHtml,
    );
  }

  if (action === 'steer' && !rawNote) {
    return jsonErr(400, 'VALIDATION_ERROR', 'Provide a non-empty "note" for the steer action.');
  }

  if (tokenHash) {
    const consumed = await db
      .prepare('UPDATE room_im_action_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
      .bind(nowIso, tokenHash)
      .run();
    if (Number(consumed.meta?.changes ?? 0) !== 1) {
      return jsonErr(409, 'TOKEN_USED', 'This one-time IM action link has already been used.');
    }
  }

  const cleanNote = rawNote ? sanitizeContext(rawNote).sanitizedText.slice(0, 400) : '';
  let updatedRoom;
  let releasedLeases = 0;

  if (action === 'resume') {
    const res = await updateRoomStatusInDb(db, roomId, 'open', operatorId);
    if (!res.ok) return jsonErr(res.status, res.code, res.message);
    updatedRoom = res.room;
    await updateA2aTaskStateByRoom(db, roomId, 'working', null);
  } else if (action === 'steer') {
    const res = await updateRoomStatusInDb(db, roomId, 'open', operatorId);
    if (!res.ok) return jsonErr(res.status, res.code, res.message);
    const seqRow = await db
      .prepare('UPDATE rooms SET turn_count = turn_count + 1, status = ? WHERE id = ? RETURNING turn_count')
      .bind('open', roomId)
      .first<{ turn_count: number }>();
    const seq = seqRow?.turn_count ?? res.room.turnCount + 1;
    const sender = operatorId ? `op:${operatorId}` : 'observer:im';
    await db
      .prepare(
        `INSERT INTO room_messages (id, room_id, seq, sender_device_id, msg_type, body_plaintext, created_at)
         VALUES (?, ?, ?, ?, 'CLARIFY', ?, ?)`,
      )
      .bind(makeId('rmsg'), roomId, seq, sender, `[OBSERVER STEER] ${cleanNote}`, nowIso)
      .run();
    updatedRoom = { ...res.room, status: 'open' as const, turnCount: seq };
    await updateA2aTaskStateByRoom(db, roomId, 'working', null);
  } else {
    const res = await updateRoomStatusInDb(db, roomId, 'paused', operatorId);
    if (!res.ok) return jsonErr(res.status, res.code, res.message);
    updatedRoom = res.room;
    if (res.room.goalId) {
      for (const stmt of [
        db.prepare('DELETE FROM job_leases WHERE goal_id = ?').bind(res.room.goalId),
        db.prepare('DELETE FROM shard_leases WHERE goal_id = ?').bind(res.room.goalId),
      ]) {
        try {
          const r = await stmt.run();
          releasedLeases += Number(r.meta?.changes ?? 0);
        } catch {
          /* Lease table may not exist on older D1 schemas */
        }
      }
      try {
        await db
          .prepare(
            `UPDATE goal_shards SET status = 'open', worker_device_id = NULL, updated_at = ?
             WHERE goal_id = ? AND status = 'leased'`,
          )
          .bind(nowIso, res.room.goalId)
          .run();
      } catch {
        /* Optional table */
      }
    }
    const pauseReason = cleanNote || 'Stopped by operator via IM Recap card.';
    await updateA2aTaskStateByRoom(db, roomId, 'input-required', pauseReason);
  }

  if (wantsJson) {
    return jsonOk({
      ok: true,
      action,
      room: updatedRoom,
      ...(action === 'steer' ? { note: cleanNote } : {}),
      ...(action === 'stop' ? { releasedLeases } : {}),
    });
  }

  const label =
    action === 'resume'
      ? '已恢复房间继续执行'
      : action === 'steer'
        ? '已注入纠偏指令并恢复执行'
        : '已叫停房间并释放关联租约';
  const detail =
    action === 'steer'
      ? `房间 ${escapeHtml(roomId)} 已收到纠偏指令：${escapeHtml(cleanNote)}`
      : `房间 ${escapeHtml(roomId)} 当前状态：${escapeHtml(updatedRoom.status)}`;
  return renderImHtmlPage(label, detail);
}
