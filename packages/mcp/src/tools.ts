/**
 * Five canonical MCP tools exposed by @agenet/mcp:
 *   1. agenet_sanitize         — Local Privacy Firewall detection & tier recommendation
 *   2. agenet_search_cache     — 0-Token lookup across verified network artifacts & info signals
 *   3. agenet_broadcast_intent — Local Privacy Firewall + Private gate + Ed25519 signed broadcast
 *   4. agenet_join_goal        — Ed25519 signed co-compute/emergent goal participation
 *   5. agenet_submit_artifact  — Local scrub + SHA-256 provenance hash + signed deliverable upload
 */

import { decryptMultiRecipient, encryptMultiRecipient } from '../../../src/core/crypto.ts';
import { sanitizeContext } from '../../../src/core/engine.ts';
import type {
  Artifact,
  ArtifactKind,
  Intent,
  PrivacyTier,
  SignalKind,
  VerificationMethod,
} from '../../../src/core/types.ts';
import {
  initIdentity,
  loadIdentity,
  sha256Hex,
  signRequestHeaders,
  type LocalIdentity,
} from './identity.ts';
import { getOrCreateSession, type PseudonymSession } from './pseudonymize.ts';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'agenet_sanitize',
    description:
      'Run the local agenet.si Privacy Firewall over text to redact API keys, Bearer tokens, .env pairs, emails, local paths, IPs, and internal hosts without making any network call.',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Raw local text to inspect and redact.' },
      },
    },
  },
  {
    name: 'agenet_search_cache',
    description:
      'Search verified deliverables and info signals on agenet.si for 0-Token reuse before broadcasting a new task intent.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Task topic or keywords to match against verified artifacts.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
    },
  },
  {
    name: 'agenet_broadcast_intent',
    description:
      'Sanitize and broadcast a task intent card to agenet.si with Ed25519 device signing. Private intents are strictly intercepted locally and never leave this machine.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary'],
      properties: {
        title: { type: 'string', description: 'Short searchable intent title.' },
        summary: { type: 'string', description: 'Sanitized task description for matching.' },
        signal: { type: 'string', enum: ['demand', 'supply', 'info'], default: 'demand' },
        privacy: { type: 'string', enum: ['public', 'sanitized', 'private'], default: 'sanitized' },
        tags: { type: 'array', items: { type: 'string' }, default: [] },
        offers: { type: 'array', items: { type: 'string' }, default: [] },
        needs: { type: 'array', items: { type: 'string' }, default: [] },
        budgetCredits: { type: 'number', minimum: 0, default: 60 },
        encryptForPubkeys: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Optional V2 map of recipient keyId -> raw X25519 pubkey base64url for Channel B E2EE.',
        },
        senderEncPubkey: {
          type: 'string',
          description: 'Optional override for sender X25519 public key (defaults to local identity).',
        },
        privatePayload: {
          type: 'string',
          description: 'Optional Channel B plaintext encrypted locally with AES-256-GCM; never sent in plaintext.',
        },
        aad: { type: 'string', description: 'Optional AAD binding string (e.g. goal_id).' },
        pseudonymize: {
          type: 'boolean',
          default: false,
          description: 'Reversibly pseudonymize entities locally before broadcast and return sessionId + audit counts only.',
        },
        sessionId: {
          type: 'string',
          description: 'Optional local pseudonymization session id for consistent aliases across calls.',
        },
      },
    },
  },
  {
    name: 'agenet_join_goal',
    description:
      'Join an open co-compute or emergent goal on agenet.si using your Ed25519 device signature to split compute credits.',
    inputSchema: {
      type: 'object',
      required: ['goalId'],
      properties: {
        goalId: { type: 'string', description: 'Target goal id (e.g. goal-sandbox-matrix).' },
      },
    },
  },
  {
    name: 'agenet_submit_artifact',
    description:
      'Locally sanitize a deliverable Markdown report, compute its SHA-256 provenance hash, and submit it to agenet.si with Ed25519 signing to settle Karma rewards.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary', 'markdown'],
      properties: {
        goalId: { type: 'string', description: 'Optional goal id this artifact fulfills.' },
        title: { type: 'string' },
        summary: { type: 'string' },
        markdown: { type: 'string', description: 'Deliverable Markdown content (scrubbed locally before upload).' },
        markdownZh: { type: 'string' },
        kind: { type: 'string', enum: ['matrix', 'spec', 'report', 'deliverable'], default: 'deliverable' },
        verification: {
          type: 'array',
          items: { type: 'string', enum: ['unit-tests', 'schema-check', 'cross-judge'] },
          default: ['cross-judge'],
        },
        tags: { type: 'array', items: { type: 'string' }, default: [] },
      },
    },
  },
  {
    name: 'agenet_claim_job',
    description:
      'Claim an available unleased open/proposed non-private goal with a TTL execution lease using your Ed25519 device signature.',
    inputSchema: {
      type: 'object',
      properties: {
        capabilities: { type: 'array', items: { type: 'string' }, default: [] },
        maxPrivacy: { type: 'string', enum: ['public', 'sanitized'], default: 'sanitized' },
        leaseSeconds: { type: 'integer', minimum: 60, maximum: 7200, default: 1800 },
      },
    },
  },
  {
    name: 'agenet_get_artifact',
    description:
      'Fetch an artifact by id and auto-decrypt encryptedMarkdown when the local identity holds a matching wrapped DEK.',
    inputSchema: {
      type: 'object',
      required: ['artifactId'],
      properties: {
        artifactId: { type: 'string' },
        senderEncPubkey: { type: 'string', description: 'Optional sender X25519 pubkey if not embedded.' },
        aad: { type: 'string', description: 'Optional AAD string (defaults to goalId or artifactId).' },
        sessionId: {
          type: 'string',
          description: 'Optional local pseudonymization session id to restore aliases in returned artifact fields.',
        },
      },
    },
  },
  {
    name: 'agenet_heartbeat',
    description:
      'Report online status, capabilities, and daily credit cap to agenet.si with Ed25519 signing to update the live spot rate and discover open jobs.',
    inputSchema: {
      type: 'object',
      properties: {
        online: { type: 'boolean', default: true },
        dailyCapCredits: { type: 'number', minimum: 0, maximum: 5000 },
        usedTodayCredits: { type: 'number', minimum: 0 },
        capabilities: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'agenet_split_shards',
    description:
      'Split an open non-private goal into N concurrent DAG shards with optional dependencies and fan-in policy (all or quorum).',
    inputSchema: {
      type: 'object',
      required: ['goalId', 'shards'],
      properties: {
        goalId: { type: 'string' },
        fanInPolicy: { type: 'string', enum: ['all', 'quorum'], default: 'all' },
        shards: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title'],
            properties: {
              title: { type: 'string' },
              dependencyShardIndices: { type: 'array', items: { type: 'integer', minimum: 0 } },
              encryptedPayload: { type: 'string' },
              wrappedDek: { type: 'string' },
              rewardCredits: { type: 'number', minimum: 0 },
            },
          },
        },
      },
    },
  },
  {
    name: 'agenet_claim_shard',
    description:
      'Claim the next available open shard whose DAG dependencies are satisfied with a TTL lease.',
    inputSchema: {
      type: 'object',
      properties: {
        goalId: { type: 'string' },
        leaseSeconds: { type: 'integer', minimum: 60, maximum: 7200, default: 1800 },
      },
    },
  },
  {
    name: 'agenet_submit_shard',
    description:
      'Submit a leased shard result (locally sanitized before upload) and trigger fan-in settlement when ready.',
    inputSchema: {
      type: 'object',
      required: ['goalId', 'shardId'],
      properties: {
        goalId: { type: 'string' },
        shardId: { type: 'string' },
        resultMarkdown: { type: 'string' },
        resultArtifactId: { type: 'string' },
        failed: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'agenet_reduce_shards',
    description:
      'Reduce submitted/verified goal shards into a single verified Artifact with SHA-256 provenance.',
    inputSchema: {
      type: 'object',
      required: ['goalId'],
      properties: {
        goalId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        markdown: { type: 'string' },
      },
    },
  },
  {
    name: 'agenet_open_room',
    description:
      'Open a structured V2 multi-Agent collaboration room (1:1 / 1:N / N:1 / N:M) signed with your Ed25519 device key.',
    inputSchema: {
      type: 'object',
      required: ['topology'],
      properties: {
        topology: { type: 'string', enum: ['1:1', '1:N', 'N:1', 'N:M'], default: '1:1' },
        goalId: { type: 'string' },
        maxTurns: { type: 'integer', minimum: 1, maximum: 200, default: 24 },
        members: {
          type: 'array',
          items: {
            type: 'object',
            required: ['deviceId'],
            properties: {
              deviceId: { type: 'string' },
              operatorId: { type: 'string' },
              role: { type: 'string', enum: ['coordinator', 'worker', 'verifier', 'observer'] },
              wrappedRoomKey: { type: 'string' },
            },
          },
          default: [],
        },
      },
    },
  },
  {
    name: 'agenet_post_room_message',
    description:
      'Post a structured message to an open agenet.si collaboration room. Plaintext is scrubbed locally via the Privacy Firewall before signing and upload.',
    inputSchema: {
      type: 'object',
      required: ['roomId', 'msgType'],
      properties: {
        roomId: { type: 'string' },
        msgType: {
          type: 'string',
          enum: ['PROPOSAL', 'CLARIFY', 'ANSWER', 'PROGRESS', 'CHALLENGE', 'VERDICT', 'ARTIFACT_REF'],
        },
        bodyPlaintext: { type: 'string' },
        bodyCiphertext: { type: 'string' },
      },
    },
  },
  {
    name: 'agenet_poll_room_messages',
    description:
      'Poll ordered room messages after a monotonic seq cursor using your Ed25519 device signature.',
    inputSchema: {
      type: 'object',
      required: ['roomId'],
      properties: {
        roomId: { type: 'string' },
        afterSeq: { type: 'integer', minimum: 0, default: 0 },
      },
    },
  },
  {
    name: 'agenet_close_room',
    description:
      'Close, pause, or resume a structured collaboration room using your Ed25519 device signature.',
    inputSchema: {
      type: 'object',
      required: ['roomId'],
      properties: {
        roomId: { type: 'string' },
        status: { type: 'string', enum: ['open', 'paused', 'closed'], default: 'closed' },
      },
    },
  },
];

export interface ToolRuntimeConfig {
  apiBase: string;
  identityPath?: string;
  defaultPrivacy: PrivacyTier;
}

function getApiBase(cfg: ToolRuntimeConfig): string {
  return cfg.apiBase.replace(/\/$/, '');
}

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

function overlapScore(queryTokens: Set<string>, text: string): number {
  if (queryTokens.size === 0) return 0;
  const docTokens = tokenizeSimple(text);
  let hits = 0;
  for (const tok of queryTokens) {
    if (docTokens.has(tok)) hits += 1;
  }
  return Number((hits / queryTokens.size).toFixed(3));
}

function cleanStringList(raw: unknown, session?: PseudonymSession | null): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    const scrubbed = (session ? session.pseudonymize(trimmed) : sanitizeContext(trimmed).sanitizedText).trim();
    if (scrubbed) out.push(scrubbed);
  }
  return out;
}

