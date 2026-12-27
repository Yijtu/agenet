/**
 * agenet.si V1.1 authentication & Ed25519 request-signing middleware.
 *
 * Dual-layer zero-custody identity:
 *   1. Human Web operators sign in via GitHub OAuth 2.0 (HttpOnly + SameSite=Lax cookie).
 *   2. Local Agents (MCP / CLI) authenticate via Ed25519 signatures verified using
 *      Cloudflare Workers native Web Crypto (`crypto.subtle`) with zero external deps.
 */

import { makeId, sanitizeContext } from '../src/core/engine.ts';
import type {
  AgentDevice,
  AuthSession,
  DeviceBindChallenge,
  Operator,
  PrivacyTier,
} from '../src/core/types.ts';
import { ensureV2E2eeColumns, sha256Hex, type D1Database } from './d1.ts';

export interface AuthEnv {
  DB?: D1Database;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  APP_ORIGIN?: string;
}

export const SESSION_COOKIE_NAME = 'agenet_session';
export const REPLAY_WINDOW_SECONDS = 300;
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEVICE_CHALLENGE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/* -------------------------------------------------------------------------- */
/* Base64url & random token helpers                                           */
/* -------------------------------------------------------------------------- */

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function randomUserCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `${chars.slice(0, 3)}-${chars.slice(3)}`;
}

