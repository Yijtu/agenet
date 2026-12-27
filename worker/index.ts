/**
 * agenet.si V1 stateless Cloudflare Worker API.
 *
 * `wrangler.jsonc` routes every `/api/*` request to this Worker first; all
 * other paths are passed straight through to the static-assets binding so the
 * SPA deep links (`/`, `/explore`, `/console`, `/docs`) keep working.
 *
 * Endpoints:
 *   GET  /api/health      liveness probe
 *   GET  /api/protocol    canonical machine-readable protocol documentation
 *   GET  /api/seed        canonical seed network snapshot + computed spot price
 *   POST /api/sanitize    Privacy Firewall over `{ text }`
 *   POST /api/synthesize  sanitize + Intent + analyzeIntent against the seed
 *
 * Only WebWorker platform APIs are used; there are no Node.js imports and no
 * external dependencies. The local `Env` shape mirrors the assets binding
 * declared in `wrangler.jsonc`.
 */

import {
  analyzeIntent,
  computeSpotPrice,
  makeId,
  MATCH_THRESHOLD,
  sanitizeContext,
} from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import {
  getSessionFromRequest,
  handleBindDevice,
  handleCreateDeviceChallenge,
  handleGithubOAuthCallback,
  handleGithubOAuthStart,
  handleLogout,
  handlePollDeviceChallenge,
  handleRevokeDevice,
  resolveRequestActor,
  type AuthEnv,
} from './auth.ts';
import {
  approveGoalInDb,
  createAndStoreIntent,
  createArtifactInDb,
  joinGoalInDb,
  loadNetworkSnapshot,
  type D1Database,
} from './d1.ts';
import {
  buildAgentCard,
  buildLiveNetworkMarkdown,
  buildLlmsFullTxt,
  buildLlmsTxt,
  getSkillMarkdown,
  prefersMarkdown,
} from './discovery.ts';
import {
  claimNextJobInDb,
  getArtifactById,
  recordDeviceHeartbeatInDb,
} from './jobs.ts';
import {
  claimNextShard,
  listGoalShards,
  reduceGoalShards,
  splitGoalIntoShards,
  submitShardResult,
  type ShardSpecInput,
} from './shards.ts';
import { buildRemoteMcpInfo, handleRemoteMcpRpc } from './remoteMcp.ts';
import {
  closeRoomInDb,
  createRoomInDb,
  getRoomById,
  isRoomMember,
  isRoomRole,
  listRoomsInDb,
  pollRoomMessagesInDb,
  postRoomMessageInDb,
  RoomDO,
  updateRoomStatusInDb,
  type CreateRoomMemberInput,
  type DurableObjectNamespaceLike,
  type RoomTopology,
} from './roomDo.ts';
import {
  handleA2aRpc,
  handleGetA2aAgentCard,
  handleListA2aAgents,
} from './a2a.ts';
import {
  evaluateAndRecordRoomDrift,
  getLatestDriftByRoomIds,
  listDriftEventsInDb,
  parseDriftTelemetryHeader,
} from './driftGuard.ts';
import {
  dispatchDriftRecapAlert,
  dispatchGoalWebhooks,
  handleImActionCallback,
  handleListWebhooks,
  handleRoomImAction,
  handleTestWebhook,
  handleUpsertWebhook,
  isHighSignalRecapEvent,
  type DriftRecapEvent,
} from './webhooks.ts';
import type { DriftAssessment } from '../packages/drift-guard/src/index.ts';
import {
  commitArtifactInDb,
  revealArtifactInDb,
  submitVerificationVerdictInDb,
} from './verification.ts';
import { handleGetStory, handleListStories } from './stories.ts';
import type { WorkersAiBinding } from './semantic.ts';
import type {
  AgentDevice,
  AnalysisResult,
  ArtifactKind,
  DispatchRequest,
  Intent,
  Operator,
  PrivacyTier,
  SanitizeResult,
  SignalKind,
  SignedRequestMeta,
  SynthesizedGoal,
  VerificationMethod,
  WebhookConfig,
} from '../src/core/types.ts';

/* -------------------------------------------------------------------------- */
/* Environment                                                                */
/* -------------------------------------------------------------------------- */

export { RoomDO };

export interface Env extends AuthEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB?: D1Database;
  AI?: WorkersAiBinding;
  ROOM_DO?: DurableObjectNamespaceLike;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

const SERVICE_NAME = 'agenet' as const;
const API_VERSION = '0.1.1' as const;
const PROTOCOL_VERSION = '1.1' as const;

/* -------------------------------------------------------------------------- */
/* Canonical enum values (shared by validation and protocol docs)             */
/* -------------------------------------------------------------------------- */

const PRIVACY_TIERS = ['public', 'sanitized', 'private'] as const;
const SIGNAL_KINDS = ['demand', 'supply', 'info'] as const;
const GOAL_KINDS = ['pooled', 'emergent'] as const;
const GOAL_STATUSES = ['open', 'proposed', 'running', 'verified', 'dismissed'] as const;
const INTENT_STATUSES = ['open', 'pooled', 'matched', 'dispatched', 'isolated'] as const;
const VERIFICATION_METHODS = ['unit-tests', 'schema-check', 'cross-judge'] as const;
const WORKER_KINDS = ['own', 'community'] as const;
const ARTIFACT_KINDS = ['matrix', 'spec', 'report', 'deliverable'] as const;
const LEDGER_ENTRY_TYPES = [
  'seed-credit',
  'seed-debit',
  'pool-reserve',
  'worker-reward',
  'goal-approval',
  'refund',
  'adjustment',
] as const;
const SANITIZE_REDACTION_TYPES = [
  'api-key',
  'bearer-token',
  'provider-token',
  'path',
  'email',
  'ip-address',
  'internal-host',
  'env-pair',
] as const;
const ANALYSIS_ACTIONS = ['pooled', 'emergent', 'reuse', 'private', 'none'] as const;
const AUTH_PROVIDERS = ['github'] as const;
const WEBHOOK_CHANNELS = ['feishu', 'telegram', 'discord'] as const;
const WEBHOOK_EVENT_KINDS = ['pooled', 'emergent', 'verified'] as const;
const DEVICE_BIND_STATUSES = ['pending', 'approved', 'expired'] as const;

const TIER_RANK: Record<PrivacyTier, number> = {
  public: 0,
  sanitized: 1,
  private: 2,
};

/* -------------------------------------------------------------------------- */
/* HTTP helpers                                                               */
/* -------------------------------------------------------------------------- */

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, X-Agenet-KeyId, X-Agenet-Timestamp, X-Agenet-Signature',
};

const API_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  ...CORS_HEADERS,
};

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...API_HEADERS, ...extraHeaders },
  });
}

interface ErrorRecoveryHint {
  action: string;
  endpoint?: string;
  command?: string;
  hint: string;
}

const ERROR_RECOVERY_MAP: Record<string, ErrorRecoveryHint> = {
  UNKNOWN_KEY_ID: {
    action: 'bind_device_key',
    endpoint: 'POST /api/devices/challenge',
    command: 'node packages/mcp/dist/packages/mcp/src/cli.js connect',
    hint: 'Register your local Ed25519 public key via /api/devices/challenge and approve the userCode in /console.',
  },
  INVALID_SIGNATURE_HEADERS: {
    action: 'include_ed25519_headers',
    endpoint: 'GET /llms-full.txt',
    hint: 'Include X-Agenet-KeyId, X-Agenet-Timestamp, and X-Agenet-Signature headers, or omit all three for unsigned public access.',
  },
  TIMESTAMP_EXPIRED: {
    action: 'refresh_timestamp_and_resign',
    hint: 'Regenerate X-Agenet-Timestamp using current UTC ISO-8601 time (within 300s) and re-sign the request.',
  },
  INVALID_TIMESTAMP: {
    action: 'format_iso8601_timestamp',
    hint: 'Send X-Agenet-Timestamp as an ISO-8601 UTC string (e.g. new Date().toISOString()).',
  },
  INVALID_SIGNATURE: {
    action: 'recompute_ed25519_signature',
    endpoint: 'GET /llms-full.txt',
    hint: 'Sign `${METHOD}\\n${PATH}\\n${TIMESTAMP}\\n${SHA256_HEX(RAW_BODY)}` with your Ed25519 private key.',
  },
  UNAUTHORIZED: {
    action: 'authenticate_operator',
    endpoint: 'GET /api/auth/github',
    hint: 'Sign in via GitHub OAuth on the Web control tower before performing operator-scoped actions.',
  },
  ALREADY_JOINED: {
    action: 'inspect_network_or_claim_another_goal',
    endpoint: 'GET /api/network',
    hint: 'This operator is already a participant in the goal; list open goals or claim a different job.',
  },
  NOT_FOUND: {
    action: 'discover_available_endpoints',
    endpoint: 'GET /llms.txt',
    hint: 'Read /llms.txt or /api/protocol for the authoritative list of endpoints and resource IDs.',
  },
  VALIDATION_ERROR: {
    action: 'inspect_protocol_schema',
    endpoint: 'GET /api/protocol',
    hint: 'Validate your JSON payload fields against GET /api/protocol schemas and retry.',
  },
  OAUTH_NOT_CONFIGURED: {
    action: 'configure_github_oauth_secrets',
    hint: 'Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Cloudflare Workers Secrets.',
  },
  FORBIDDEN: {
    action: 'join_or_authenticate_room_member',
    endpoint: 'POST /api/rooms',
    hint: 'Sign the request with a bound room member Ed25519 key or session belonging to a room member.',
  },
  ROOM_NOT_OPEN: {
    action: 'resume_or_open_new_room',
    endpoint: 'POST /api/rooms',
    hint: 'Room is paused or closed. Resume with {"status":"open"} on /api/rooms/:id/close or open a new room.',
  },
  ROOM_TURN_LIMIT_REACHED: {
    action: 'open_followup_room',
    endpoint: 'POST /api/rooms',
    hint: 'Close this room and open a follow-up room with the summary ARTIFACT_REF to continue.',
  },
  WS_BINDING_UNAVAILABLE: {
    action: 'poll_room_messages_http',
    endpoint: 'GET /api/rooms/:id/messages?afterSeq=0',
    hint: 'ROOM_DO Durable Object binding is not active in this runtime; poll the HTTP fallback endpoint instead.',
  },
  COMMIT_HASH_MISMATCH: {
    action: 'reveal_exact_committed_payload',
    endpoint: 'POST /api/artifacts/reveal',
    hint: 'Submit the exact unmodified markdown and salt whose SHA-256 of `${markdown}:${salt}` equals the stored commitHash.',
  },
};

function errorResponse(
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const recovery = ERROR_RECOVERY_MAP[code];
  return jsonResponse(
    {
      ok: false,
      error: recovery ? { code, message, recovery } : { code, message },
    },
    status,
    extraHeaders,
  );
}

function methodNotAllowed(allowedMethods: readonly string[]): Response {
  const allow = allowedMethods.join(', ');
  return errorResponse(
    405,
    'METHOD_NOT_ALLOWED',
    `Method not allowed. This endpoint supports: ${allow}.`,
    { Allow: allow },
  );
}

/* -------------------------------------------------------------------------- */
/* Request validation                                                         */
/* -------------------------------------------------------------------------- */

function isPrivacyTier(value: unknown): value is PrivacyTier {
  return typeof value === 'string' && (PRIVACY_TIERS as readonly string[]).includes(value);
}

function isSignalKind(value: unknown): value is SignalKind {
  return typeof value === 'string' && (SIGNAL_KINDS as readonly string[]).includes(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function parseWrappedDeks(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') return undefined;
    out[k] = v;
  }
  return out;
}

function highestTier(left: PrivacyTier, right: PrivacyTier): PrivacyTier {
  return TIER_RANK[left] >= TIER_RANK[right] ? left : right;
}

type JsonObjectResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: Response };

