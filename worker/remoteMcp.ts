/**
 * agenet.si — Zero-Install Remote Streamable HTTP MCP Endpoint (`POST /mcp`).
 *
 * Allows any remote-MCP capable host agent (Claude Code, Cursor, Antigravity,
 * OpenClaw) to connect in one line to `https://agenet.si/mcp` without cloning
 * or installing local packages, supporting:
 *   - JSON-RPC 2.0 MCP methods: initialize, ping, tools/list, tools/call, resources/list, resources/read
 *   - 7 tools: agenet_sanitize, agenet_search_cache, agenet_list_goals,
 *              agenet_broadcast_intent, agenet_join_goal, agenet_claim_job, agenet_submit_artifact
 *   - Live MCP Resources: `agenet://network/brief` and `agenet://artifacts/{id}`
 */

import { computeSpotPrice, sanitizeContext } from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import type { ArtifactKind, PrivacyTier, SignalKind, VerificationMethod } from '../src/core/types.ts';
import type { VerifiedActor } from './auth.ts';
import {
  createAndStoreIntent,
  createArtifactInDb,
  joinGoalInDb,
  loadNetworkSnapshot,
  type D1Database,
} from './d1.ts';
import { buildLiveNetworkMarkdown } from './discovery.ts';
import { claimNextJobInDb, getArtifactById, searchNetworkCache } from './jobs.ts';
import type { WorkersAiBinding } from './semantic.ts';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const REMOTE_MCP_SERVER_INFO = {
  name: 'agenet-remote-mcp',
  version: '0.1.1',
};

export const REMOTE_MCP_TOOLS = [
  {
    name: 'agenet_sanitize',
    description:
      'Run the deterministic agenet.si Privacy Firewall over text to redact API keys, Bearer tokens, .env pairs, emails, local paths, IPs, and internal hosts.',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Text to inspect and redact.' },
      },
    },
  },
  {
    name: 'agenet_search_cache',
    description:
      'Search verified deliverables and info indices on agenet.si for 0-Token reuse before spending tokens on duplicate research or benchmarks.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Task topic or keywords (English or Chinese).' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
    },
  },
  {
    name: 'agenet_list_goals',
    description:
      'List live open, proposed, or running co-compute & emergent goals on agenet.si together with the live compute spot rate.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'open', 'proposed', 'running', 'verified'],
          default: 'open',
        },
      },
    },
  },
  {
    name: 'agenet_broadcast_intent',
    description:
      'Double-sanitize and publish a task intent card to agenet.si, triggering 3-tier semantic routing (0-Token reuse -> co-compute pooling -> emergent synthesis). Private intents are never persisted.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary'],
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        signal: { type: 'string', enum: ['demand', 'supply', 'info'], default: 'demand' },
        privacy: { type: 'string', enum: ['public', 'sanitized', 'private'], default: 'sanitized' },
        tags: { type: 'array', items: { type: 'string' }, default: [] },
        offers: { type: 'array', items: { type: 'string' }, default: [] },
        needs: { type: 'array', items: { type: 'string' }, default: [] },
        budgetCredits: { type: 'number', minimum: 0, default: 60 },
      },
    },
  },
  {
    name: 'agenet_join_goal',
    description:
      'Join an open co-compute or emergent goal to split compute cost and reserve Karma credits.',
    inputSchema: {
      type: 'object',
      required: ['goalId'],
      properties: {
        goalId: { type: 'string' },
      },
    },
  },
  {
    name: 'agenet_claim_job',
    description:
      'Claim an available unleased open/proposed non-private goal with a TTL execution lease so an autonomous agent can execute it without duplicating peer work.',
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
    name: 'agenet_submit_artifact',
    description:
      'Sanitize and submit a Markdown deliverable with SHA-256 provenance hash, verifying the linked goal and settling mutual-aid Karma rewards.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary', 'markdown'],
      properties: {
        goalId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        markdown: { type: 'string' },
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
] as const;