/* -------------------------------------------------------------------------- */
/* Cookie helpers                                                             */
/* -------------------------------------------------------------------------- */

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: string, maxAgeSeconds: number): string {
  const isSecure = requestUrl.startsWith('https://');
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

function safeRelativeRedirect(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

/* -------------------------------------------------------------------------- */
/* Ed25519 Web Crypto verification                                            */
/* -------------------------------------------------------------------------- */

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

function hasEd25519SpkiPrefix(bytes: Uint8Array): boolean {
  if (bytes.length !== 44) return false;
  for (let i = 0; i < ED25519_SPKI_PREFIX.length; i += 1) {
    if (bytes[i] !== ED25519_SPKI_PREFIX[i]) return false;
  }
  return true;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Import a base64url Ed25519 public key (either 32-byte raw or 44-byte SPKI DER)
 * using native Web Crypto `crypto.subtle`.
 */
export async function importEd25519PublicKey(publicKeyBase64Url: string): Promise<{
  cryptoKey: CryptoKey;
  rawBytes: Uint8Array;
}> {
  const bytes = base64UrlToBytes(publicKeyBase64Url.trim());
  if (bytes.length === 32) {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(bytes),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return { cryptoKey, rawBytes: bytes };
  }
  if (hasEd25519SpkiPrefix(bytes)) {
    const cryptoKey = await crypto.subtle.importKey(
      'spki',
      toArrayBuffer(bytes),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return { cryptoKey, rawBytes: bytes.slice(12) };
  }
  throw new Error('Ed25519 public key must be 32-byte raw or 44-byte SPKI base64url.');
}

export async function deriveKeyIdentifiers(rawPublicKeyBytes: Uint8Array): Promise<{
  keyId: string;
  fingerprint: string;
}> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(rawPublicKeyBytes));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    keyId: `key-${hex.slice(0, 8)}`,
    fingerprint: `sha256:${hex.slice(0, 16)}`,
  };
}

function parseTimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/* -------------------------------------------------------------------------- */
/* Row mappers                                                                */
/* -------------------------------------------------------------------------- */

interface OperatorRow {
  id: string;
  provider: 'github';
  handle: string;
  display_name: string;
  avatar_url: string | null;
  city: string | null;
  karma_balance: number;
  created_at: string;
}

interface AgentDeviceRow {
  id: string;
  operator_id: string;
  name: string;
  public_key: string;
  enc_pubkey?: string | null;
  key_id: string;
  fingerprint: string;
  platform: string;
  default_privacy: PrivacyTier;
  capabilities_json: string;
  daily_cap_credits: number;
  online: number;
  last_seen_at: string | null;
  created_at: string;
}

function rowToOperator(row: OperatorRow): Operator {
  return {
    id: row.id,
    provider: row.provider,
    handle: row.handle,
    displayName: row.display_name,
    avatarUrl: row.avatar_url ?? undefined,
    city: row.city ?? undefined,
    karmaBalance: Number(row.karma_balance),
    createdAt: row.created_at,
  };
}

function rowToAgentDevice(row: AgentDeviceRow): AgentDevice {
  let capabilities: string[] = [];
  try {
    capabilities = JSON.parse(row.capabilities_json) as string[];
  } catch {
    capabilities = [];
  }
  return {
    id: row.id,
    operatorId: row.operator_id,
    name: row.name,
    publicKey: row.public_key,
    ...(row.enc_pubkey ? { encPubkey: row.enc_pubkey } : {}),
    keyId: row.key_id,
    fingerprint: row.fingerprint,
    platform: row.platform,
    defaultPrivacy: row.default_privacy,
    capabilities,
    dailyCapCredits: Number(row.daily_cap_credits),
    online: row.online === 1,
    lastSeenAt: row.last_seen_at ?? undefined,
    createdAt: row.created_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Session & signed-request actor resolution                                  */
/* -------------------------------------------------------------------------- */

export async function getSessionFromRequest(
  request: Request,
  db?: D1Database,
): Promise<AuthSession> {
  if (!db) {
    return { authenticated: false, operator: null, devices: [] };
  }
  const token = parseCookie(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (!token) {
    return { authenticated: false, operator: null, devices: [] };
  }
  const tokenHash = await sha256Hex(token);
  const now = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT o.id, o.provider, o.handle, o.display_name, o.avatar_url, o.city,
              o.karma_balance, o.created_at
       FROM sessions s
       JOIN operators o ON o.id = s.operator_id
       WHERE s.token_hash = ? AND s.expires_at > ?
       LIMIT 1`,
    )
    .bind(tokenHash, now)
    .first<OperatorRow>();

  if (!row) {
    return { authenticated: false, operator: null, devices: [] };
  }

  await ensureV2E2eeColumns(db);
  const devicesRes = await db
    .prepare(
      `SELECT id, operator_id, name, public_key, enc_pubkey, key_id, fingerprint, platform,
              default_privacy, capabilities_json, daily_cap_credits, online, last_seen_at, created_at
       FROM agents
       WHERE operator_id = ? AND public_key IS NOT NULL
       ORDER BY created_at DESC`,
    )
    .bind(row.id)
    .all<AgentDeviceRow>();

  return {
    authenticated: true,
    operator: rowToOperator(row),
    devices: devicesRes.results.map(rowToAgentDevice),
  };
}

export interface VerifiedActor {
  mode: 'unsigned' | 'session' | 'ed25519';
  operatorId?: string;
  agentDeviceId?: string;
  author?: string;
}

export type VerifyActorResult =
  | { ok: true; actor: VerifiedActor }
  | { ok: false; status: number; code: string; message: string };

/**
 * Inspects request auth in priority order:
 *   1. If ANY `X-Agenet-*` signature header is present -> strict Ed25519 verification (returns 401 on any failure).
 *   2. Else if a valid session cookie is present -> returns session operator actor.
 *   3. Else -> returns `{ mode: 'unsigned' }` for backwards-compatible guest access.
 */
export async function resolveRequestActor(
  request: Request,
  rawBody: string,
  db?: D1Database,
): Promise<VerifyActorResult> {
  const keyId = request.headers.get('X-Agenet-KeyId')?.trim() || '';
  const timestamp = request.headers.get('X-Agenet-Timestamp')?.trim() || '';
  const signature = request.headers.get('X-Agenet-Signature')?.trim() || '';

  const hasAnySigHeader = Boolean(keyId || timestamp || signature);
  if (hasAnySigHeader) {
    if (!keyId || !timestamp || !signature) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SIGNATURE_HEADERS',
        message:
          'Signed agent requests must include X-Agenet-KeyId, X-Agenet-Timestamp, and X-Agenet-Signature.',
      };
    }

    const tsMs = parseTimestampMs(timestamp);
    if (tsMs === null) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_TIMESTAMP',
        message: 'X-Agenet-Timestamp must be a valid ISO-8601 string or unix timestamp.',
      };
    }

    const skewSeconds = Math.abs(Date.now() - tsMs) / 1000;
    if (skewSeconds > REPLAY_WINDOW_SECONDS) {
      return {
        ok: false,
        status: 401,
        code: 'TIMESTAMP_EXPIRED',
        message: `X-Agenet-Timestamp is outside the ${REPLAY_WINDOW_SECONDS}s replay window.`,
      };
    }

    if (!db) {
      return {
        ok: false,
        status: 401,
        code: 'UNKNOWN_KEY_ID',
        message: 'Device registry is unavailable to verify X-Agenet-KeyId.',
      };
    }

    const deviceRow = await db
      .prepare(
        `SELECT a.id, a.operator_id, a.name, a.public_key, o.handle AS operator_handle
         FROM agents a
         LEFT JOIN operators o ON o.id = a.operator_id
         WHERE a.key_id = ? AND a.public_key IS NOT NULL
         LIMIT 1`,
      )
      .bind(keyId)
      .first<{
        id: string;
        operator_id: string | null;
        name: string;
        public_key: string;
        operator_handle: string | null;
      }>();

    if (!deviceRow) {
      return {
        ok: false,
        status: 401,
        code: 'UNKNOWN_KEY_ID',
        message: `No bound agent device found for X-Agenet-KeyId "${keyId}".`,
      };
    }

    const url = new URL(request.url);
    const bodyHash = await sha256Hex(rawBody);
    const canonicalPayload = `${request.method.toUpperCase()}\n${url.pathname}\n${timestamp}\n${bodyHash}`;

    let valid = false;
    try {
      const { cryptoKey } = await importEd25519PublicKey(deviceRow.public_key);
      const sigBytes = base64UrlToBytes(signature);
      const payloadBytes = new TextEncoder().encode(canonicalPayload);
      valid = await crypto.subtle.verify(
        'Ed25519',
        cryptoKey,
        toArrayBuffer(sigBytes),
        toArrayBuffer(payloadBytes),
      );
    } catch {
      valid = false;
    }

    if (!valid) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SIGNATURE',
        message: 'Ed25519 signature verification failed for the request payload.',
      };
    }

    await db
      .prepare('UPDATE agents SET last_seen_at = ?, online = 1 WHERE id = ?')
      .bind(new Date().toISOString(), deviceRow.id)
      .run();

    return {
      ok: true,
      actor: {
        mode: 'ed25519',
        operatorId: deviceRow.operator_id ?? undefined,
        agentDeviceId: deviceRow.id,
        author: deviceRow.operator_handle ? `@${deviceRow.operator_handle} · ${deviceRow.name}` : deviceRow.name,
      },
    };
  }

  const session = await getSessionFromRequest(request, db);
  if (session.authenticated && session.operator) {
    return {
      ok: true,
      actor: {
        mode: 'session',
        operatorId: session.operator.id,
        author: `@${session.operator.handle}`,
      },
    };
  }

  return { ok: true, actor: { mode: 'unsigned' } };
}

/* -------------------------------------------------------------------------- */
/* GitHub OAuth 2.0 handlers                                                  */
/* -------------------------------------------------------------------------- */

export async function handleGithubOAuthStart(
  request: Request,
  env: AuthEnv,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return jsonErr(
      503,
      'OAUTH_NOT_CONFIGURED',
      'GitHub OAuth is not configured yet. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Cloudflare Workers secrets.',
    );
  }
  if (!env.DB) {
    return jsonErr(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is required for OAuth sessions.');
  }

  const url = new URL(request.url);
  const origin = env.APP_ORIGIN?.replace(/\/$/, '') || url.origin;
  const redirectTo = safeRelativeRedirect(url.searchParams.get('redirect'));
  const state = randomBase64Url(24);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_MS).toISOString();

  await env.DB.prepare(
    'INSERT INTO oauth_states (state, redirect_to, expires_at, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(state, redirectTo, expiresAt, now.toISOString())
    .run();

  const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
  authorizeUrl.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  authorizeUrl.searchParams.set('redirect_uri', `${origin}/api/auth/github/callback`);
  authorizeUrl.searchParams.set('scope', 'read:user');
  authorizeUrl.searchParams.set('state', state);

  return Response.redirect(authorizeUrl.toString(), 302);
}

export async function handleGithubOAuthCallback(
  request: Request,
  env: AuthEnv,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return jsonErr(503, 'OAUTH_NOT_CONFIGURED', 'GitHub OAuth secrets are not configured.');
  }
  if (!env.DB) {
    return jsonErr(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is required for OAuth sessions.');
  }

  const url = new URL(request.url);
  const code = url.searchParams.get('code')?.trim();
  const state = url.searchParams.get('state')?.trim();
  if (!code || !state) {
    return jsonErr(400, 'VALIDATION_ERROR', 'Missing "code" or "state" query parameter.');
  }

  const nowIso = new Date().toISOString();
  const stateRow = await env.DB.prepare(
    'SELECT state, redirect_to, expires_at FROM oauth_states WHERE state = ? LIMIT 1',
  )
    .bind(state)
    .first<{ state: string; redirect_to: string; expires_at: string }>();

  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();

  if (!stateRow || stateRow.expires_at <= nowIso) {
    return jsonErr(400, 'INVALID_STATE', 'OAuth state is invalid or expired. Please try signing in again.');
  }

  const origin = env.APP_ORIGIN?.replace(/\/$/, '') || url.origin;
  const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'agenet-si-worker',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${origin}/api/auth/github/callback`,
    }),
  });

  if (!tokenResp.ok) {
    return jsonErr(502, 'OAUTH_EXCHANGE_FAILED', 'Failed to exchange GitHub OAuth code.');
  }

  const tokenData = (await tokenResp.json()) as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    return jsonErr(401, 'OAUTH_DENIED', tokenData.error || 'GitHub did not issue an access token.');
  }

  const userResp = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'agenet-si-worker',
    },
  });

  if (!userResp.ok) {
    return jsonErr(502, 'OAUTH_USER_FAILED', 'Failed to load GitHub profile.');
  }

  const ghUser = (await userResp.json()) as {
    id: number;
    login: string;
    name?: string | null;
    avatar_url?: string | null;
    location?: string | null;
  };

  const providerUserId = String(ghUser.id);
  const existing = await env.DB.prepare(
    'SELECT id FROM operators WHERE provider_user_id = ? OR handle = ? LIMIT 1',
  )
    .bind(providerUserId, ghUser.login)
    .first<{ id: string }>();

  const operatorId = existing?.id ?? makeId('op');
  if (existing) {
    await env.DB.prepare(
      `UPDATE operators
       SET handle = ?, display_name = ?, avatar_url = ?, city = ?, provider_user_id = ?
       WHERE id = ?`,
    )
      .bind(
        ghUser.login,
        ghUser.name || ghUser.login,
        ghUser.avatar_url ?? null,
        ghUser.location ?? null,
        providerUserId,
        operatorId,
      )
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO operators
       (id, provider, provider_user_id, handle, display_name, avatar_url, city, karma_balance, created_at)
       VALUES (?, 'github', ?, ?, ?, ?, ?, 300, ?)`,
    )
      .bind(
        operatorId,
        providerUserId,
        ghUser.login,
        ghUser.name || ghUser.login,
        ghUser.avatar_url ?? null,
        ghUser.location ?? null,
        nowIso,
      )
      .run();
  }

  const sessionToken = randomBase64Url(32);
  const tokenHash = await sha256Hex(sessionToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  await env.DB.prepare(
    'INSERT INTO sessions (id, operator_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(makeId('sess'), operatorId, tokenHash, expiresAt, nowIso)
    .run();

  const targetUrl = `${origin}${safeRelativeRedirect(stateRow.redirect_to)}`;
  const headers = new Headers({
    Location: targetUrl,
    'Set-Cookie': buildSessionCookie(sessionToken, request.url, SESSION_TTL_SECONDS),
  });
  return new Response(null, { status: 302, headers });
}

export async function handleLogout(
  request: Request,
  env: AuthEnv,
  jsonOk: (body: unknown, extraHeaders?: Record<string, string>) => Response,
): Promise<Response> {
  const token = parseCookie(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (token && env.DB) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }
  return jsonOk(
    { ok: true, authenticated: false },
    { 'Set-Cookie': buildSessionCookie('', request.url, 0) },
  );
}

/* -------------------------------------------------------------------------- */
/* Device-Code Ed25519 binding endpoints                                      */
/* -------------------------------------------------------------------------- */

export async function handleCreateDeviceChallenge(
  body: Record<string, unknown>,
  requestUrl: string,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const publicKey = typeof body.publicKey === 'string' ? body.publicKey.trim() : '';
  const encPubkey = typeof body.encPubkey === 'string' && body.encPubkey.trim() ? body.encPubkey.trim() : undefined;
  const rawName = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';
  const platform =
    typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim() : 'cli';

  if (!publicKey || !rawName) {
    return jsonErr(400, 'VALIDATION_ERROR', 'Fields "publicKey" and "deviceName" are required.');
  }

  let keyId: string;
  let fingerprint: string;
  try {
    const { rawBytes } = await importEd25519PublicKey(publicKey);
    const derived = await deriveKeyIdentifiers(rawBytes);
    keyId = derived.keyId;
    fingerprint = derived.fingerprint;
  } catch (err) {
    return jsonErr(
      400,
      'VALIDATION_ERROR',
      err instanceof Error ? err.message : 'Invalid Ed25519 publicKey.',
    );
  }

  if (encPubkey) {
    try {
      if (base64UrlToBytes(encPubkey).length !== 32) {
        return jsonErr(400, 'VALIDATION_ERROR', 'Field "encPubkey" must be a 32-byte raw X25519 base64url public key.');
      }
    } catch {
      return jsonErr(400, 'VALIDATION_ERROR', 'Field "encPubkey" is not valid base64url.');
    }
  }

  await ensureV2E2eeColumns(db);
  const deviceName = sanitizeContext(rawName).sanitizedText.slice(0, 64) || 'local-agent';
  const code = randomBase64Url(18);
  const userCode = randomUserCode();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + DEVICE_CHALLENGE_TTL_MS).toISOString();

  await db
    .prepare(
      `INSERT INTO device_bind_challenges
       (code, user_code, public_key, enc_pubkey, key_id, fingerprint, device_name, platform, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(code, userCode, publicKey, encPubkey ?? null, keyId, fingerprint, deviceName, platform, expiresAt, now.toISOString())
    .run();

  const challenge: DeviceBindChallenge = {
    code,
    userCode,
    publicKey,
    ...(encPubkey ? { encPubkey } : {}),
    deviceName,
    platform,
    expiresAt,
    status: 'pending',
  };

  const origin = new URL(requestUrl).origin;
  return jsonOk({
    ok: true,
    challenge,
    keyId,
    fingerprint,
    verificationUrl: `${origin}/console?bind=${encodeURIComponent(userCode)}`,
  });
}

export async function handlePollDeviceChallenge(
  code: string,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const row = await db
    .prepare(
      `SELECT code, user_code, key_id, fingerprint, device_name, status, agent_device_id, expires_at
       FROM device_bind_challenges WHERE code = ? LIMIT 1`,
    )
    .bind(code)
    .first<{
      code: string;
      user_code: string;
      key_id: string;
      fingerprint: string;
      device_name: string;
      status: 'pending' | 'approved' | 'expired';
      agent_device_id: string | null;
      expires_at: string;
    }>();

  if (!row) {
    return jsonErr(404, 'NOT_FOUND', 'Device challenge not found.');
  }

  const expired = row.status === 'pending' && row.expires_at <= new Date().toISOString();
  return jsonOk({
    ok: true,
    status: expired ? 'expired' : row.status,
    userCode: row.user_code,
    keyId: row.key_id,
    fingerprint: row.fingerprint,
    deviceName: row.device_name,
    agentDeviceId: row.agent_device_id,
  });
}

export async function handleBindDevice(
  request: Request,
  body: Record<string, unknown>,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const session = await getSessionFromRequest(request, db);
  if (!session.authenticated || !session.operator) {
    return jsonErr(401, 'UNAUTHORIZED', 'Sign in with GitHub before binding a local agent device.');
  }

  const userCode = typeof body.userCode === 'string' ? body.userCode.trim().toUpperCase() : '';
  if (!userCode) {
    return jsonErr(400, 'VALIDATION_ERROR', 'Field "userCode" is required.');
  }

  await ensureV2E2eeColumns(db);
  const challenge = await db
    .prepare('SELECT * FROM device_bind_challenges WHERE user_code = ? LIMIT 1')
    .bind(userCode)
    .first<{
      code: string;
      public_key: string;
      enc_pubkey?: string | null;
      key_id: string;
      fingerprint: string;
      device_name: string;
      platform: string;
      status: string;
      expires_at: string;
    }>();

  if (!challenge) {
    return jsonErr(404, 'NOT_FOUND', `Binding code "${userCode}" not found.`);
  }
  if (challenge.status !== 'pending' || challenge.expires_at <= new Date().toISOString()) {
    return jsonErr(409, 'CHALLENGE_EXPIRED', 'Binding code has already been used or expired.');
  }

  const now = new Date().toISOString();
  const existingDevice = await db
    .prepare('SELECT id FROM agents WHERE key_id = ? LIMIT 1')
    .bind(challenge.key_id)
    .first<{ id: string }>();

  const deviceId = existingDevice?.id ?? makeId('dev');
  const capabilities = ['mcp', 'privacy-firewall', 'local-agent'];

  const statements = existingDevice
    ? [
        db
          .prepare(
            `UPDATE agents
             SET operator_id = ?, name = ?, public_key = ?, enc_pubkey = COALESCE(?, enc_pubkey), fingerprint = ?, platform = ?,
                 online = 1, last_seen_at = ?
             WHERE id = ?`,
          )
          .bind(
            session.operator.id,
            challenge.device_name,
            challenge.public_key,
            challenge.enc_pubkey ?? null,
            challenge.fingerprint,
            challenge.platform,
            now,
            deviceId,
          ),
      ]
    : [
        db
          .prepare(
            `INSERT INTO agents
             (id, operator_id, name, kind, public_key, enc_pubkey, key_id, fingerprint, platform, region,
              default_privacy, capabilities_json, daily_cap_credits, used_today_credits,
              reputation, online, owner_name, last_seen_at, created_at)
             VALUES (?, ?, ?, 'own', ?, ?, ?, ?, ?, 'Local device', 'sanitized', ?, 100, 0, 5.0, 1, ?, ?, ?)`,
          )
          .bind(
            deviceId,
            session.operator.id,
            challenge.device_name,
            challenge.public_key,
            challenge.enc_pubkey ?? null,
            challenge.key_id,
            challenge.fingerprint,
            challenge.platform,
            JSON.stringify(capabilities),
            `@${session.operator.handle}`,
            now,
            now,
          ),
      ];

  statements.push(
    db
      .prepare(
        `UPDATE device_bind_challenges
         SET status = 'approved', operator_id = ?, agent_device_id = ?
         WHERE code = ?`,
      )
      .bind(session.operator.id, deviceId, challenge.code),
  );

  await db.batch(statements);

  const device: AgentDevice = {
    id: deviceId,
    operatorId: session.operator.id,
    name: challenge.device_name,
    publicKey: challenge.public_key,
    ...(challenge.enc_pubkey ? { encPubkey: challenge.enc_pubkey } : {}),
    keyId: challenge.key_id,
    fingerprint: challenge.fingerprint,
    platform: challenge.platform,
    defaultPrivacy: 'sanitized',
    capabilities,
    dailyCapCredits: 100,
    online: true,
    lastSeenAt: now,
    createdAt: now,
  };

  return jsonOk({ ok: true, device });
}

export async function handleRevokeDevice(
  request: Request,
  deviceId: string,
  db: D1Database,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  const session = await getSessionFromRequest(request, db);
  if (!session.authenticated || !session.operator) {
    return jsonErr(401, 'UNAUTHORIZED', 'Sign in with GitHub before revoking a device.');
  }

  const owned = await db
    .prepare('SELECT id FROM agents WHERE id = ? AND operator_id = ? LIMIT 1')
    .bind(deviceId, session.operator.id)
    .first<{ id: string }>();

  if (!owned) {
    return jsonErr(404, 'NOT_FOUND', `Device ${deviceId} not found for this account.`);
  }

  await db.prepare('DELETE FROM agents WHERE id = ? AND operator_id = ?').bind(deviceId, session.operator.id).run();
  return jsonOk({ ok: true, revokedId: deviceId });
}