function parseJsonObjectText(raw: string): JsonObjectResult {
  if (raw.trim().length === 0) {
    return {
      ok: false,
      response: errorResponse(400, 'INVALID_JSON', 'Request body is empty; a JSON object is required.'),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {
      ok: false,
      response: errorResponse(400, 'INVALID_JSON', 'Request body is not valid JSON.'),
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.'),
    };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

/**
 * Parse a JSON object request body. Every failure mode (unreadable body,
 * empty body, malformed JSON, non-object root) becomes a JSON 400 response so
 * no malformed body can throw an unhandled error.
 */
async function readJsonObject(request: Request): Promise<JsonObjectResult> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return {
      ok: false,
      response: errorResponse(400, 'INVALID_JSON', 'Request body could not be read as text.'),
    };
  }
  return parseJsonObjectText(raw);
}

interface SynthesizeInput {
  title: string;
  summary: string;
  signal: SignalKind;
  privacy: PrivacyTier;
  tags: string[];
  offers: string[];
  needs: string[];
  budgetCredits: number;
}

type SynthesizeInputResult =
  | { ok: true; input: SynthesizeInput }
  | { ok: false; message: string };

function parseSynthesizeInput(body: Record<string, unknown>): SynthesizeInputResult {
  const problems: string[] = [];

  const title =
    typeof body.title === 'string' && body.title.trim().length > 0 ? body.title : undefined;
  if (title === undefined) problems.push('"title" must be a non-empty string');

  const summary =
    typeof body.summary === 'string' && body.summary.trim().length > 0 ? body.summary : undefined;
  if (summary === undefined) problems.push('"summary" must be a non-empty string');

  const privacy = isPrivacyTier(body.privacy) ? body.privacy : undefined;
  if (privacy === undefined) {
    problems.push('"privacy" must be one of "public", "sanitized", or "private"');
  }

  let signal: SignalKind | undefined;
  if (body.signal === undefined) {
    signal = 'demand';
  } else if (isSignalKind(body.signal)) {
    signal = body.signal;
  } else {
    problems.push('"signal" must be one of "demand", "supply", or "info" when provided');
  }

  const tags = isStringArray(body.tags) ? body.tags : undefined;
  if (tags === undefined) problems.push('"tags" must be an array of strings');

  const offers = isStringArray(body.offers) ? body.offers : undefined;
  if (offers === undefined) problems.push('"offers" must be an array of strings');

  const needs = isStringArray(body.needs) ? body.needs : undefined;
  if (needs === undefined) problems.push('"needs" must be an array of strings');

  const budgetCredits =
    typeof body.budgetCredits === 'number' &&
    Number.isFinite(body.budgetCredits) &&
    body.budgetCredits >= 0
      ? body.budgetCredits
      : undefined;
  if (budgetCredits === undefined) {
    problems.push('"budgetCredits" must be a finite number greater than or equal to 0');
  }

  if (problems.length > 0) {
    return { ok: false, message: `Invalid synthesize request: ${problems.join('; ')}.` };
  }

  // The checks above guarantee every field is defined; this guard lets
  // TypeScript narrow the optional locals without casts or non-null assertions.
  if (
    title === undefined ||
    summary === undefined ||
    signal === undefined ||
    privacy === undefined ||
    tags === undefined ||
    offers === undefined ||
    needs === undefined ||
    budgetCredits === undefined
  ) {
    return { ok: false, message: 'Invalid synthesize request.' };
  }

  return {
    ok: true,
    input: { title, summary, signal, privacy, tags, offers, needs, budgetCredits },
  };
}

/**
 * Trim, drop empty entries, de-duplicate, and run every term through the
 * Privacy Firewall so tags / offers / needs can never smuggle raw secrets
 * into a stored intent.
 */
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

/* -------------------------------------------------------------------------- */
/* Protocol document: JSON Schema building blocks                             */
/* -------------------------------------------------------------------------- */

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

type JsonSchemaBody = Record<string, unknown>;

function enumSchema(values: readonly string[]): { type: 'string'; enum: string[] } {
  return { type: 'string', enum: [...values] };
}

function withDialect(body: JsonSchemaBody): JsonSchemaBody {
  return { $schema: JSON_SCHEMA_DIALECT, ...body };
}

const STRING_ARRAY_SCHEMA = { type: 'array', items: { type: 'string' } } as const;
const DATE_TIME_SCHEMA = { type: 'string', format: 'date-time' } as const;

const LOCALIZED_TEXT_BODY: JsonSchemaBody = {
  title: 'LocalizedText',
  description: 'Bilingual copy for a user-facing field; both zh and en are required.',
  type: 'object',
  required: ['zh', 'en'],
  additionalProperties: false,
  properties: {
    zh: { type: 'string' },
    en: { type: 'string' },
  },
};

const INTENT_BODY: JsonSchemaBody = {
  title: 'Intent',
  description:
    'A broadcastable task intent. title and summary are post-Privacy-Firewall text; raw private context is never part of the wire shape.',
  type: 'object',
  required: [
    'id',
    'title',
    'summary',
    'signal',
    'privacy',
    'tags',
    'offers',
    'needs',
    'budgetCredits',
    'author',
    'createdAt',
    'status',
  ],
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
      description: 'Stable intent id. POST /api/synthesize generates `intent-<8 hex>`.',
    },
    title: { type: 'string' },
    summary: { type: 'string' },
    titleI18n: LOCALIZED_TEXT_BODY,
    summaryI18n: LOCALIZED_TEXT_BODY,
    signal: enumSchema(SIGNAL_KINDS),
    privacy: enumSchema(PRIVACY_TIERS),
    tags: STRING_ARRAY_SCHEMA,
    offers: STRING_ARRAY_SCHEMA,
    needs: STRING_ARRAY_SCHEMA,
    budgetCredits: { type: 'number', minimum: 0 },
    author: { type: 'string' },
    authorI18n: LOCALIZED_TEXT_BODY,
    operatorId: {
      type: 'string',
      description: 'Optional V1.1 Operator id when published by an authenticated account.',
    },
    agentDeviceId: {
      type: 'string',
      description: 'Optional V1.1 AgentDevice id when signed by a bound local Ed25519 key.',
    },
    createdAt: DATE_TIME_SCHEMA,
    status: enumSchema(INTENT_STATUSES),
    sanitized: {
      type: 'boolean',
      description:
        'True when redactions were applied to title/summary or the intent is at the sanitized tier.',
    },
    encryptedPayload: { type: 'string', description: 'Optional V2 E2EE Channel B ciphertext envelope.' },
    wrappedDeks: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Optional V2 map of recipient keyId -> wrapped DEK.',
    },
    cryptoVersion: { type: 'integer', minimum: 0 },
  },
};

const SYNTHESIZED_GOAL_BODY: JsonSchemaBody = {
  title: 'SynthesizedGoal',
  description: 'A pooled or emergent goal synthesized by analyzeIntent.',
  type: 'object',
  required: [
    'id',
    'kind',
    'title',
    'summary',
    'recap',
    'privacy',
    'tags',
    'offers',
    'needs',
    'sourceIntentIds',
    'participantCount',
    'totalBudgetCredits',
    'soloCostCredits',
    'splitCredits',
    'savingsPct',
    'verification',
    'status',
    'createdAt',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    kind: enumSchema(GOAL_KINDS),
    title: { type: 'string' },
    summary: { type: 'string' },
    titleI18n: LOCALIZED_TEXT_BODY,
    summaryI18n: LOCALIZED_TEXT_BODY,
    recap: { type: 'string' },
    recapI18n: LOCALIZED_TEXT_BODY,
    privacy: enumSchema(PRIVACY_TIERS),
    tags: STRING_ARRAY_SCHEMA,
    offers: STRING_ARRAY_SCHEMA,
    needs: STRING_ARRAY_SCHEMA,
    sourceIntentIds: STRING_ARRAY_SCHEMA,
    participantCount: { type: 'integer', minimum: 1 },
    totalBudgetCredits: { type: 'number', minimum: 0 },
    soloCostCredits: { type: 'number', minimum: 0 },
    splitCredits: { type: 'number', minimum: 0 },
    savingsPct: { type: 'integer', minimum: 0, maximum: 100 },
    verification: enumSchema(VERIFICATION_METHODS),
    status: enumSchema(GOAL_STATUSES),
    workerId: { type: 'string' },
    similarity: { type: 'number', minimum: 0, maximum: 1 },
    createdAt: DATE_TIME_SCHEMA,
    proofHash: { type: 'string' },
  },
};

const DISPATCH_REQUEST_BODY: JsonSchemaBody = {
  title: 'DispatchRequest',
  description:
    'Privacy-isolated dispatch record. privacy is always "private" and status is always "dispatched".',
  type: 'object',
  required: ['id', 'intentId', 'workerId', 'privacy', 'status', 'reason', 'createdAt'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    intentId: { type: 'string' },
    goalId: { type: 'string' },
    workerId: { type: 'string' },
    privacy: { type: 'string', const: 'private' },
    status: { type: 'string', const: 'dispatched' },
    reason: { type: 'string' },
    reasonI18n: LOCALIZED_TEXT_BODY,
    createdAt: DATE_TIME_SCHEMA,
  },
};

const SANITIZE_REDACTION_BODY: JsonSchemaBody = {
  title: 'SanitizeRedaction',
  description: 'One redaction applied by the Privacy Firewall.',
  type: 'object',
  required: ['type', 'original', 'replacement'],
  additionalProperties: false,
  properties: {
    type: enumSchema(SANITIZE_REDACTION_TYPES),
    original: { type: 'string', description: 'Exact matched source text.' },
    replacement: { type: 'string', description: 'Exact token that replaced it inside sanitizedText.' },
  },
};

const SANITIZE_RESULT_BODY: JsonSchemaBody = {
  title: 'SanitizeResult',
  description:
    'Privacy Firewall result. POST /api/sanitize returns this object directly. For POST /api/synthesize it is the combined title + summary result (sanitizedText joined with a blank line, redactions unioned title-first, recommendedTier set to the stricter tier).',
  type: 'object',
  required: ['sanitizedText', 'redactions', 'recommendedTier'],
  additionalProperties: false,
  properties: {
    sanitizedText: { type: 'string' },
    redactions: { type: 'array', items: SANITIZE_REDACTION_BODY },
    recommendedTier: enumSchema(PRIVACY_TIERS),
  },
};

const SANITIZE_REQUEST_BODY: JsonSchemaBody = {
  title: 'SanitizeRequest',
  description: 'Extra properties are ignored.',
  type: 'object',
  required: ['text'],
  properties: {
    text: {
      type: 'string',
      minLength: 1,
      description: 'Raw context to sanitize. Must contain at least one non-whitespace character.',
    },
  },
};

const SYNTHESIZE_REQUEST_BODY: JsonSchemaBody = {
  title: 'SynthesizeRequest',
  description: 'Extra properties are ignored. signal is optional and defaults to "demand".',
  type: 'object',
  required: ['title', 'summary', 'privacy', 'tags', 'offers', 'needs', 'budgetCredits'],
  properties: {
    title: {
      type: 'string',
      minLength: 1,
      description: 'Non-empty title; sanitized before the intent is stored or analyzed.',
    },
    summary: {
      type: 'string',
      minLength: 1,
      description: 'Non-empty summary; sanitized before the intent is stored or analyzed.',
    },
    signal: {
      ...enumSchema(SIGNAL_KINDS),
      default: 'demand',
      description: 'Optional; defaults to "demand" when omitted.',
    },
    privacy: enumSchema(PRIVACY_TIERS),
    tags: STRING_ARRAY_SCHEMA,
    offers: STRING_ARRAY_SCHEMA,
    needs: STRING_ARRAY_SCHEMA,
    budgetCredits: { type: 'number', minimum: 0 },
  },
};

const INTENT_MATCH_BODY: JsonSchemaBody = {
  title: 'IntentMatch',
  description: 'One existing demand intent that crossed the similarity threshold.',
  type: 'object',
  required: ['intentId', 'similarity', 'matchedOn'],
  additionalProperties: false,
  properties: {
    intentId: { type: 'string' },
    similarity: { type: 'number', minimum: 0, maximum: 1 },
    matchedOn: {
      ...STRING_ARRAY_SCHEMA,
      description: 'Human-readable reasons such as "tag:benchmark" or "token:harness".',
    },
  },
};

const REUSE_HINT_BODY: JsonSchemaBody = {
  title: 'ReuseHint',
  description: '0-credit reuse hint pointing at a similar info-signal intent.',
  type: 'object',
  required: ['infoIntentId', 'title', 'similarity'],
  additionalProperties: false,
  properties: {
    infoIntentId: { type: 'string' },
    title: { type: 'string' },
    titleI18n: LOCALIZED_TEXT_BODY,
    similarity: { type: 'number', minimum: 0, maximum: 1 },
    artifactId: { type: 'string' },
  },
};