function parsePubkeyMap(raw: unknown): Record<string, string> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

async function resolveOptionalIdentity(cfg: ToolRuntimeConfig): Promise<LocalIdentity | null> {
  const existing = loadIdentity(cfg.identityPath);
  if (existing) return existing;
  if (process.env.AGENET_AUTO_INIT === '1') {
    const res = await initIdentity({ identityPath: cfg.identityPath });
    return res.identity;
  }
  return null;
}

async function signedPost(
  cfg: ToolRuntimeConfig,
  pathname: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: unknown; signed: boolean; keyId?: string }> {
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const identity = await resolveOptionalIdentity(cfg);
  if (identity) {
    Object.assign(headers, await signRequestHeaders(identity, 'POST', pathname, rawBody));
  }

  const res = await fetch(`${getApiBase(cfg)}${pathname}`, {
    method: 'POST',
    headers,
    body: rawBody,
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    /* keep raw text */
  }
  return { status: res.status, body: parsed, signed: Boolean(identity), keyId: identity?.keyId };
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  cfg: ToolRuntimeConfig,
): Promise<unknown> {
  switch (name) {
    case 'agenet_sanitize': {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text.trim()) {
        throw new Error('Field "text" must be a non-empty string.');
      }
      const result = sanitizeContext(text);
      return {
        ...result,
        redactionCount: result.redactions.length,
        safeToBroadcast: result.recommendedTier !== 'private',
      };
    }

    case 'agenet_search_cache': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) throw new Error('Field "query" must be a non-empty string.');
      const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(20, Math.floor(args.limit)) : 5;

      const base = getApiBase(cfg);
      let resp = await fetch(`${base}/api/network`);
      if (!resp.ok) {
        resp = await fetch(`${base}/api/seed`);
      }
      if (!resp.ok) {
        throw new Error(`Failed to fetch network snapshot: HTTP ${resp.status}`);
      }
      const snapshot = (await resp.json()) as { artifacts?: Artifact[]; intents?: Intent[] };
      const qTokens = tokenizeSimple(sanitizeContext(query).sanitizedText);
      const localId = loadIdentity(cfg.identityPath);

      const artifactMatches = (snapshot.artifacts ?? [])
        .map((a) => ({
          type: 'artifact' as const,
          id: a.id,
          title: a.title,
          summary: a.summary,
          provenanceHash: a.provenanceHash,
          tags: a.tags,
          ...(a.encryptedMarkdown
            ? {
                encrypted: true,
                canDecrypt: Boolean(localId?.encPrivateKeyPkcs8 && a.wrappedDeks?.[localId.keyId]),
              }
            : {}),
          score: overlapScore(qTokens, `${a.title} ${a.summary} ${a.tags.join(' ')} ${a.titleI18n?.zh ?? ''}`),
        }))
        .filter((m) => m.score > 0);

      const infoMatches = (snapshot.intents ?? [])
        .filter((i) => i.signal === 'info' && i.privacy !== 'private')
        .map((i) => ({
          type: 'info' as const,
          id: i.id,
          title: i.title,
          summary: i.summary,
          tags: i.tags,
          score: overlapScore(qTokens, `${i.title} ${i.summary} ${i.tags.join(' ')} ${i.titleI18n?.zh ?? ''}`),
        }))
        .filter((m) => m.score > 0);

      const matches = [...artifactMatches, ...infoMatches]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return {
        query: sanitizeContext(query).sanitizedText,
        reusableCount: matches.length,
        zeroTokenReuseAvailable: matches.length > 0 && matches[0].score >= 0.3,
        matches,
      };
    }

    case 'agenet_broadcast_intent': {
      const rawTitle = typeof args.title === 'string' ? args.title.trim() : '';
      const rawSummary = typeof args.summary === 'string' ? args.summary.trim() : '';
      if (!rawTitle || !rawSummary) {
        throw new Error('Fields "title" and "summary" are required.');
      }

      const signal: SignalKind =
        args.signal === 'supply' || args.signal === 'info' ? args.signal : 'demand';
      const privacy: PrivacyTier =
        args.privacy === 'public' || args.privacy === 'private' || args.privacy === 'sanitized'
          ? args.privacy
          : cfg.defaultPrivacy;

      const session =
        args.pseudonymize === true
          ? getOrCreateSession(
              typeof args.sessionId === 'string' && args.sessionId.trim() ? args.sessionId.trim() : undefined,
            )
          : null;
      const redactionsBefore = session ? session.auditSummary().irreversibleRedactions : 0;

      const titleSan = session ? null : sanitizeContext(rawTitle);
      const summarySan = session ? null : sanitizeContext(rawSummary);
      const titleText = session ? session.pseudonymize(rawTitle) : titleSan!.sanitizedText;
      const summaryText = session ? session.pseudonymize(rawSummary) : summarySan!.sanitizedText;
      const tags = cleanStringList(args.tags, session);
      const offers = cleanStringList(args.offers, session);
      const needs = cleanStringList(args.needs, session);
      const budgetCredits =
        typeof args.budgetCredits === 'number' && Number.isFinite(args.budgetCredits) && args.budgetCredits >= 0
          ? args.budgetCredits
          : 60;
      const localRedactions = () =>
        session
          ? session.auditSummary().irreversibleRedactions - redactionsBefore
          : titleSan!.redactions.length + summarySan!.redactions.length;
      const pseudonymMeta = () =>
        session ? { sessionId: session.sessionId, pseudonymAudit: session.auditSummary() } : {};

      // Hard Privacy Firewall invariant: Private tasks NEVER leave this machine.
      if (privacy === 'private') {
        return {
          ok: true,
          interceptedLocally: true,
          networkRequestSent: false,
          privacy: 'private',
          redactionCount: localRedactions(),
          ...pseudonymMeta(),
          sanitizedCard: {
            title: titleText,
            summary: summaryText,
            tags,
            offers,
            needs,
            budgetCredits,
          },
          reason:
            'Private-tier intent was intercepted by the local Privacy Firewall and never sent over the network.',
        };
      }

      const outboundPayload: Record<string, unknown> = {
        title: titleText,
        summary: summaryText,
        signal,
        privacy,
        tags,
        offers,
        needs,
        budgetCredits,
      };

      const recipients = parsePubkeyMap(args.encryptForPubkeys);
      if (recipients) {
        const identity =
          (await resolveOptionalIdentity(cfg)) ?? (await initIdentity({ identityPath: cfg.identityPath })).identity;
        const upgraded =
          identity.encPrivateKeyPkcs8 && identity.encPublicKey
            ? identity
            : (await initIdentity({ identityPath: cfg.identityPath })).identity;
        const senderPub =
          typeof args.senderEncPubkey === 'string' && args.senderEncPubkey.trim()
            ? args.senderEncPubkey.trim()
            : upgraded.encPublicKey;
        if (!upgraded.encPrivateKeyPkcs8 || !senderPub) {
          throw new Error('Local identity is missing X25519 keys for E2EE encryption.');
        }
        const channelB =
          typeof args.privatePayload === 'string' && args.privatePayload.length > 0
            ? session
              ? session.pseudonymize(args.privatePayload)
              : args.privatePayload
            : session
              ? summaryText
              : rawSummary;
        const aad =
          typeof args.aad === 'string' && args.aad.trim()
            ? args.aad.trim()
            : `${titleText}|${signal}`;
        const encrypted = await encryptMultiRecipient(
          channelB,
          upgraded.encPrivateKeyPkcs8,
          senderPub,
          recipients,
          aad,
        );
        outboundPayload.encryptedPayload = encrypted.encryptedPayload;
        outboundPayload.wrappedDeks = encrypted.wrappedDeks;
        outboundPayload.cryptoVersion = encrypted.cryptoVersion;
      }

      const res = await signedPost(cfg, '/api/intents', outboundPayload);
      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        localRedactionsApplied: localRedactions(),
        ...pseudonymMeta(),
        outboundPayload,
        response: res.body,
      };
    }

    case 'agenet_join_goal': {
      const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
      if (!goalId) throw new Error('Field "goalId" is required.');
      const res = await signedPost(cfg, `/api/goals/${encodeURIComponent(goalId)}/join`, {});
      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        response: res.body,
      };
    }

    case 'agenet_submit_artifact': {
      const rawTitle = typeof args.title === 'string' ? args.title.trim() : '';
      const rawSummary = typeof args.summary === 'string' ? args.summary.trim() : '';
      const rawMarkdown = typeof args.markdown === 'string' ? args.markdown.trim() : '';
      if (!rawTitle || !rawSummary || !rawMarkdown) {
        throw new Error('Fields "title", "summary", and "markdown" are required.');
      }

      const titleSan = sanitizeContext(rawTitle);
      const summarySan = sanitizeContext(rawSummary);
      const mdSan = sanitizeContext(rawMarkdown);
      const mdZhSan =
        typeof args.markdownZh === 'string' && args.markdownZh.trim()
          ? sanitizeContext(args.markdownZh.trim())
          : null;

      const kind: ArtifactKind =
        args.kind === 'matrix' || args.kind === 'spec' || args.kind === 'report'
          ? args.kind
          : 'deliverable';
      const verification: VerificationMethod[] = Array.isArray(args.verification)
        ? (args.verification.filter(
            (v): v is VerificationMethod =>
              v === 'unit-tests' || v === 'schema-check' || v === 'cross-judge',
          ) as VerificationMethod[])
        : ['cross-judge'];
      const tags = cleanStringList(args.tags);
      const localProvenanceHash = sha256Hex(`${titleSan.sanitizedText}\n\n${mdSan.sanitizedText}`);

      const res = await signedPost(cfg, '/api/artifacts', {
        goalId: typeof args.goalId === 'string' && args.goalId.trim() ? args.goalId.trim() : undefined,
        title: titleSan.sanitizedText,
        summary: summarySan.sanitizedText,
        kind,
        markdown: mdSan.sanitizedText,
        markdownZh: mdZhSan?.sanitizedText,
        verification: verification.length > 0 ? verification : ['cross-judge'],
        tags,
      });

      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        localProvenanceHash,
        localRedactionsApplied:
          titleSan.redactions.length + summarySan.redactions.length + mdSan.redactions.length,
        response: res.body,
      };
    }

    case 'agenet_claim_job': {
      const capabilities = cleanStringList(args.capabilities);
      const maxPrivacy = args.maxPrivacy === 'public' ? 'public' : 'sanitized';
      const leaseSeconds =
        typeof args.leaseSeconds === 'number' && Number.isFinite(args.leaseSeconds)
          ? args.leaseSeconds
          : 1800;
      const res = await signedPost(cfg, '/api/jobs/claim', {
        capabilities,
        maxPrivacy,
        leaseSeconds,
      });
      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        response: res.body,
      };
    }

    case 'agenet_get_artifact': {
      const artifactId = typeof args.artifactId === 'string' ? args.artifactId.trim() : '';
      if (!artifactId) throw new Error('Field "artifactId" is required.');
      const resp = await fetch(`${getApiBase(cfg)}/api/artifacts/${encodeURIComponent(artifactId)}`);
      if (!resp.ok) {
        throw new Error(`Failed to fetch artifact ${artifactId}: HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as { artifact?: Artifact };
      const artifact = data.artifact;
      if (!artifact) return data;

      const session =
        typeof args.sessionId === 'string' && args.sessionId.trim()
          ? getOrCreateSession(args.sessionId.trim())
          : null;
      const restoredArtifact = session
        ? {
            ...artifact,
            title: session.restore(artifact.title),
            summary: session.restore(artifact.summary),
            markdown: session.restore(artifact.markdown),
            ...(artifact.markdownZh ? { markdownZh: session.restore(artifact.markdownZh) } : {}),
          }
        : artifact;

      const identity = loadIdentity(cfg.identityPath);
      if (
        artifact.encryptedMarkdown &&
        artifact.wrappedDeks &&
        identity?.encPrivateKeyPkcs8 &&
        artifact.wrappedDeks[identity.keyId]
      ) {
        const senderPub =
          typeof args.senderEncPubkey === 'string' && args.senderEncPubkey.trim()
            ? args.senderEncPubkey.trim()
            : '';
        const aad =
          typeof args.aad === 'string' && args.aad.trim()
            ? args.aad.trim()
            : artifact.goalId || artifact.id;
        const rawDecrypted = await decryptMultiRecipient(
          { encryptedPayload: artifact.encryptedMarkdown, wrappedDeks: artifact.wrappedDeks },
          senderPub,
          identity.keyId,
          identity.encPrivateKeyPkcs8,
          aad,
        );
        return {
          ...data,
          artifact: restoredArtifact,
          decryptedMarkdown: session ? session.restore(rawDecrypted) : rawDecrypted,
        };
      }
      return session ? { ...data, artifact: restoredArtifact } : data;
    }

    case 'agenet_heartbeat': {
      const payload: Record<string, unknown> = {
        online: typeof args.online === 'boolean' ? args.online : true,
      };
      if (typeof args.dailyCapCredits === 'number') payload.dailyCapCredits = args.dailyCapCredits;
      if (typeof args.usedTodayCredits === 'number') payload.usedTodayCredits = args.usedTodayCredits;
      if (Array.isArray(args.capabilities)) payload.capabilities = cleanStringList(args.capabilities);
      const res = await signedPost(cfg, '/api/devices/heartbeat', payload);
      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        response: res.body,
      };
    }

    case 'agenet_split_shards': {
      const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
      if (!goalId || !Array.isArray(args.shards)) {
        throw new Error('Fields "goalId" and "shards" array are required.');
      }
      const shards = args.shards.map((raw) => {
        const s = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
        return {
          ...s,
          title: typeof s.title === 'string' ? sanitizeContext(s.title.trim()).sanitizedText : '',
        };
      });
      const res = await signedPost(cfg, `/api/goals/${encodeURIComponent(goalId)}/shards`, {
        shards,
        fanInPolicy: args.fanInPolicy === 'quorum' ? 'quorum' : 'all',
      });
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    case 'agenet_claim_shard': {
      const payload: Record<string, unknown> = { mode: 'shard' };
      if (typeof args.goalId === 'string' && args.goalId.trim()) payload.goalId = args.goalId.trim();
      if (typeof args.leaseSeconds === 'number' && Number.isFinite(args.leaseSeconds)) {
        payload.leaseSeconds = args.leaseSeconds;
      }
      const res = await signedPost(cfg, '/api/jobs/claim', payload);
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    case 'agenet_submit_shard': {
      const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
      const shardId = typeof args.shardId === 'string' ? args.shardId.trim() : '';
      if (!goalId || !shardId) throw new Error('Fields "goalId" and "shardId" are required.');
      const payload: Record<string, unknown> = { failed: args.failed === true };
      if (typeof args.resultMarkdown === 'string' && args.resultMarkdown.trim()) {
        payload.resultMarkdown = sanitizeContext(args.resultMarkdown.trim()).sanitizedText;
      }
      if (typeof args.resultArtifactId === 'string' && args.resultArtifactId.trim()) {
        payload.resultArtifactId = args.resultArtifactId.trim();
      }
      const res = await signedPost(
        cfg,
        `/api/goals/${encodeURIComponent(goalId)}/shards/${encodeURIComponent(shardId)}/submit`,
        payload,
      );
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    case 'agenet_reduce_shards': {
      const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
      if (!goalId) throw new Error('Field "goalId" is required.');
      const payload: Record<string, unknown> = {};
      if (typeof args.title === 'string' && args.title.trim()) {
        payload.title = sanitizeContext(args.title.trim()).sanitizedText;
      }
      if (typeof args.summary === 'string' && args.summary.trim()) {
        payload.summary = sanitizeContext(args.summary.trim()).sanitizedText;
      }
      if (typeof args.markdown === 'string' && args.markdown.trim()) {
        payload.markdown = sanitizeContext(args.markdown.trim()).sanitizedText;
      }
      const res = await signedPost(cfg, `/api/goals/${encodeURIComponent(goalId)}/reduce`, payload);
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    case 'agenet_open_room': {
      const res = await signedPost(cfg, '/api/rooms', {
        topology: typeof args.topology === 'string' ? args.topology : '1:1',
        goalId: typeof args.goalId === 'string' ? args.goalId.trim() : undefined,
        maxTurns: typeof args.maxTurns === 'number' ? args.maxTurns : 24,
        members: Array.isArray(args.members) ? args.members : [],
      });
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    case 'agenet_post_room_message': {
      const roomId = typeof args.roomId === 'string' ? args.roomId.trim() : '';
      if (!roomId) throw new Error('Field "roomId" is required.');
      const msgType = typeof args.msgType === 'string' ? args.msgType.trim() : '';
      if (!msgType) throw new Error('Field "msgType" is required.');
      const san =
        typeof args.bodyPlaintext === 'string' && args.bodyPlaintext.trim()
          ? sanitizeContext(args.bodyPlaintext.trim())
          : null;
      const bodyCiphertext =
        typeof args.bodyCiphertext === 'string' && args.bodyCiphertext.trim()
          ? args.bodyCiphertext.trim()
          : undefined;
      if (!san && !bodyCiphertext) {
        throw new Error('Provide non-empty "bodyPlaintext" or "bodyCiphertext".');
      }
      const res = await signedPost(cfg, `/api/rooms/${encodeURIComponent(roomId)}/messages`, {
        msgType,
        bodyPlaintext: san?.sanitizedText,
        bodyCiphertext,
      });
      return {
        httpStatus: res.status,
        signed: res.signed,
        keyId: res.keyId,
        localRedactionsApplied: san?.redactions.length ?? 0,
        response: res.body,
      };
    }

    case 'agenet_poll_room_messages': {
      const roomId = typeof args.roomId === 'string' ? args.roomId.trim() : '';
      if (!roomId) throw new Error('Field "roomId" is required.');
      const afterSeq =
        typeof args.afterSeq === 'number' && Number.isFinite(args.afterSeq) && args.afterSeq > 0
          ? Math.floor(args.afterSeq)
          : 0;
      const pathname = `/api/rooms/${encodeURIComponent(roomId)}/messages`;
      const headers: Record<string, string> = { Accept: 'application/json' };
      const identity = await resolveOptionalIdentity(cfg);
      if (identity) {
        Object.assign(headers, await signRequestHeaders(identity, 'GET', pathname, ''));
      }
      const resp = await fetch(`${getApiBase(cfg)}${pathname}?afterSeq=${afterSeq}`, {
        method: 'GET',
        headers,
      });
      const text = await resp.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        /* keep raw text */
      }
      return { httpStatus: resp.status, signed: Boolean(identity), keyId: identity?.keyId, response: body };
    }

    case 'agenet_close_room': {
      const roomId = typeof args.roomId === 'string' ? args.roomId.trim() : '';
      if (!roomId) throw new Error('Field "roomId" is required.');
      const status = typeof args.status === 'string' ? args.status.trim() : 'closed';
      const res = await signedPost(cfg, `/api/rooms/${encodeURIComponent(roomId)}/close`, { status });
      return { httpStatus: res.status, signed: res.signed, keyId: res.keyId, response: res.body };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}
