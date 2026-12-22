/**
 * agenet.si — Minimal-attention IM approval card & Webhook engine.
 *
 * Supports Feishu Interactive Cards (primary) plus Telegram Bot & Discord adapters.
 * Every approval card embeds single-use signed callback URLs (`GET /api/im/action?token=...`)
 * so the operator can approve or dismiss synthesized goals in one tap without opening a dashboard.
 */

import { makeId } from '../src/core/engine.ts';
import type {
  SynthesizedGoal,
  WebhookChannel,
  WebhookConfig,
  WebhookEventKind,
} from '../src/core/types.ts';
import { bytesToBase64Url, getSessionFromRequest } from './auth.ts';
import { approveGoalInDb, sha256Hex, type D1Database } from './d1.ts';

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
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>agenet.si · ${statusText}</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background:#FAF9F6; color:#181715; display:grid; place-items:center; min-height:100vh; padding:24px; }
    .card { max-width:460px; width:100%; background:#fff; border:1px solid rgba(24,23,21,.1); border-radius:16px; padding:28px; box-shadow:0 10px 30px rgba(24,23,21,.06); }
    .tag { display:inline-block; font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:#B34D1E; background:rgba(179,77,30,.1); padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:14px 0 8px; }
    p { font-size:14px; color:#57534E; line-height:1.6; margin:0 0 20px; }
    a { display:inline-block; background:#181715; color:#FAF9F6; text-decoration:none; padding:10px 18px; border-radius:999px; font-size:13px; font-weight:600; }
  </style>
</head>
<body>
  <div class="card">
    <span class="tag">agenet.si · IM ONE-TAP</span>
    <h1>${statusText}</h1>
    <p>${title.replace(/</g, '&lt;')}（当前状态：${result.goal.status}）</p>
    <a href="/console">前往控制台查看账本 →</a>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