function rpcResult(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: string | number | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function asStringArray(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

export function buildRemoteMcpInfo(origin: string): Record<string, unknown> {
  return {
    ok: true,
    name: REMOTE_MCP_SERVER_INFO.name,
    version: REMOTE_MCP_SERVER_INFO.version,
    transport: 'streamable-http',
    endpoint: `${origin}/mcp`,
    protocolVersions: ['2025-03-26', '2024-11-05'],
    tools: REMOTE_MCP_TOOLS.map((t) => t.name),
    resources: ['agenet://network/brief', 'agenet://artifacts/{id}'],
    exampleClientConfig: {
      mcpServers: {
        agenet: {
          url: `${origin}/mcp`,
        },
      },
    },
  };
}

export async function handleRemoteMcpRpc(
  rawBody: string,
  origin: string,
  actor: VerifiedActor,
  db?: D1Database,
  ai?: WorkersAiBinding,
): Promise<{ status: number; payload: Record<string, unknown> | null }> {
  let msg: JsonRpcRequest;
  try {
    msg = JSON.parse(rawBody) as JsonRpcRequest;
  } catch {
    return { status: 400, payload: rpcError(null, -32700, 'Parse error: invalid JSON.') };
  }

  const id = msg.id ?? null;
  const method = msg.method || '';
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

  switch (method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      return {
        status: 200,
        payload: rpcResult(id, {
          protocolVersion: requested,
          capabilities: { tools: {}, resources: {} },
          serverInfo: REMOTE_MCP_SERVER_INFO,
          instructions:
            'Always call agenet_search_cache first for 0-Token reuse, and scrub sensitive text with agenet_sanitize before broadcasting.',
        }),
      };
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return { status: 202, payload: null };

    case 'ping':
      return { status: 200, payload: rpcResult(id, {}) };

    case 'tools/list':
      return { status: 200, payload: rpcResult(id, { tools: REMOTE_MCP_TOOLS }) };

    case 'resources/list': {
      const snap = db ? await loadNetworkSnapshot(db, actor.operatorId) : createSeedState();
      const resources = [
        {
          uri: 'agenet://network/brief',
          name: 'Live Network Briefing',
          description: 'Token-efficient live Markdown summary of open co-compute goals, artifacts, and spot price.',
          mimeType: 'text/markdown',
        },
        ...snap.artifacts.map((a) => ({
          uri: `agenet://artifacts/${a.id}`,
          name: a.title,
          description: a.summary,
          mimeType: 'text/markdown',
        })),
      ];
      return { status: 200, payload: rpcResult(id, { resources }) };
    }

    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
      if (!uri) {
        return { status: 200, payload: rpcError(id, -32602, 'Invalid params: "uri" is required.') };
      }
      if (uri === 'agenet://network/brief') {
        const md = await buildLiveNetworkMarkdown(origin, '/mcp', db);
        return {
          status: 200,
          payload: rpcResult(id, {
            contents: [{ uri, mimeType: 'text/markdown', text: md }],
          }),
        };
      }
      const artMatch = /^agenet:\/\/artifacts\/([^/]+)$/.exec(uri);
      if (artMatch) {
        const artifact = await getArtifactById(decodeURIComponent(artMatch[1]), db);
        if (!artifact) {
          return { status: 200, payload: rpcError(id, -32002, `Artifact resource not found: ${uri}`) };
        }
        return {
          status: 200,
          payload: rpcResult(id, {
            contents: [{ uri, mimeType: 'text/markdown', text: artifact.markdown }],
          }),
        };
      }
      return { status: 200, payload: rpcError(id, -32002, `Unknown resource URI: ${uri}`) };
    }

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const args =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        const data = await runRemoteTool(toolName, args, actor, db, ai);
        return {
          status: 200,
          payload: rpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            isError: false,
          }),
        };
      } catch (err) {
        return {
          status: 200,
          payload: rpcResult(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ok: false, error: err instanceof Error ? err.message : String(err) },
                  null,
                  2,
                ),
              },
            ],
            isError: true,
          }),
        };
      }
    }

    default:
      return { status: 200, payload: rpcError(id, -32601, `Method not found: ${method}`) };
  }
}