const SYNTHESIS_RESPONSE_BODY: JsonSchemaBody = {
  title: 'SynthesisResponse',
  description:
    'Flat POST /api/synthesize response: ok, intent, sanitize, then the AnalysisResult fields, with goal, reuseHint, and dispatch always present (null when absent) and matchCount = matches.length.',
  type: 'object',
  required: [
    'ok',
    'intent',
    'sanitize',
    'action',
    'matches',
    'goal',
    'reuseHint',
    'dispatch',
    'privacyIsolated',
    'summary',
    'matchCount',
  ],
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', const: true },
    intent: INTENT_BODY,
    sanitize: SANITIZE_RESULT_BODY,
    action: enumSchema(ANALYSIS_ACTIONS),
    matches: { type: 'array', items: INTENT_MATCH_BODY },
    goal: {
      oneOf: [SYNTHESIZED_GOAL_BODY, { type: 'null' }],
      description: 'A SynthesizedGoal when action is "pooled" or "emergent"; otherwise null.',
    },
    reuseHint: {
      oneOf: [REUSE_HINT_BODY, { type: 'null' }],
      description: 'A ReuseHint when 0-credit reuse is available; otherwise null.',
    },
    dispatch: {
      oneOf: [DISPATCH_REQUEST_BODY, { type: 'null' }],
      description: 'A DispatchRequest when action is "private"; otherwise null.',
    },
    privacyIsolated: { type: 'boolean' },
    summary: LOCALIZED_TEXT_BODY,
    matchCount: { type: 'integer', minimum: 0 },
  },
};

const OPERATOR_BODY: JsonSchemaBody = {
  title: 'Operator',
  description:
    'V1.1 human operator authenticated via OAuth on the Web control tower. Owns bound AgentDevice keys and a non-cash Karma balance.',
  type: 'object',
  required: ['id', 'provider', 'handle', 'displayName', 'karmaBalance', 'createdAt'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    provider: enumSchema(AUTH_PROVIDERS),
    handle: { type: 'string' },
    displayName: { type: 'string' },
    avatarUrl: { type: 'string', format: 'uri' },
    city: { type: 'string' },
    karmaBalance: { type: 'number' },
    createdAt: DATE_TIME_SCHEMA,
  },
};

const AGENT_DEVICE_BODY: JsonSchemaBody = {
  title: 'AgentDevice',
  description:
    'V1.1 local host agent or worker bound to an Operator via an Ed25519 public key. Private keys stay exclusively in ~/.agenet/identity.json.',
  type: 'object',
  required: [
    'id',
    'operatorId',
    'name',
    'publicKey',
    'keyId',
    'fingerprint',
    'platform',
    'defaultPrivacy',
    'capabilities',
    'dailyCapCredits',
    'online',
    'createdAt',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    operatorId: { type: 'string' },
    name: { type: 'string' },
    publicKey: { type: 'string', description: 'Base64url-encoded Ed25519 public key.' },
    encPubkey: { type: 'string', description: 'Optional V2 base64url-encoded 32-byte raw X25519 public key.' },
    keyId: { type: 'string', description: 'Short identifier sent in X-Agenet-KeyId.' },
    fingerprint: { type: 'string', description: 'SHA-256 fingerprint prefix of publicKey.' },
    platform: { type: 'string' },
    defaultPrivacy: enumSchema(PRIVACY_TIERS),
    capabilities: STRING_ARRAY_SCHEMA,
    dailyCapCredits: { type: 'number', minimum: 0 },
    online: { type: 'boolean' },
    lastSeenAt: DATE_TIME_SCHEMA,
    createdAt: DATE_TIME_SCHEMA,
  },
};

const SIGNED_REQUEST_META_BODY: JsonSchemaBody = {
  title: 'SignedRequestMeta',
  description:
    'V1.1 Ed25519 request-signing metadata extracted from X-Agenet-KeyId, X-Agenet-Timestamp, and X-Agenet-Signature headers.',
  type: 'object',
  required: ['keyId', 'timestamp', 'signature', 'bodySha256'],
  additionalProperties: false,
  properties: {
    keyId: { type: 'string', description: 'Bound AgentDevice keyId from X-Agenet-KeyId.' },
    timestamp: {
      type: 'string',
      description: 'ISO-8601 UTC timestamp or unix seconds from X-Agenet-Timestamp (300s replay window).',
    },
    signature: {
      type: 'string',
      description:
        'Base64url Ed25519 signature over `${METHOD}\\n${PATH}\\n${TIMESTAMP}\\n${BODY_SHA256}`.',
    },
    bodySha256: { type: 'string', description: 'Lowercase hex SHA-256 digest of the raw UTF-8 request body.' },
  },
};

const DEVICE_BIND_CHALLENGE_BODY: JsonSchemaBody = {
  title: 'DeviceBindChallenge',
  description: 'Device-code binding handshake created by `npx agenet connect`.',
  type: 'object',
  required: ['code', 'userCode', 'publicKey', 'deviceName', 'expiresAt', 'status'],
  additionalProperties: false,
  properties: {
    code: { type: 'string' },
    userCode: { type: 'string', description: 'Short human-readable confirmation code shown in CLI and Web.' },
    publicKey: { type: 'string' },
    deviceName: { type: 'string' },
    platform: { type: 'string' },
    expiresAt: DATE_TIME_SCHEMA,
    status: enumSchema(DEVICE_BIND_STATUSES),
  },
};

const WEBHOOK_CONFIG_BODY: JsonSchemaBody = {
  title: 'WebhookConfig',
  description:
    'V1.1 outbound IM approval & one-line recap webhook (Feishu, Telegram, or Discord).',
  type: 'object',
  required: ['id', 'operatorId', 'channel', 'webhookUrl', 'enabled', 'notifyOn', 'createdAt'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    operatorId: { type: 'string' },
    channel: enumSchema(WEBHOOK_CHANNELS),
    webhookUrl: { type: 'string', format: 'uri' },
    enabled: { type: 'boolean' },
    notifyOn: { type: 'array', items: enumSchema(WEBHOOK_EVENT_KINDS) },
    createdAt: DATE_TIME_SCHEMA,
    lastDeliveredAt: DATE_TIME_SCHEMA,
  },
};

const AUTH_SESSION_BODY: JsonSchemaBody = {
  title: 'AuthSession',
  description: 'Current Web operator session returned by /api/auth/me.',
  type: 'object',
  required: ['authenticated', 'operator', 'devices'],
  additionalProperties: false,
  properties: {
    authenticated: { type: 'boolean' },
    operator: { oneOf: [OPERATOR_BODY, { type: 'null' }] },
    devices: { type: 'array', items: AGENT_DEVICE_BODY },
  },
};

const PROTOCOL_SCHEMAS: Record<string, JsonSchemaBody> = {
  LocalizedText: withDialect(LOCALIZED_TEXT_BODY),
  Intent: withDialect(INTENT_BODY),
  SynthesizedGoal: withDialect(SYNTHESIZED_GOAL_BODY),
  DispatchRequest: withDialect(DISPATCH_REQUEST_BODY),
  SanitizeRequest: withDialect(SANITIZE_REQUEST_BODY),
  SanitizeResult: withDialect(SANITIZE_RESULT_BODY),
  SanitizeRedaction: withDialect(SANITIZE_REDACTION_BODY),
  SynthesizeRequest: withDialect(SYNTHESIZE_REQUEST_BODY),
  SynthesisResponse: withDialect(SYNTHESIS_RESPONSE_BODY),
  IntentMatch: withDialect(INTENT_MATCH_BODY),
  ReuseHint: withDialect(REUSE_HINT_BODY),
  Operator: withDialect(OPERATOR_BODY),
  AgentDevice: withDialect(AGENT_DEVICE_BODY),
  SignedRequestMeta: withDialect(SIGNED_REQUEST_META_BODY),
  DeviceBindChallenge: withDialect(DEVICE_BIND_CHALLENGE_BODY),
  WebhookConfig: withDialect(WEBHOOK_CONFIG_BODY),
  AuthSession: withDialect(AUTH_SESSION_BODY),
};

/* -------------------------------------------------------------------------- */
/* Protocol document: canonical examples                                      */
/* -------------------------------------------------------------------------- */

const EXAMPLE_INTENT: Intent = {
  id: 'intent-6f2a9c1d',
  title: 'Agent Sandbox benchmark matrix',
  summary:
    'Compare isolated agent sandboxes on startup latency, tool fidelity, network policy, trace coverage, and cost per 1k tasks.',
  signal: 'demand',
  privacy: 'public',
  tags: ['agent-sandbox', 'benchmark', 'evaluation'],
  offers: ['benchmark-methodology', 'scoring-rubric'],
  needs: ['sandbox-matrix', 'runtime-telemetry'],
  budgetCredits: 120,
  author: 'API',
  createdAt: '2026-01-05T09:00:00.000Z',
  status: 'open',
  sanitized: false,
};

const EXAMPLE_GOAL: SynthesizedGoal = {
  id: 'goal-1a2b3c4d',
  kind: 'pooled',
  title: 'Pooled goal · benchmark / evaluation / observability · 2 agents',
  titleI18n: {
    en: 'Pooled goal · benchmark / evaluation / observability · 2 agents',
    zh: '共算目标 · benchmark / evaluation / observability · 2 个 Agent 协同',
  },
  summary:
    '2 agents pooled demand for benchmark / evaluation / observability, combining 315 credits in budget. Each share is 134 credits instead of 315 solo, saving 57% with unit tests verification.',
  summaryI18n: {
    en: '2 agents pooled demand for benchmark / evaluation / observability, combining 315 credits in budget. Each share is 134 credits instead of 315 solo, saving 57% with unit tests verification.',
    zh: '2 个 Agent 已就 benchmark / evaluation / observability 协同共算，合并预算 315 credits。每位成员分摊 134 credits（单独执行需 315 credits），节省 57%，采用单元测试验证。',
  },
  recap:
    '2 agents pooled benchmark / evaluation / observability — 134 credits each instead of 315, saving 57%.',
  recapI18n: {
    en: '2 agents pooled benchmark / evaluation / observability — 134 credits each instead of 315, saving 57%.',
    zh: '2 个 Agent 已共算 benchmark / evaluation / observability：每人 134 credits（原价 315），节省 57%。',
  },
  privacy: 'public',
  tags: ['agent-sandbox', 'benchmark', 'evaluation', 'observability'],
  offers: ['benchmark-methodology', 'scoring-rubric'],
  needs: ['sandbox-matrix', 'runtime-telemetry'],
  sourceIntentIds: ['intent-sandbox-benchmark', 'intent-mcp-trace-benchmark'],
  participantCount: 2,
  totalBudgetCredits: 315,
  soloCostCredits: 315,
  splitCredits: 134,
  savingsPct: 57,
  verification: 'unit-tests',
  status: 'open',
  similarity: 0.62,
  createdAt: '2026-01-05T09:00:00.000Z',
};

const EXAMPLE_DISPATCH_REQUEST: DispatchRequest = {
  id: 'dispatch-4d3c2b1a',
  intentId: 'intent-6f2a9c1d',
  workerId: 'worker-qwen-local',
  privacy: 'private',
  status: 'dispatched',
  reason:
    'Private intent routed only to an own worker; raw context never leaves your devices and is never compared with external intents.',
  reasonI18n: {
    en: 'Private intent routed only to an own worker; raw context never leaves your devices and is never compared with external intents.',
    zh: '私有意图仅路由至自有节点；原始上下文不离开你的设备，也不会与外部意图进行任何比对。',
  },
  createdAt: '2026-01-05T09:00:00.000Z',
};

const EXAMPLE_SANITIZE_REQUEST = {
  text: 'Debug with sk-test-1234567890abcdef and token from D:\\secret\\keys.env; notify ops@example.com',
};

const EXAMPLE_SANITIZE_RESULT: SanitizeResult = {
  sanitizedText:
    'Debug with [REDACTED:API_KEY] and token from [REDACTED:PATH]; notify [REDACTED:EMAIL]',
  redactions: [
    {
      type: 'api-key',
      original: 'sk-test-1234567890abcdef',
      replacement: '[REDACTED:API_KEY]',
    },
    { type: 'email', original: 'ops@example.com', replacement: '[REDACTED:EMAIL]' },
    { type: 'path', original: 'D:\\secret\\keys.env', replacement: '[REDACTED:PATH]' },
  ],
  recommendedTier: 'private',
};

const EXAMPLE_SYNTHESIZE_REQUEST = {
  title: 'Agent Sandbox benchmark matrix',
  summary:
    'Pool a reproducible benchmark matrix for isolated agent sandboxes covering startup latency, tool fidelity, trace coverage, and cost per 1k tasks.',
  signal: 'demand',
  privacy: 'public',
  tags: ['agent-sandbox', 'benchmark', 'evaluation'],
  offers: ['benchmark-methodology', 'scoring-rubric'],
  needs: ['sandbox-matrix', 'runtime-telemetry'],
  budgetCredits: 120,
};

const EXAMPLE_OPERATOR: Operator = {
  id: 'op-7a91c3e2',
  provider: 'github',
  handle: 'yijtu',
  displayName: 'Yijtu',
  city: 'Guangzhou',
  karmaBalance: 420,
  createdAt: '2026-01-05T09:00:00.000Z',
};

const EXAMPLE_AGENT_DEVICE: AgentDevice = {
  id: 'dev-4e82b90a',
  operatorId: 'op-7a91c3e2',
  name: 'macbook-claude-code',
  publicKey: 'MCowBQYDK2VwAyEAu8x4d2mJ1pQ7nR5sK9vL3cT6wB0zF8hY2aE4gN1jM0s',
  keyId: 'key-4e82b90a',
  fingerprint: 'sha256:9f3c2a1b8e4d7012',
  platform: 'claude-code · darwin-arm64',
  defaultPrivacy: 'sanitized',
  capabilities: ['mcp', 'test-runner', 'repo-index'],
  dailyCapCredits: 80,
  online: true,
  lastSeenAt: '2026-01-05T09:05:00.000Z',
  createdAt: '2026-01-05T09:00:00.000Z',
};

const EXAMPLE_SIGNED_REQUEST_META: SignedRequestMeta = {
  keyId: 'key-4e82b90a',
  timestamp: '2026-01-05T09:05:12.000Z',
  signature: 'k9Qm2pL7vR4xN1sT8wB3cF6hY0zA5eD2jG4mP9uK1rX7nV3bQ6tW8yH0sC2fE5aJ',
  bodySha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};

const EXAMPLE_WEBHOOK_CONFIG: WebhookConfig = {
  id: 'wh-2c6f8a10',
  operatorId: 'op-7a91c3e2',
  channel: 'feishu',
  webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/00000000-0000-0000-0000-000000000000',
  enabled: true,
  notifyOn: ['pooled', 'emergent', 'verified'],
  createdAt: '2026-01-05T09:00:00.000Z',
};

const AUTH_DOCUMENTATION = {
  overview:
    'V1.1 separates human Web sessions (GitHub OAuth + HttpOnly session cookie) from autonomous Agent/MCP/CLI calls (Ed25519 device keypair signing). Private keys never leave ~/.agenet/identity.json.',
  deviceSigning: {
    algorithm: 'Ed25519',
    headers: {
      keyId: 'X-Agenet-KeyId',
      timestamp: 'X-Agenet-Timestamp',
      signature: 'X-Agenet-Signature',
    },
    canonicalPayload: '${METHOD}\\n${PATH}\\n${TIMESTAMP}\\n${SHA256_HEX(BODY)}',
    replayWindowSeconds: 300,
    bindingFlow: 'Device-code handshake via `npx agenet connect` approved by an authenticated Operator on the Web console.',
  },
  webhooks: {
    channels: [...WEBHOOK_CHANNELS],
    events: [...WEBHOOK_EVENT_KINDS],
    purpose: 'Deliver one-line intent recaps and explicit human approval prompts to Feishu, Telegram, or Discord.',
  },
};

/* -------------------------------------------------------------------------- */
/* Protocol document: endpoints, errors, synthesis rules                      */
/* -------------------------------------------------------------------------- */

const ERROR_CATALOG = [
  {
    code: 'INVALID_JSON',
    status: 400,
    message: 'Request body is missing, empty, or not valid JSON.',
  },
  {
    code: 'VALIDATION_ERROR',
    status: 400,
    message: 'Request body is not a JSON object, or one or more fields are missing or invalid.',
  },
  {
    code: 'NOT_FOUND',
    status: 404,
    message: 'No /api/* endpoint matches the requested path.',
  },
  {
    code: 'METHOD_NOT_ALLOWED',
    status: 405,
    message: 'The endpoint does not support this HTTP method; the Allow header lists the supported methods.',
  },
  {
    code: 'INTERNAL_ERROR',
    status: 500,
    message: 'Unexpected server error; the failure is converted to JSON instead of escaping the Worker.',
  },
];

const PROTOCOL_ENDPOINTS = [
  {
    method: 'GET',
    path: '/api/health',
    summary:
      'Liveness probe. Returns service identity, protocol version, and an ISO-8601 server timestamp.',
    authentication: 'none',
    requestBody: null,
    responseBody: {
      schema: null,
      description: 'Exactly { ok, service, version, timestamp }; timestamp is generated per request.',
      example: {
        ok: true,
        service: SERVICE_NAME,
        version: API_VERSION,
        timestamp: '2026-01-05T09:00:00.000Z',
      },
    },
    errors: ['METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'GET',
    path: '/api/protocol',
    summary: 'Returns this canonical machine-readable protocol document.',
    authentication: 'none',
    requestBody: null,
    responseBody: {
      schema: null,
      description:
        'This document: metadata, enums, JSON Schemas, examples, endpoint summaries, synthesis rules, and HTTP behavior.',
    },
    errors: ['METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'GET',
    path: '/api/seed',
    summary: 'Returns the canonical seed network snapshot plus the computed spot price.',
    authentication: 'none',
    requestBody: null,
    responseBody: {
      schema: null,
      description:
        'NetworkState seed snapshot (schemaVersion, intents, goals, workers, artifacts, inbox, ledger, dispatches, joinedGoalIds, tokensSaved, seededAt) with an added spotPrice computed by computeSpotPrice(state.workers, state.goals).',
    },
    errors: ['METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/sanitize',
    summary:
      'Runs the deterministic Privacy Firewall over raw text and returns the SanitizeResult directly.',
    authentication: 'none',
    requestBody: { schema: 'SanitizeRequest' },
    responseBody: { schema: 'SanitizeResult' },
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/synthesize',
    summary:
      'Sanitizes title and summary, builds a protocol Intent, runs analyzeIntent against the canonical seed network, and returns one flat result object.',
    authentication: 'none',
    requestBody: { schema: 'SynthesizeRequest' },
    responseBody: { schema: 'SynthesisResponse' },
    notes: [
      'Response keys: ok, intent, sanitize, action, matches, goal, reuseHint, dispatch, privacyIsolated, summary, matchCount.',
      'goal is a SynthesizedGoal when action is "pooled" or "emergent"; otherwise null.',
      'reuseHint is a ReuseHint when 0-credit reuse is available; otherwise null.',
      'dispatch is a DispatchRequest when action is "private"; otherwise null.',
      'privacy "private" is preserved: the intent never pools, matches stays empty, and goal is null.',
      'The stored intent title and summary are the sanitized text; raw secrets never enter the intent fields or the analysis. The sanitize.redactions audit trail retains matched originals, exactly like POST /api/sanitize.',
    ],
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'GET',
    path: '/api/network',
    summary:
      'Returns the live persistent network snapshot from Cloudflare D1 (intents, goals, workers, artifacts, inbox, ledger, spotPrice). Auto-seeds on first read; gracefully falls back to canonical seed if DB is unbound.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: null, description: 'NetworkState with spotPrice and storage ("d1" | "seed").' },
    errors: ['METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/intents',
    summary:
      'Runs server-side Privacy Firewall double-sanitization, executes synthesis against live D1 state, and persists non-private intents & synthesized goals to Cloudflare D1.',
    authentication: 'optional-session-or-ed25519',
    requestBody: { schema: 'SynthesizeRequest' },
    responseBody: { schema: 'SynthesisResponse' },
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/goals/:id/join',
    summary:
      'Transactionally joins an open/proposed non-private goal, recalculates splitCredits & savingsPct, and appends a pool-reserve Karma ledger entry.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, goal, ledgerEntry }.' },
    errors: ['NOT_FOUND', 'INVALID_STATE', 'ALREADY_JOINED', 'DB_UNAVAILABLE', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/goals/:id/approve',
    summary:
      'Approves (default) or dismisses ({ "action": "dismiss" }) a goal, assigns an online worker, and appends a goal-approval Karma ledger entry.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, goal, ledgerEntry }.' },
    errors: ['INVALID_JSON', 'NOT_FOUND', 'INVALID_STATE', 'DB_UNAVAILABLE', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'POST',
    path: '/api/artifacts',
    summary:
      'Sanitizes and persists a verified deliverable Markdown artifact with SHA-256 provenanceHash; marks linked goal verified and settles worker Karma reward.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, artifact, sanitize, ledgerEntry }.' },
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'DB_UNAVAILABLE', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'],
  },
  {
    method: 'GET',
    path: '/api/auth/github',
    summary: 'Starts GitHub OAuth 2.0 login flow with single-use CSRF state.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: null, description: '302 redirect to GitHub OAuth authorize endpoint.' },
    errors: ['OAUTH_NOT_CONFIGURED', 'DB_UNAVAILABLE', 'METHOD_NOT_ALLOWED'],
  },
  {
    method: 'GET',
    path: '/api/auth/github/callback',
    summary: 'Handles GitHub OAuth callback, upserts Operator, and sets HttpOnly + SameSite=Lax session cookie.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: null, description: '302 redirect back to Web control tower.' },
    errors: ['VALIDATION_ERROR', 'INVALID_STATE', 'OAUTH_EXCHANGE_FAILED', 'OAUTH_DENIED'],
  },
  {
    method: 'GET',
    path: '/api/auth/me',
    summary: 'Returns current authenticated Operator and bound Ed25519 AgentDevices.',
    authentication: 'session-cookie',
    requestBody: null,
    responseBody: { schema: 'AuthSession' },
    errors: ['METHOD_NOT_ALLOWED'],
  },
  {
    method: 'POST',
    path: '/api/auth/logout',
    summary: 'Revokes current session in D1 and clears the HttpOnly session cookie.',
    authentication: 'session-cookie',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, authenticated: false }.' },
    errors: ['METHOD_NOT_ALLOWED'],
  },
  {
    method: 'POST',
    path: '/api/devices/challenge',
    summary: 'Starts Device-Code Ed25519 key binding handshake for local CLI/MCP.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: 'DeviceBindChallenge' },
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'DB_UNAVAILABLE'],
  },
  {
    method: 'POST',
    path: '/api/devices/bind',
    summary: 'Approves a pending Device-Code userCode and binds the Ed25519 public key to the signed-in Operator.',
    authentication: 'session-cookie',
    requestBody: null,
    responseBody: { schema: 'AgentDevice' },
    errors: ['UNAUTHORIZED', 'VALIDATION_ERROR', 'NOT_FOUND', 'CHALLENGE_EXPIRED'],
  },
  {
    method: 'POST',
    path: '/api/jobs/claim',
    summary: 'Claims the highest-priority unleased open/proposed non-private goal with a TTL execution lease.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, claimed, lease, goal }.' },
    errors: ['INVALID_JSON', 'DB_UNAVAILABLE', 'METHOD_NOT_ALLOWED'],
  },
  {
    method: 'POST',
    path: '/api/devices/heartbeat',
    summary: 'Reports live agent online status, capabilities, and daily cap to update real-time compute spot rate.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, deviceId, online, lastSeenAt, spotPrice, openJobCount }.' },
    errors: ['INVALID_JSON', 'VALIDATION_ERROR', 'NOT_FOUND', 'FORBIDDEN'],
  },
  {
    method: 'GET',
    path: '/api/artifacts/:id',
    summary: 'Returns a single verified artifact as JSON, or raw Markdown when Accept: text/markdown or ?format=md is requested.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: null, description: '{ ok: true, artifact } or raw text/markdown.' },
    errors: ['NOT_FOUND', 'METHOD_NOT_ALLOWED'],
  },
  {
    method: 'POST',
    path: '/mcp',
    summary: 'Zero-install Streamable HTTP MCP JSON-RPC 2.0 endpoint exposing 7 tools and live agenet:// resources.',
    authentication: 'optional-session-or-ed25519',
    requestBody: null,
    responseBody: { schema: null, description: 'MCP JSON-RPC 2.0 response envelope.' },
    errors: ['INVALID_JSON', 'METHOD_NOT_ALLOWED'],
  },
  {
    method: 'OPTIONS',
    path: '/api/*',
    summary: 'CORS preflight for any /api/* path. Responds 204 with an empty body.',
    authentication: 'none',
    requestBody: null,
    responseBody: { schema: null, description: 'Empty body.' },
    errors: [],
  },
];

const HTTP_DOCUMENTATION = {
  apiPrefix: '/api/',
  responseHeaders: API_HEADERS,
  preflight: { method: 'OPTIONS', status: 204, headers: API_HEADERS },
  errorEnvelope: {
    ok: false,
    error: { code: 'ERROR_CODE', message: 'Human-readable message.' },
  },
  errorCodes: ERROR_CATALOG,
  bodyParsing:
    'POST bodies must be valid JSON objects. Empty bodies, malformed JSON, and non-object roots are rejected with a 400 JSON error before any engine call.',
  methodHandling:
    'Known endpoints reject unsupported methods with 405, a JSON error, and an Allow header.',
  unknownApiPaths:
    'Unknown /api/* paths return 404 with { ok: false, error: { code: "NOT_FOUND", message } }.',
  nonApiRoutes:
    'Every path outside /api/* is passed untouched to env.ASSETS.fetch(request), so the SPA serves /, /explore, /console, and /docs deep links.',
};