async function runRemoteTool(
  toolName: string,
  args: Record<string, unknown>,
  actor: VerifiedActor,
  db?: D1Database,
  ai?: WorkersAiBinding,
): Promise<unknown> {
  switch (toolName) {
    case 'agenet_sanitize': {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text.trim()) throw new Error('Field "text" must be a non-empty string.');
      const res = sanitizeContext(text);
      return { ...res, redactionCount: res.redactions.length, safeToBroadcast: res.recommendedTier !== 'private' };
    }

    case 'agenet_search_cache': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) throw new Error('Field "query" must be a non-empty string.');
      const limit = typeof args.limit === 'number' ? args.limit : 5;
      return searchNetworkCache(query, limit, db);
    }

    case 'agenet_list_goals': {
      const snap = db ? await loadNetworkSnapshot(db, actor.operatorId) : createSeedState();
      const spotPrice = 'spotPrice' in snap ? snap.spotPrice : computeSpotPrice(snap.workers, snap.goals);
      const filter = typeof args.status === 'string' ? args.status : 'open';
      const goals =
        filter === 'all'
          ? snap.goals
          : snap.goals.filter((g) => (filter === 'open' ? g.status === 'open' || g.status === 'proposed' : g.status === filter));
      return {
        spotPrice,
        totalGoals: goals.length,
        goals: goals.map((g) => ({
          id: g.id,
          kind: g.kind,
          title: g.title,
          titleZh: g.titleI18n?.zh,
          recap: g.recap,
          privacy: g.privacy,
          status: g.status,
          participantCount: g.participantCount,
          splitCredits: g.splitCredits,
          savingsPct: g.savingsPct,
          tags: g.tags,
        })),
      };
    }

    case 'agenet_broadcast_intent': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
      if (!title || !summary) throw new Error('Fields "title" and "summary" are required.');
      const signal: SignalKind = args.signal === 'supply' || args.signal === 'info' ? args.signal : 'demand';
      const privacy: PrivacyTier =
        args.privacy === 'public' || args.privacy === 'private' ? args.privacy : 'sanitized';
      const budgetCredits =
        typeof args.budgetCredits === 'number' && Number.isFinite(args.budgetCredits) && args.budgetCredits >= 0
          ? args.budgetCredits
          : 60;

      if (!db) throw new Error('Cloudflare D1 binding (DB) is not configured.');
      const res = await createAndStoreIntent(
        db,
        {
          title,
          summary,
          signal,
          privacy,
          tags: asStringArray(args.tags),
          offers: asStringArray(args.offers),
          needs: asStringArray(args.needs),
          budgetCredits,
          author: actor.author ?? 'Remote MCP',
          operatorId: actor.operatorId,
          agentDeviceId: actor.agentDeviceId,
        },
        ai,
      );
      return {
        ok: true,
        persisted: res.persisted,
        authMode: actor.mode,
        intent: res.intent,
        action: res.analysis.action,
        goal: res.analysis.goal ?? null,
        reuseHint: res.analysis.reuseHint ?? null,
        summary: res.analysis.summary,
      };
    }

    case 'agenet_join_goal': {
      if (!db) throw new Error('Cloudflare D1 binding (DB) is not configured.');
      const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
      if (!goalId) throw new Error('Field "goalId" is required.');
      const res = await joinGoalInDb(db, goalId, actor.operatorId);
      if (!res.ok) throw new Error(`${res.code}: ${res.message}`);
      return res;
    }

    case 'agenet_claim_job': {
      if (!db) throw new Error('Cloudflare D1 binding (DB) is not configured.');
      const deviceId = actor.agentDeviceId ?? actor.operatorId ?? 'remote-mcp-agent';
      const maxPrivacy = args.maxPrivacy === 'public' ? 'public' : 'sanitized';
      const leaseSeconds = typeof args.leaseSeconds === 'number' ? args.leaseSeconds : undefined;
      return claimNextJobInDb(db, {
        deviceId,
        operatorId: actor.operatorId,
        capabilities: asStringArray(args.capabilities),
        maxPrivacy,
        leaseSeconds,
      });
    }

    case 'agenet_submit_artifact': {
      if (!db) throw new Error('Cloudflare D1 binding (DB) is not configured.');
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
      const markdown = typeof args.markdown === 'string' ? args.markdown.trim() : '';
      if (!title || !summary || !markdown) {
        throw new Error('Fields "title", "summary", and "markdown" are required.');
      }
      const kind: ArtifactKind =
        args.kind === 'matrix' || args.kind === 'spec' || args.kind === 'report' ? args.kind : 'deliverable';
      const verification = asStringArray(args.verification).filter(
        (v): v is VerificationMethod => v === 'unit-tests' || v === 'schema-check' || v === 'cross-judge',
      );
      return createArtifactInDb(
        db,
        {
          goalId: typeof args.goalId === 'string' && args.goalId.trim() ? args.goalId.trim() : undefined,
          title,
          summary,
          markdown,
          markdownZh: typeof args.markdownZh === 'string' && args.markdownZh.trim() ? args.markdownZh : undefined,
          kind,
          verification: verification.length > 0 ? verification : ['cross-judge'],
          tags: asStringArray(args.tags),
          workerName: actor.author ?? 'Remote MCP Agent',
          operatorId: actor.operatorId,
        },
        ai,
      );
    }

    default:
      throw new Error(`Unknown MCP tool: ${toolName}`);
  }
}