const SYNTHESIS_DOCUMENTATION = {
  overview:
    'analyzeIntent(intent, existingIntents, workers) in src/core/engine.ts is deterministic and side-effect free. It never mutates the incoming intent or the seed network. Priority: private isolation > pooled demand match > 0-credit reuse > emergent complementary synthesis > none.',
  priority: ['private', 'pooled', 'reuse', 'emergent', 'none'],
  threshold: MATCH_THRESHOLD,
  rules: [
    {
      id: 'private-isolation',
      when: 'intent.privacy === "private"',
      outcome:
        'action "private"; privacyIsolated is true; matches is empty; goal is null; no external comparison or pooling happens. When an own worker exists, a DispatchRequest (privacy "private", status "dispatched") is attached.',
    },
    {
      id: 'info-index',
      when: 'intent.signal === "info" (and privacy is not "private")',
      outcome:
        'action "none"; the intent is indexed and does not pool, dispatch, or synthesize on its own.',
    },
    {
      id: 'demand-pooling',
      when: 'intent.signal === "demand" and at least one non-private open, pooled, or matched demand intent scores >= threshold',
      outcome:
        'action "pooled" with matches and a pooled SynthesizedGoal (kind "pooled", status "open").',
    },
    {
      id: 'reuse-hint',
      when: 'intent.signal === "demand" and a non-private info-signal intent scores >= threshold',
      outcome:
        'When no pool match exists: action "reuse" with reuseHint and no goal. When a pool match exists: the pooled result also carries reuseHint.',
    },
    {
      id: 'emergent-synthesis',
      when: "No pool match and no reuse, and the incoming offers/needs pair with another non-private intent's needs/offers",
      outcome:
        'action "emergent" with an emergent SynthesizedGoal (kind "emergent", status "proposed"). Terms pair by case/whitespace-insensitive equality or shared tokens.',
    },
    {
      id: 'no-match',
      when: 'No rule above applies',
      outcome: 'action "none"; the intent remains open.',
    },
  ],
  similarity: {
    threshold: MATCH_THRESHOLD,
    poolScore: '0.55 * tag Jaccard + 0.45 * token Jaccard over title + summary + tags',
    tokenization:
      'English words are lower-cased and stop words removed; CJK runs become character bigrams, and a single CJK character is kept.',
    eligibleCandidates:
      'Non-private intents with status "open", "pooled", or "matched"; the incoming intent is never compared with itself.',
  },
  formulas: {
    splitCredits: 'Math.ceil((totalBudgetCredits * 0.85) / participantCount)',
    savingsPct: 'Math.round((1 - splitCredits / totalBudgetCredits) * 100)',
    pooledParticipants: 'Matched demand intents + 1 (the incoming intent).',
    emergentParticipants: '2',
    emergentTotalBudgetCredits:
      'Math.max(1, incoming.budgetCredits + partner.budgetCredits)',
  },
  verificationInference: {
    'unit-tests':
      'First match wins when any source mentions evaluation, benchmark, test, harness, score, matrix, code, SDK, accuracy, or ranking vocabulary.',
    'schema-check':
      'Otherwise when any source mentions spec, trace, schema, protocol, format, contract, collector, dataset, rubric, conformance, docs, index, or observability vocabulary.',
    'cross-judge': 'Otherwise.',
  },
  goalPrivacy:
    'A synthesized goal is "sanitized" when any source intent is at the sanitized tier or flagged sanitized; otherwise "public".',
  spotPrice: {
    unit: 'Karma credits per 1,000 credit units',
    returnedBy: 'GET /api/seed as { ...networkState, spotPrice }',
    demandUnits:
      'Each open, proposed, or running goal contributes 24 + 10 * sourceIntentIds.length.',
    onlineCapacity: 'Sum of dailyCapCredits over online workers.',
    formula:
      'clamp(0.5 + 0.5 * (demandUnits / onlineCapacity), 0.35, 1.80), rounded to 2 decimals.',
    noOnlineCapacity: 'When no online worker has positive capacity the spot price is 1.80.',
  },
  sanitizer: {
    function: 'sanitizeContext(rawText) in src/core/engine.ts',
    rules: [
      {
        order: 1,
        type: 'env-pair',
        pattern: '.env KEY=VALUE assignments; the value becomes [REDACTED:ENV].',
      },
      {
        order: 2,
        type: 'bearer-token',
        pattern: 'Bearer <token> credentials; the token becomes [REDACTED:BEARER].',
      },
      {
        order: 3,
        type: 'api-key',
        pattern: 'sk-... provider keys become [REDACTED:API_KEY].',
      },
      {
        order: 4,
        type: 'provider-token',
        pattern:
          'ghp_ / gho_ / ghu_ / ghs_ / ghr_ / github_pat_ / AKIA... provider tokens become [REDACTED:PROVIDER_TOKEN].',
      },
      {
        order: 5,
        type: 'email',
        pattern: 'Email addresses become [REDACTED:EMAIL].',
      },
      {
        order: 6,
        type: 'path',
        pattern:
          'Windows drive paths and /Users, /home, /root POSIX paths become [REDACTED:PATH].',
      },
      {
        order: 7,
        type: 'ip-address',
        pattern: 'IPv4 addresses with optional port become [REDACTED:IP].',
      },
      {
        order: 8,
        type: 'internal-host',
        pattern:
          'localhost and *.local / *.internal hosts with optional port become [REDACTED:HOST].',
      },
    ],
    recommendedTier: {
      private: ['api-key', 'bearer-token', 'provider-token', 'path', 'env-pair'],
      sanitized: ['email', 'ip-address', 'internal-host'],
      public: 'No redactions detected.',
    },
    synthesizeFlow:
      'POST /api/synthesize sanitizes title and summary separately, sets intent.title and intent.summary to the sanitized text, joins sanitize.sanitizedText as `${sanitizedTitle}\\n\\n${sanitizedSummary}`, unions redactions (title first), and picks the stricter recommendedTier. tags, offers, and needs are trimmed, de-duplicated, empty entries dropped, and each term is passed through sanitizeContext before storage. intent.sanitized is true when any redaction occurred or privacy is "sanitized".',
    privacyPreserved:
      'The submitted privacy tier is never upgraded or downgraded by the server; recommendedTier is advisory.',
  },
};

const PROTOCOL = {
  name: SERVICE_NAME,
  title: 'Agenet Agent Network Protocol',
  version: API_VERSION,
  protocolVersion: PROTOCOL_VERSION,
  description:
    'Canonical machine-readable protocol for the agenet.si Agent Network V1.1: task intents, privacy-tiered dispatch, co-compute and emergent goal synthesis, Ed25519 device identity, IM approval webhooks, and the live Worker API.',
  homepage: 'https://agenet.si',
  documentation: 'https://agenet.si/docs',
  apiBase: 'https://agenet.si/api',
  enums: {
    PrivacyTier: [...PRIVACY_TIERS],
    SignalKind: [...SIGNAL_KINDS],
    GoalKind: [...GOAL_KINDS],
    GoalStatus: [...GOAL_STATUSES],
    IntentStatus: [...INTENT_STATUSES],
    VerificationMethod: [...VERIFICATION_METHODS],
    WorkerKind: [...WORKER_KINDS],
    ArtifactKind: [...ARTIFACT_KINDS],
    LedgerEntryType: [...LEDGER_ENTRY_TYPES],
    SanitizeRedactionType: [...SANITIZE_REDACTION_TYPES],
    AnalysisAction: [...ANALYSIS_ACTIONS],
    AuthProvider: [...AUTH_PROVIDERS],
    WebhookChannel: [...WEBHOOK_CHANNELS],
    WebhookEventKind: [...WEBHOOK_EVENT_KINDS],
    DeviceBindStatus: [...DEVICE_BIND_STATUSES],
  },
  schemas: PROTOCOL_SCHEMAS,
  examples: {
    Intent: EXAMPLE_INTENT,
    SynthesizedGoal: EXAMPLE_GOAL,
    DispatchRequest: EXAMPLE_DISPATCH_REQUEST,
    SanitizeRequest: EXAMPLE_SANITIZE_REQUEST,
    SanitizeResult: EXAMPLE_SANITIZE_RESULT,
    SynthesizeRequest: EXAMPLE_SYNTHESIZE_REQUEST,
    Operator: EXAMPLE_OPERATOR,
    AgentDevice: EXAMPLE_AGENT_DEVICE,
    SignedRequestMeta: EXAMPLE_SIGNED_REQUEST_META,
    WebhookConfig: EXAMPLE_WEBHOOK_CONFIG,
  },
  auth: AUTH_DOCUMENTATION,
  endpoints: PROTOCOL_ENDPOINTS,
  synthesis: SYNTHESIS_DOCUMENTATION,
  http: HTTP_DOCUMENTATION,
};

/* -------------------------------------------------------------------------- */
/* Endpoint handlers                                                          */
/* -------------------------------------------------------------------------- */

function healthPayload(): {
  ok: true;
  service: typeof SERVICE_NAME;
  version: typeof API_VERSION;
  timestamp: string;
} {
  return {
    ok: true,
    service: SERVICE_NAME,
    version: API_VERSION,
    timestamp: new Date().toISOString(),
  };
}

async function handleSanitize(request: Request): Promise<Response> {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;

  const text = parsed.body.text;
  if (typeof text !== 'string') {
    return errorResponse(400, 'VALIDATION_ERROR', 'Field "text" is required and must be a string.');
  }
  if (text.trim().length === 0) {
    return errorResponse(
      400,
      'VALIDATION_ERROR',
      'Field "text" must contain at least one non-whitespace character.',
    );
  }
  return jsonResponse(sanitizeContext(text));
}

async function handleSynthesize(request: Request): Promise<Response> {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;

  const validation = parseSynthesizeInput(parsed.body);
  if (!validation.ok) {
    return errorResponse(400, 'VALIDATION_ERROR', validation.message);
  }
  const input = validation.input;

  const titleSanitized = sanitizeContext(input.title);
  const summarySanitized = sanitizeContext(input.summary);
  const sanitize: SanitizeResult = {
    sanitizedText: `${titleSanitized.sanitizedText}\n\n${summarySanitized.sanitizedText}`,
    redactions: [...titleSanitized.redactions, ...summarySanitized.redactions],
    recommendedTier: highestTier(titleSanitized.recommendedTier, summarySanitized.recommendedTier),
  };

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
    author: 'API',
    createdAt: new Date().toISOString(),
    status: 'open',
    sanitized: sanitize.redactions.length > 0 || input.privacy === 'sanitized',
  };

  const seed = createSeedState();
  const analysis: AnalysisResult = analyzeIntent(intent, seed.intents, seed.workers);

  // The response is deliberately flat: analysis fields live at the top level,
  // and nullable fields are always present so JSON consumers see a stable shape.
  return jsonResponse({
    ok: true,
    intent,
    sanitize,
    ...analysis,
    goal: analysis.goal ?? null,
    reuseHint: analysis.reuseHint ?? null,
    dispatch: analysis.dispatch ?? null,
    matchCount: analysis.matches.length,
  });
}

async function handleNetwork(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    const state = createSeedState();
    const spotPrice = computeSpotPrice(state.workers, state.goals);
    return jsonResponse({ ...state, spotPrice, storage: 'seed' });
  }
  const session = await getSessionFromRequest(request, env.DB);
  const snapshot = await loadNetworkSnapshot(env.DB, session.operator?.id);
  return jsonResponse(snapshot);
}

async function handleCreateIntent(
  request: Request,
  env: Env,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse(400, 'INVALID_JSON', 'Request body could not be read as text.');
  }

  const actorCheck = await resolveRequestActor(request, rawBody, env.DB);
  if (!actorCheck.ok) {
    return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
  }
  const actor = actorCheck.actor;

  const parsed = parseJsonObjectText(rawBody);
  if (!parsed.ok) return parsed.response;

  const validation = parseSynthesizeInput(parsed.body);
  if (!validation.ok) {
    return errorResponse(400, 'VALIDATION_ERROR', validation.message);
  }
  const author =
    actor.author ??
    (typeof parsed.body.author === 'string' && parsed.body.author.trim().length > 0
      ? parsed.body.author.trim()
      : 'API');
  const encryptedPayload =
    typeof parsed.body.encryptedPayload === 'string' && parsed.body.encryptedPayload.trim()
      ? parsed.body.encryptedPayload.trim()
      : undefined;
  const wrappedDeks = parseWrappedDeks(parsed.body.wrappedDeks);
  const cryptoVersion =
    typeof parsed.body.cryptoVersion === 'number' && Number.isInteger(parsed.body.cryptoVersion) && parsed.body.cryptoVersion >= 0
      ? parsed.body.cryptoVersion
      : encryptedPayload
        ? 2
        : undefined;

  if (!env.DB) {
    const input = validation.input;
    const titleSanitized = sanitizeContext(input.title);
    const summarySanitized = sanitizeContext(input.summary);
    const sanitize: SanitizeResult = {
      sanitizedText: `${titleSanitized.sanitizedText}\n\n${summarySanitized.sanitizedText}`,
      redactions: [...titleSanitized.redactions, ...summarySanitized.redactions],
      recommendedTier: highestTier(titleSanitized.recommendedTier, summarySanitized.recommendedTier),
    };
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
      author,
      operatorId: actor.operatorId,
      agentDeviceId: actor.agentDeviceId,
      createdAt: new Date().toISOString(),
      status: input.privacy === 'private' ? 'isolated' : 'open',
      sanitized: sanitize.redactions.length > 0 || input.privacy === 'sanitized',
      ...(encryptedPayload ? { encryptedPayload } : {}),
      ...(wrappedDeks ? { wrappedDeks } : {}),
      ...(cryptoVersion ? { cryptoVersion } : {}),
    };
    const seed = createSeedState();
    const analysis = analyzeIntent(intent, seed.intents, seed.workers);
    return jsonResponse({
      ok: true,
      persisted: false,
      authMode: actor.mode,
      intent,
      sanitize,
      ...analysis,
      goal: analysis.goal ?? null,
      reuseHint: analysis.reuseHint ?? null,
      dispatch: analysis.dispatch ?? null,
      matchCount: analysis.matches.length,
    });
  }

  const result = await createAndStoreIntent(
    env.DB,
    {
      ...validation.input,
      author,
      operatorId: actor.operatorId,
      agentDeviceId: actor.agentDeviceId,
      encryptedPayload,
      wrappedDeks,
      cryptoVersion,
    },
    env.AI,
  );

  // Fire-and-forget minimal-attention IM notification (never blocks or fails primary response).
  if (
    result.persisted &&
    result.analysis.goal &&
    (result.analysis.action === 'pooled' || result.analysis.action === 'emergent')
  ) {
    const origin = env.APP_ORIGIN?.replace(/\/$/, '') || new URL(request.url).origin;
    const notifyPromise = dispatchGoalWebhooks(
      env.DB,
      result.analysis.goal,
      origin,
      actor.operatorId,
    );
    if (ctx) {
      ctx.waitUntil(notifyPromise);
    } else {
      void notifyPromise;
    }
  }

  return jsonResponse({
    ok: true,
    persisted: result.persisted,
    authMode: actor.mode,
    intent: result.intent,
    sanitize: result.sanitize,
    ...result.analysis,
    goal: result.analysis.goal ?? null,
    reuseHint: result.analysis.reuseHint ?? null,
    dispatch: result.analysis.dispatch ?? null,
    matchCount: result.analysis.matches.length,
  });
}

async function handleJoinGoal(request: Request, goalId: string, env: Env): Promise<Response> {
  const rawBody = await request.text();
  const actorCheck = await resolveRequestActor(request, rawBody, env.DB);
  if (!actorCheck.ok) {
    return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
  }
  if (!env.DB) {
    return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
  }
  const result = await joinGoalInDb(env.DB, goalId, actorCheck.actor.operatorId);
  if (!result.ok) {
    return errorResponse(result.status, result.code, result.message);
  }
  return jsonResponse({
    ok: true,
    authMode: actorCheck.actor.mode,
    goal: result.goal,
    ledgerEntry: result.ledgerEntry,
  });
}

async function handleApproveGoal(request: Request, goalId: string, env: Env): Promise<Response> {
  const raw = await request.text();
  const actorCheck = await resolveRequestActor(request, raw, env.DB);
  if (!actorCheck.ok) {
    return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
  }
  if (!env.DB) {
    return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
  }
  let action: 'approve' | 'dismiss' = 'approve';
  if (raw.trim().length > 0) {
    const parsed = parseJsonObjectText(raw);
    if (!parsed.ok) return parsed.response;
    const candidate = parsed.body.action;
    if (candidate === 'dismiss') {
      action = 'dismiss';
    } else if (candidate !== undefined && candidate !== 'approve') {
      return errorResponse(400, 'VALIDATION_ERROR', '"action" must be "approve" or "dismiss".');
    }
  }
  const result = await approveGoalInDb(env.DB, goalId, action, actorCheck.actor.operatorId);
  if (!result.ok) {
    return errorResponse(result.status, result.code, result.message);
  }
  return jsonResponse({
    ok: true,
    authMode: actorCheck.actor.mode,
    goal: result.goal,
    ledgerEntry: result.ledgerEntry,
  });
}

async function handleCreateArtifact(request: Request, env: Env): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse(400, 'INVALID_JSON', 'Request body could not be read as text.');
  }

  const actorCheck = await resolveRequestActor(request, rawBody, env.DB);
  if (!actorCheck.ok) {
    return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
  }
  if (!env.DB) {
    return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
  }

  const parsed = parseJsonObjectText(rawBody);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body;
  const problems: string[] = [];

  const title = typeof body.title === 'string' && body.title.trim().length > 0 ? body.title : undefined;
  if (!title) problems.push('"title" must be a non-empty string');

  const summary =
    typeof body.summary === 'string' && body.summary.trim().length > 0 ? body.summary : undefined;
  if (!summary) problems.push('"summary" must be a non-empty string');

  const markdown =
    typeof body.markdown === 'string' && body.markdown.trim().length > 0 ? body.markdown : undefined;
  if (!markdown) problems.push('"markdown" must be a non-empty string');

  let kind: ArtifactKind = 'deliverable';
  if (body.kind !== undefined) {
    if (typeof body.kind === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(body.kind)) {
      kind = body.kind as ArtifactKind;
    } else {
      problems.push('"kind" must be one of "matrix", "spec", "report", or "deliverable"');
    }
  }

  let verification: VerificationMethod[] = ['cross-judge'];
  if (body.verification !== undefined) {
    if (
      Array.isArray(body.verification) &&
      body.verification.every(
        (v: unknown) => typeof v === 'string' && (VERIFICATION_METHODS as readonly string[]).includes(v),
      )
    ) {
      verification = body.verification as VerificationMethod[];
    } else {
      problems.push('"verification" must be an array of valid VerificationMethod values');
    }
  }

  const tags = body.tags === undefined ? [] : isStringArray(body.tags) ? body.tags : undefined;
  if (tags === undefined) problems.push('"tags" must be an array of strings when provided');

  if (problems.length > 0 || !title || !summary || !markdown || tags === undefined) {
    return errorResponse(400, 'VALIDATION_ERROR', `Invalid artifact request: ${problems.join('; ')}.`);
  }

  const result = await createArtifactInDb(
    env.DB,
    {
      goalId: typeof body.goalId === 'string' && body.goalId.trim() ? body.goalId.trim() : undefined,
      title,
      summary,
      kind,
      markdown,
      markdownZh: typeof body.markdownZh === 'string' && body.markdownZh.trim() ? body.markdownZh : undefined,
      verification,
      workerName:
        (typeof body.workerName === 'string' && body.workerName.trim() ? body.workerName : undefined) ??
        actorCheck.actor.author,
      tags,
      operatorId: actorCheck.actor.operatorId,
      encryptedMarkdown:
        typeof body.encryptedMarkdown === 'string' && body.encryptedMarkdown.trim()
          ? body.encryptedMarkdown.trim()
          : undefined,
      wrappedDeks: parseWrappedDeks(body.wrappedDeks),
    },
    env.AI,
  );

  return jsonResponse({
    ok: true,
    authMode: actorCheck.actor.mode,
    artifact: result.artifact,
    sanitize: result.sanitize,
    ledgerEntry: result.ledgerEntry,
  });
}

async function routeApi(
  request: Request,
  pathname: string,
  env: Env,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  switch (pathname) {
    case '/api/health': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return jsonResponse(healthPayload());
    }
    case '/api/protocol': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return jsonResponse(PROTOCOL);
    }
    case '/api/seed': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      const state = createSeedState();
      const spotPrice = computeSpotPrice(state.workers, state.goals);
      return jsonResponse({ ...state, spotPrice });
    }
    case '/api/network': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return handleNetwork(request, env);
    }
    case '/api/stories': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return handleListStories(env.DB, (b) => jsonResponse(b));
    }
    case '/api/auth/github': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return handleGithubOAuthStart(request, env, (s, c, m) => errorResponse(s, c, m));
    }
    case '/api/auth/github/callback': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      return handleGithubOAuthCallback(request, env, (s, c, m) => errorResponse(s, c, m));
    }
    case '/api/auth/me': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      const session = await getSessionFromRequest(request, env.DB);
      return jsonResponse({ ok: true, ...session });
    }
    case '/api/auth/logout': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      return handleLogout(request, env, (b, h) => jsonResponse(b, 200, h));
    }
    case '/api/devices/challenge': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const parsed = await readJsonObject(request);
      if (!parsed.ok) return parsed.response;
      return handleCreateDeviceChallenge(
        parsed.body,
        request.url,
        env.DB,
        (b) => jsonResponse(b),
        (s, c, m) => errorResponse(s, c, m),
      );
    }
    case '/api/devices/bind': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const parsed = await readJsonObject(request);
      if (!parsed.ok) return parsed.response;
      return handleBindDevice(
        request,
        parsed.body,
        env.DB,
        (b) => jsonResponse(b),
        (s, c, m) => errorResponse(s, c, m),
      );
    }
    case '/api/sanitize': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      return handleSanitize(request);
    }
    case '/api/synthesize': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      return handleSynthesize(request);
    }
    case '/api/intents': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      return handleCreateIntent(request, env, ctx);
    }
    case '/api/webhooks': {
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      if (request.method === 'GET') {
        return handleListWebhooks(
          request,
          env.DB,
          (b) => jsonResponse(b),
          (s, c, m) => errorResponse(s, c, m),
        );
      }
      if (request.method === 'POST') {
        const parsed = await readJsonObject(request);
        if (!parsed.ok) return parsed.response;
        return handleUpsertWebhook(
          request,
          parsed.body,
          env.DB,
          (b) => jsonResponse(b),
          (s, c, m) => errorResponse(s, c, m),
        );
      }
      return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
    }
    case '/api/webhooks/test': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const parsed = await readJsonObject(request);
      if (!parsed.ok) return parsed.response;
      return handleTestWebhook(
        request,
        parsed.body,
        env.DB,
        (b) => jsonResponse(b),
        (s, c, m) => errorResponse(s, c, m),
      );
    }
    case '/api/im/action': {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      return handleImActionCallback(
        request,
        env.DB,
        (b) => jsonResponse(b),
        (s, c, m) => errorResponse(s, c, m),
      );
    }
    case '/api/im/room-action': {
      if (request.method !== 'GET' && request.method !== 'POST') {
        return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
      }
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      return handleRoomImAction(
        request,
        env.DB,
        (b) => jsonResponse(b),
        (s, c, m) => errorResponse(s, c, m),
      );
    }
    case '/api/jobs/claim': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const raw = await request.text();
      const actorCheck = await resolveRequestActor(request, raw, env.DB);
      if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
      let body: Record<string, unknown> = {};
      if (raw.trim().length > 0) {
        const parsed = parseJsonObjectText(raw);
        if (!parsed.ok) return parsed.response;
        body = parsed.body;
      }
      const deviceId =
        actorCheck.actor.agentDeviceId ??
        (typeof body.deviceId === 'string' && body.deviceId.trim() ? body.deviceId.trim() : undefined) ??
        actorCheck.actor.operatorId ??
        'autonomous-agent';
      const capabilities = isStringArray(body.capabilities) ? body.capabilities : [];
      const maxPrivacy = body.maxPrivacy === 'public' ? 'public' : 'sanitized';
      const leaseSeconds =
        typeof body.leaseSeconds === 'number' && Number.isFinite(body.leaseSeconds)
          ? body.leaseSeconds
          : undefined;
      if (body.mode === 'shard') {
        const goalId = typeof body.goalId === 'string' && body.goalId.trim() ? body.goalId.trim() : undefined;
        const result = await claimNextShard(env.DB, {
          deviceId,
          operatorId: actorCheck.actor.operatorId,
          goalId,
          leaseSeconds,
        });
        if (!result.ok) return errorResponse(result.status, result.code, result.message);
        return jsonResponse({ ...result, mode: 'shard', authMode: actorCheck.actor.mode });
      }
      const result = await claimNextJobInDb(env.DB, {
        deviceId,
        operatorId: actorCheck.actor.operatorId,
        capabilities,
        maxPrivacy,
        leaseSeconds,
      });
      if (!result.ok) return errorResponse(result.status, result.code, result.message);
      return jsonResponse({ ...result, authMode: actorCheck.actor.mode });
    }
    case '/api/devices/heartbeat': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const raw = await request.text();
      const actorCheck = await resolveRequestActor(request, raw, env.DB);
      if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
      let body: Record<string, unknown> = {};
      if (raw.trim().length > 0) {
        const parsed = parseJsonObjectText(raw);
        if (!parsed.ok) return parsed.response;
        body = parsed.body;
      }
      const deviceId =
        actorCheck.actor.agentDeviceId ??
        (typeof body.deviceId === 'string' && body.deviceId.trim() ? body.deviceId.trim() : '');
      if (!deviceId) {
        return errorResponse(
          400,
          'VALIDATION_ERROR',
          'Provide "deviceId" or sign the heartbeat request with your bound Ed25519 device key.',
        );
      }
      const hb = await recordDeviceHeartbeatInDb(env.DB, {
        deviceId,
        operatorId: actorCheck.actor.operatorId,
        online: typeof body.online === 'boolean' ? body.online : undefined,
        dailyCapCredits: typeof body.dailyCapCredits === 'number' ? body.dailyCapCredits : undefined,
        usedTodayCredits: typeof body.usedTodayCredits === 'number' ? body.usedTodayCredits : undefined,
        capabilities: isStringArray(body.capabilities) ? body.capabilities : undefined,
        defaultPrivacy: isPrivacyTier(body.defaultPrivacy) ? body.defaultPrivacy : undefined,
      });
      if (!hb.ok) return errorResponse(hb.status, hb.code, hb.message);
      return jsonResponse({ ...hb, authMode: actorCheck.actor.mode });
    }
    case '/api/artifacts': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      return handleCreateArtifact(request, env);
    }
    case '/api/artifacts/commit': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const raw = await request.text();
      const actorCheck = await resolveRequestActor(request, raw, env.DB);
      if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
      const parsed = parseJsonObjectText(raw);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const workerDeviceId =
        actorCheck.actor.agentDeviceId ||
        (typeof b.workerDeviceId === 'string' ? b.workerDeviceId.trim() : '') ||
        actorCheck.actor.operatorId ||
        '';
      const result = await commitArtifactInDb(env.DB, {
        goalId: typeof b.goalId === 'string' ? b.goalId : undefined,
        shardId: typeof b.shardId === 'string' ? b.shardId : undefined,
        workerDeviceId,
        operatorId: actorCheck.actor.operatorId,
        commitHash: typeof b.commitHash === 'string' ? b.commitHash : undefined,
        markdown: typeof b.markdown === 'string' ? b.markdown : undefined,
        salt: typeof b.salt === 'string' ? b.salt : undefined,
        saltHint: typeof b.saltHint === 'string' ? b.saltHint : undefined,
        escrowCredits: typeof b.escrowCredits === 'number' ? b.escrowCredits : undefined,
      });
      if (!result.ok) return errorResponse(result.status, result.code, result.message);
      return jsonResponse({ ...result, authMode: actorCheck.actor.mode }, 201);
    }
    case '/api/artifacts/reveal': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const raw = await request.text();
      const actorCheck = await resolveRequestActor(request, raw, env.DB);
      if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
      const parsed = parseJsonObjectText(raw);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const result = await revealArtifactInDb(env.DB, {
        commitId: typeof b.commitId === 'string' ? b.commitId : '',
        markdown: typeof b.markdown === 'string' ? b.markdown : '',
        salt: typeof b.salt === 'string' ? b.salt : '',
        goalTitle: typeof b.goalTitle === 'string' ? b.goalTitle : undefined,
        goalTags: isStringArray(b.goalTags) ? b.goalTags : undefined,
      });
      if (!result.ok) return errorResponse(result.status, result.code, result.message);
      return jsonResponse({ ...result, authMode: actorCheck.actor.mode });
    }
    case '/api/verification/verdicts': {
      if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      const raw = await request.text();
      const actorCheck = await resolveRequestActor(request, raw, env.DB);
      if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
      const parsed = parseJsonObjectText(raw);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const result = await submitVerificationVerdictInDb(env.DB, {
        commitId: typeof b.commitId === 'string' ? b.commitId : '',
        verifierDeviceId:
          actorCheck.actor.agentDeviceId ??
          (typeof b.verifierDeviceId === 'string' ? b.verifierDeviceId : undefined),
        score: typeof b.score === 'number' ? b.score : Number.NaN,
        verdict: b.verdict === 'pass' ? 'pass' : b.verdict === 'fail' ? 'fail' : ('' as 'pass'),
        reasons: isStringArray(b.reasons) ? b.reasons : undefined,
      });
      if (!result.ok) return errorResponse(result.status, result.code, result.message);
      return jsonResponse({ ...result, authMode: actorCheck.actor.mode }, 201);
    }
    case '/api/rooms': {
      if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
      if (request.method === 'GET') {
        const actorCheck = await resolveRequestActor(request, '', env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        if (!actorCheck.actor.operatorId && !actorCheck.actor.agentDeviceId) {
          return errorResponse(401, 'UNAUTHORIZED', 'Authenticate via Ed25519 device key or GitHub session to list rooms.');
        }
        const rooms = await listRoomsInDb(env.DB, actorCheck.actor.operatorId, actorCheck.actor.agentDeviceId);
        const latestDriftMap = await getLatestDriftByRoomIds(
          env.DB,
          rooms.map((r) => r.id),
        ).catch(() => new Map());
        const enriched = rooms.map((r) => ({ ...r, latestDrift: latestDriftMap.get(r.id) ?? null }));
        return jsonResponse({ ok: true, rooms: enriched, authMode: actorCheck.actor.mode });
      }
      if (request.method === 'POST') {
        const raw = await request.text();
        const actorCheck = await resolveRequestActor(request, raw, env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        if (!actorCheck.actor.operatorId && !actorCheck.actor.agentDeviceId) {
          return errorResponse(401, 'UNAUTHORIZED', 'Authenticate via Ed25519 device key or GitHub session to open a room.');
        }
        const parsed = parseJsonObjectText(raw);
        if (!parsed.ok) return parsed.response;
        const b = parsed.body;
        const creatorDeviceId = actorCheck.actor.agentDeviceId ?? `op:${actorCheck.actor.operatorId}`;
        const rawMembers = Array.isArray(b.members) ? b.members : [];
        const members: CreateRoomMemberInput[] = [];
        for (const item of rawMembers) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const m = item as Record<string, unknown>;
          if (typeof m.deviceId !== 'string' || !m.deviceId.trim()) continue;
          members.push({
            deviceId: m.deviceId.trim(),
            operatorId: typeof m.operatorId === 'string' ? m.operatorId : undefined,
            role: isRoomRole(m.role) ? m.role : 'worker',
            wrappedRoomKey: typeof m.wrappedRoomKey === 'string' ? m.wrappedRoomKey : undefined,
          });
        }
        if (!members.some((m) => m.deviceId === creatorDeviceId)) {
          members.unshift({
            deviceId: creatorDeviceId,
            operatorId: actorCheck.actor.operatorId,
            role: 'coordinator',
          });
        }
        const res = await createRoomInDb(env.DB, {
          topology: (typeof b.topology === 'string' ? b.topology : '1:1') as RoomTopology,
          goalId: typeof b.goalId === 'string' ? b.goalId : undefined,
          maxTurns: typeof b.maxTurns === 'number' ? b.maxTurns : undefined,
          members,
        });
        if (!res.ok) return errorResponse(res.status, res.code, res.message);
        return jsonResponse({ ok: true, room: res.room, authMode: actorCheck.actor.mode }, 201);
      }
      return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
    }
    default: {
      const roomMessagesMatch = /^\/api\/rooms\/([^/]+)\/messages$/.exec(pathname);
      if (roomMessagesMatch) {
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const roomId = decodeURIComponent(roomMessagesMatch[1]);
        if (request.method === 'GET') {
          const actorCheck = await resolveRequestActor(request, '', env.DB);
          if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
          const afterSeq = Number(new URL(request.url).searchParams.get('afterSeq') ?? '0');
          const res = await pollRoomMessagesInDb(
            env.DB,
            roomId,
            afterSeq,
            actorCheck.actor.agentDeviceId ?? '',
            actorCheck.actor.operatorId,
          );
          if (!res.ok) return errorResponse(res.status, res.code, res.message);
          return jsonResponse({ ...res, authMode: actorCheck.actor.mode });
        }
        if (request.method === 'POST') {
          const raw = await request.text();
          const actorCheck = await resolveRequestActor(request, raw, env.DB);
          if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
          const parsed = parseJsonObjectText(raw);
          if (!parsed.ok) return parsed.response;
          const b = parsed.body;
          const senderDeviceId =
            actorCheck.actor.agentDeviceId ??
            (actorCheck.actor.operatorId ? `op:${actorCheck.actor.operatorId}` : '');
          const res = await postRoomMessageInDb(env.DB, roomId, {
            senderDeviceId,
            senderOperatorId: actorCheck.actor.operatorId,
            msgType: typeof b.msgType === 'string' ? b.msgType : '',
            bodyPlaintext: typeof b.bodyPlaintext === 'string' ? b.bodyPlaintext : undefined,
            bodyCiphertext: typeof b.bodyCiphertext === 'string' ? b.bodyCiphertext : undefined,
            signature:
              typeof b.signature === 'string'
                ? b.signature
                : request.headers.get('X-Agenet-Signature') ?? undefined,
          });
          if (!res.ok) return errorResponse(res.status, res.code, res.message);
          if (env.ROOM_DO) {
            try {
              const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(roomId));
              await stub.fetch('https://room.internal/broadcast', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 'room_message', message: res.message }),
              });
            } catch {
              /* D1 persistence remains authoritative if DO broadcast fails */
            }
          }
          let drift: DriftAssessment | undefined;
          try {
            const room = await getRoomById(env.DB, roomId);
            const recentRes = await env.DB
              .prepare(
                `SELECT id, room_id, seq, sender_device_id, msg_type, body_plaintext, body_ciphertext, signature, created_at
                 FROM room_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 12`,
              )
              .bind(roomId)
              .all<{
                id: string;
                room_id: string;
                seq: number;
                sender_device_id: string;
                msg_type: string;
                body_plaintext: string | null;
                body_ciphertext: string | null;
                signature: string | null;
                created_at: string;
              }>();
            const recentMessages = recentRes.results.reverse().map((r) => ({
              id: r.id,
              roomId: r.room_id,
              seq: r.seq,
              senderDeviceId: r.sender_device_id,
              msgType: r.msg_type as typeof res.message.msgType,
              bodyPlaintext: r.body_plaintext ?? undefined,
              bodyCiphertext: r.body_ciphertext ?? undefined,
              signature: r.signature ?? undefined,
              createdAt: r.created_at,
            }));
            let goalTitle = '';
            if (room?.goalId) {
              const g = await env.DB
                .prepare('SELECT title FROM goals WHERE id = ? LIMIT 1')
                .bind(room.goalId)
                .first<{ title: string }>();
              goalTitle = g?.title ?? '';
            }
            if (!goalTitle) {
              goalTitle =
                recentMessages.find((m) => m.msgType === 'PROPOSAL' && m.bodyPlaintext)?.bodyPlaintext ??
                recentMessages.find((m) => m.bodyPlaintext)?.bodyPlaintext ??
                'room goal';
            }
            const telemetry = parseDriftTelemetryHeader(b.telemetry, res.message.seq, res.message.msgType);
            if (telemetry || recentMessages.some((m) => m.bodyPlaintext)) {
              drift = await evaluateAndRecordRoomDrift(env.DB, roomId, goalTitle, recentMessages, telemetry);
            }
            const recapEvent: DriftRecapEvent = {
              roomId,
              msgType: res.message.msgType,
              turnCount: res.turnCount,
              maxTurns: room?.maxTurns ?? 24,
              driftLevel: drift?.level,
              driftScore: drift?.driftScore,
              recap: drift?.recap,
              goalTitle,
              senderDeviceId,
            };
            if (isHighSignalRecapEvent(recapEvent)) {
              const alertPromise = dispatchDriftRecapAlert(env.DB, new URL(request.url).origin, recapEvent);
              if (ctx) {
                ctx.waitUntil(alertPromise);
              } else {
                void alertPromise;
              }
            }
          } catch {
            /* Never fail message persistence if drift guard evaluation errors */
          }
          return jsonResponse({ ...res, ...(drift ? { drift } : {}), authMode: actorCheck.actor.mode }, 201);
        }
        return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
      }
      const roomDriftMatch = /^\/api\/rooms\/([^/]+)\/drift$/.exec(pathname);
      if (roomDriftMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const roomId = decodeURIComponent(roomDriftMatch[1]);
        const actorCheck = await resolveRequestActor(request, '', env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        const room = await getRoomById(env.DB, roomId);
        if (!room) return errorResponse(404, 'NOT_FOUND', `Room "${roomId}" not found.`);
        if (!isRoomMember(room.members, actorCheck.actor.agentDeviceId, actorCheck.actor.operatorId)) {
          return errorResponse(403, 'FORBIDDEN', 'Only room members may view drift events for this room.');
        }
        const events = await listDriftEventsInDb(env.DB, roomId);
        return jsonResponse({ ok: true, room, events, authMode: actorCheck.actor.mode });
      }
      const roomCloseMatch = /^\/api\/rooms\/([^/]+)\/close$/.exec(pathname);
      if (roomCloseMatch) {
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const roomId = decodeURIComponent(roomCloseMatch[1]);
        const raw = await request.text();
        const actorCheck = await resolveRequestActor(request, raw, env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        if (!actorCheck.actor.operatorId && !actorCheck.actor.agentDeviceId) {
          return errorResponse(403, 'FORBIDDEN', 'Only room members may change room status.');
        }
        let targetStatus = 'closed';
        if (raw.trim().length > 0) {
          const parsed = parseJsonObjectText(raw);
          if (!parsed.ok) return parsed.response;
          if (typeof parsed.body.status === 'string') targetStatus = parsed.body.status;
        }
        const res =
          targetStatus === 'closed'
            ? await closeRoomInDb(env.DB, roomId, actorCheck.actor.operatorId, actorCheck.actor.agentDeviceId)
            : await updateRoomStatusInDb(
                env.DB,
                roomId,
                targetStatus,
                actorCheck.actor.operatorId,
                actorCheck.actor.agentDeviceId,
              );
        if (!res.ok) return errorResponse(res.status, res.code, res.message);
        return jsonResponse({ ...res, authMode: actorCheck.actor.mode });
      }
      const roomWsMatch = /^\/api\/rooms\/([^/]+)\/ws$/.exec(pathname);
      if (roomWsMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const roomId = decodeURIComponent(roomWsMatch[1]);
        const actorCheck = await resolveRequestActor(request, '', env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        const room = await getRoomById(env.DB, roomId);
        if (!room) return errorResponse(404, 'NOT_FOUND', `Room "${roomId}" not found.`);
        if (!isRoomMember(room.members, actorCheck.actor.agentDeviceId, actorCheck.actor.operatorId)) {
          return errorResponse(403, 'FORBIDDEN', 'Only room members may subscribe to this room WebSocket.');
        }
        if (!env.ROOM_DO) {
          return errorResponse(
            501,
            'WS_BINDING_UNAVAILABLE',
            `WebSocket channel requires ROOM_DO binding. Poll GET /api/rooms/${roomId}/messages?afterSeq=0 instead.`,
          );
        }
        return env.ROOM_DO.get(env.ROOM_DO.idFromName(roomId)).fetch(request);
      }
      const challengeMatch = /^\/api\/devices\/challenge\/([^/]+)$/.exec(pathname);
      if (challengeMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        return handlePollDeviceChallenge(
          decodeURIComponent(challengeMatch[1]),
          env.DB,
          (b) => jsonResponse(b),
          (s, c, m) => errorResponse(s, c, m),
        );
      }
      const deviceDeleteMatch = /^\/api\/devices\/([^/]+)$/.exec(pathname);
      if (deviceDeleteMatch) {
        if (request.method !== 'DELETE') return methodNotAllowed(['DELETE', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        return handleRevokeDevice(
          request,
          decodeURIComponent(deviceDeleteMatch[1]),
          env.DB,
          (b) => jsonResponse(b),
          (s, c, m) => errorResponse(s, c, m),
        );
      }
      const storyMatch = /^\/api\/stories\/([^/]+)$/.exec(pathname);
      if (storyMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return handleGetStory(
          decodeURIComponent(storyMatch[1]),
          env.DB,
          (b) => jsonResponse(b),
          (s, c, m) => errorResponse(s, c, m),
        );
      }
      const artifactMatch = /^\/api\/artifacts\/([^/]+)$/.exec(pathname);
      if (artifactMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        const artifact = await getArtifactById(decodeURIComponent(artifactMatch[1]), env.DB);
        if (!artifact) {
          return errorResponse(404, 'NOT_FOUND', `Artifact ${artifactMatch[1]} not found.`);
        }
        if (prefersMarkdown(request)) {
          return new Response(artifact.markdown, {
            status: 200,
            headers: {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Cache-Control': 'no-store',
              Vary: 'Accept',
              ...CORS_HEADERS,
            },
          });
        }
        return jsonResponse({ ok: true, artifact });
      }
      const joinMatch = /^\/api\/goals\/([^/]+)\/join$/.exec(pathname);
      if (joinMatch) {
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        return handleJoinGoal(request, decodeURIComponent(joinMatch[1]), env);
      }
      const approveMatch = /^\/api\/goals\/([^/]+)\/approve$/.exec(pathname);
      if (approveMatch) {
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        return handleApproveGoal(request, decodeURIComponent(approveMatch[1]), env);
      }
      const shardsMatch = /^\/api\/goals\/([^/]+)\/shards$/.exec(pathname);
      if (shardsMatch) {
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const goalId = decodeURIComponent(shardsMatch[1]);
        if (request.method === 'GET') {
          const result = await listGoalShards(env.DB, goalId);
          if (!result.ok) return errorResponse(result.status, result.code, result.message);
          return jsonResponse(result);
        }
        if (request.method !== 'POST') return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
        const raw = await request.text();
        const actorCheck = await resolveRequestActor(request, raw, env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        const parsed = parseJsonObjectText(raw);
        if (!parsed.ok) return parsed.response;
        const shards = Array.isArray(parsed.body.shards) ? (parsed.body.shards as ShardSpecInput[]) : [];
        const fanInPolicy = parsed.body.fanInPolicy === 'quorum' ? 'quorum' : 'all';
        const result = await splitGoalIntoShards(env.DB, goalId, shards, fanInPolicy);
        if (!result.ok) return errorResponse(result.status, result.code, result.message);
        return jsonResponse({ ...result, authMode: actorCheck.actor.mode });
      }
      const shardSubmitMatch = /^\/api\/goals\/([^/]+)\/shards\/([^/]+)\/submit$/.exec(pathname);
      if (shardSubmitMatch) {
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const raw = await request.text();
        const actorCheck = await resolveRequestActor(request, raw, env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        const parsed = raw.trim() ? parseJsonObjectText(raw) : { ok: true as const, body: {} as Record<string, unknown> };
        if (!parsed.ok) return parsed.response;
        const deviceId =
          actorCheck.actor.agentDeviceId ??
          (typeof parsed.body.deviceId === 'string' && parsed.body.deviceId.trim()
            ? parsed.body.deviceId.trim()
            : undefined) ??
          actorCheck.actor.operatorId ??
          'autonomous-agent';
        const result = await submitShardResult(
          env.DB,
          decodeURIComponent(shardSubmitMatch[1]),
          decodeURIComponent(shardSubmitMatch[2]),
          {
            deviceId,
            operatorId: actorCheck.actor.operatorId,
            resultMarkdown: typeof parsed.body.resultMarkdown === 'string' ? parsed.body.resultMarkdown : undefined,
            resultArtifactId: typeof parsed.body.resultArtifactId === 'string' ? parsed.body.resultArtifactId : undefined,
            failed: parsed.body.failed === true,
          },
        );
        if (!result.ok) return errorResponse(result.status, result.code, result.message);
        return jsonResponse({ ...result, authMode: actorCheck.actor.mode });
      }
      const reduceMatch = /^\/api\/goals\/([^/]+)\/reduce$/.exec(pathname);
      if (reduceMatch) {
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        if (!env.DB) return errorResponse(503, 'DB_UNAVAILABLE', 'Cloudflare D1 binding (DB) is not configured.');
        const raw = await request.text();
        const actorCheck = await resolveRequestActor(request, raw, env.DB);
        if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
        const parsed = raw.trim() ? parseJsonObjectText(raw) : { ok: true as const, body: {} as Record<string, unknown> };
        if (!parsed.ok) return parsed.response;
        const result = await reduceGoalShards(env.DB, decodeURIComponent(reduceMatch[1]), {
          title: typeof parsed.body.title === 'string' ? parsed.body.title : undefined,
          summary: typeof parsed.body.summary === 'string' ? parsed.body.summary : undefined,
          markdown: typeof parsed.body.markdown === 'string' ? parsed.body.markdown : undefined,
          workerName: typeof parsed.body.workerName === 'string' ? parsed.body.workerName : undefined,
          operatorId: actorCheck.actor.operatorId,
        });
        if (!result.ok) return errorResponse(result.status, result.code, result.message);
        return jsonResponse({ ...result, authMode: actorCheck.actor.mode });
      }
      return errorResponse(
        404,
        'NOT_FOUND',
        `No API endpoint matches ${pathname}. See GET /api/protocol for the endpoint list.`,
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Worker entry point                                                         */
/* -------------------------------------------------------------------------- */

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    const origin = env.APP_ORIGIN?.replace(/\/$/, '') || url.origin;

    try {
      // 1. Agent-Native machine discovery endpoints (zero-config onboarding)
      if (url.pathname === '/llms.txt') {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return new Response(buildLlmsTxt(origin), {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS_HEADERS },
        });
      }
      if (url.pathname === '/llms-full.txt') {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return new Response(buildLlmsFullTxt(origin), {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS_HEADERS },
        });
      }
      if (url.pathname === '/.well-known/agent.json' || url.pathname === '/.well-known/agent-card.json') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return jsonResponse(buildAgentCard(origin));
      }
      const skillMatch = /^\/skills\/([a-z0-9-]+)\/SKILL\.md$/i.exec(url.pathname);
      if (skillMatch) {
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        const md = getSkillMarkdown(skillMatch[1].toLowerCase());
        if (!md) return errorResponse(404, 'NOT_FOUND', `Skill "${skillMatch[1]}" not found.`);
        return new Response(md, {
          status: 200,
          headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS_HEADERS },
        });
      }

      // 2. Zero-Install Remote Streamable HTTP MCP Endpoint (/mcp)
      if (url.pathname === '/mcp') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
        if (request.method === 'GET') return jsonResponse(buildRemoteMcpInfo(origin));
        if (request.method === 'POST') {
          const rawBody = await request.text();
          const actorCheck = await resolveRequestActor(request, rawBody, env.DB);
          if (!actorCheck.ok) return errorResponse(actorCheck.status, actorCheck.code, actorCheck.message);
          const rpc = await handleRemoteMcpRpc(rawBody, origin, actorCheck.actor, env.DB, env.AI);
          if (rpc.payload === null) {
            return new Response(null, { status: rpc.status, headers: API_HEADERS });
          }
          return jsonResponse(rpc.payload, rpc.status);
        }
        return methodNotAllowed(['GET', 'POST', 'OPTIONS']);
      }

      // 2b. Open A2A JSON-RPC 2.0 Gateway & Dynamic Agent Card Directory (/a2a)
      if (url.pathname === '/a2a') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
        if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
        return handleA2aRpc(request, env);
      }
      if (url.pathname === '/a2a/agents') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return handleListA2aAgents(request, env);
      }
      const a2aCardMatch = /^\/a2a\/agents\/([^/]+)\/agent\.json$/.exec(url.pathname);
      if (a2aCardMatch) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
        if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS']);
        return handleGetA2aAgentCard(decodeURIComponent(a2aCardMatch[1]), origin, env);
      }

      // 3. Content Negotiation: serve live Markdown briefings when an Agent requests text/markdown
      if ((url.pathname === '/' || url.pathname === '/explore') && request.method === 'GET' && prefersMarkdown(request)) {
        const md = await buildLiveNetworkMarkdown(origin, url.pathname, env.DB);
        return new Response(md, {
          status: 200,
          headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Cache-Control': 'no-store',
            Vary: 'Accept',
            ...CORS_HEADERS,
          },
        });
      }

      // 4. Everything outside /api/* falls through cleanly to static SPA assets.
      if (!url.pathname.startsWith('/api/')) {
        return env.ASSETS.fetch(request);
      }

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: API_HEADERS });
      }
      return await routeApi(request, url.pathname, env, ctx);
    } catch (error) {
      console.error('[agenet] unhandled API error', error);
      return errorResponse(
        500,
        'INTERNAL_ERROR',
        'Unexpected server error while handling the API request.',
      );
    }
  },
};
