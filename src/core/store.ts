/**
 * agenet.si — client network store.
 *
 * Reactive snapshot of the demo network plus the actions that mutate it.
 * Every mutation clones the state, persists `{ version: 1, state }` to
 * localStorage under `agenet_network_state_v1`, and notifies subscribers.
 * Loading is defensive: malformed or old payloads fall back to the seed, and
 * missing arrays are filled from a fresh seed.
 *
 * This file lives in src/core so it is also compiled by tsconfig.worker.json
 * (no DOM lib). Browser APIs and timers are reached through guarded casts and
 * `ReturnType<typeof setTimeout>`.
 */

import { useSyncExternalStore } from 'react';
import {
  analyzeIntent,
  calculateSavingsPct,
  calculateSplitCredits,
  computeSpotPrice,
  makeId,
  sanitizeContext,
} from './engine.ts';
import { createSeedState } from './seed.ts';
import type {
  AnalysisResult,
  Artifact,
  CreateIntentInput,
  DispatchRequest,
  InboxProposal,
  Intent,
  LedgerEntry,
  LocalizedText,
  NetworkState,
  PrivacyTier,
  SanitizeResult,
  SignalKind,
  SynthesizedGoal,
  WorkerNode,
} from './types.ts';

export const NETWORK_STORAGE_KEY = 'agenet_network_state_v1';
const STORAGE_VERSION = 1;
const COMPLETION_DELAY_MS = 900;
/** Share of the per-agent split a verified worker earns in the demo ledger. */
const WORKER_REWARD_SHARE = 0.25;
const MAX_WORKER_CAP = 500;
const PRIVACY_TIERS: readonly PrivacyTier[] = ['public', 'sanitized', 'private'];
const SIGNAL_KINDS: readonly SignalKind[] = ['demand', 'supply', 'info'];

/* -------------------------------------------------------------------------- */
/* Guarded storage (Worker tsconfig has no DOM lib)                           */
/* -------------------------------------------------------------------------- */

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getStorage(): StorageLike | null {
  try {
    const storage = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

type TimerHandle = ReturnType<typeof setTimeout>;

/* -------------------------------------------------------------------------- */
/* Defensive load / normalisation                                             */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasString(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === 'string';
}

function hasFiniteNumber(record: Record<string, unknown>, key: string): boolean {
  return isFiniteNumber(record[key]);
}

function hasBoolean(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === 'boolean';
}

function hasStringArray(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isIntentRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'title') &&
    hasString(item, 'summary') &&
    hasString(item, 'signal') &&
    hasString(item, 'privacy') &&
    hasString(item, 'status') &&
    hasString(item, 'author') &&
    hasString(item, 'createdAt') &&
    hasFiniteNumber(item, 'budgetCredits') &&
    hasStringArray(item, 'tags') &&
    hasStringArray(item, 'offers') &&
    hasStringArray(item, 'needs')
  );
}

function isGoalRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'kind') &&
    hasString(item, 'title') &&
    hasString(item, 'summary') &&
    hasString(item, 'recap') &&
    hasString(item, 'privacy') &&
    hasString(item, 'verification') &&
    hasString(item, 'status') &&
    hasString(item, 'createdAt') &&
    hasFiniteNumber(item, 'participantCount') &&
    hasFiniteNumber(item, 'totalBudgetCredits') &&
    hasFiniteNumber(item, 'soloCostCredits') &&
    hasFiniteNumber(item, 'splitCredits') &&
    hasFiniteNumber(item, 'savingsPct') &&
    hasStringArray(item, 'tags') &&
    hasStringArray(item, 'offers') &&
    hasStringArray(item, 'needs') &&
    hasStringArray(item, 'sourceIntentIds')
  );
}

function isWorkerRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'name') &&
    hasString(item, 'kind') &&
    hasString(item, 'platform') &&
    hasString(item, 'region') &&
    hasString(item, 'defaultPrivacy') &&
    hasBoolean(item, 'online') &&
    hasFiniteNumber(item, 'dailyCapCredits') &&
    hasFiniteNumber(item, 'usedTodayCredits') &&
    hasStringArray(item, 'capabilities')
  );
}

function isArtifactRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'title') &&
    hasString(item, 'summary') &&
    hasString(item, 'kind') &&
    hasString(item, 'markdown') &&
    hasString(item, 'provenanceHash') &&
    hasString(item, 'createdAt') &&
    hasStringArray(item, 'verification') &&
    hasStringArray(item, 'tags')
  );
}

function isInboxRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'goalId') &&
    hasString(item, 'kind') &&
    hasString(item, 'title') &&
    hasString(item, 'recap') &&
    hasString(item, 'status') &&
    hasString(item, 'createdAt') &&
    hasFiniteNumber(item, 'costImpactCredits')
  );
}

function isLedgerRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'timestamp') &&
    hasString(item, 'type') &&
    hasString(item, 'description') &&
    hasString(item, 'counterparty') &&
    hasFiniteNumber(item, 'deltaCredits') &&
    hasFiniteNumber(item, 'balanceAfter')
  );
}

function isDispatchRecord(item: Record<string, unknown>): boolean {
  return (
    hasString(item, 'id') &&
    hasString(item, 'intentId') &&
    hasString(item, 'workerId') &&
    hasString(item, 'privacy') &&
    hasString(item, 'status') &&
    hasString(item, 'reason') &&
    hasString(item, 'createdAt')
  );
}

function pickEntities<T>(
  value: unknown,
  isValid: (item: Record<string, unknown>) => boolean,
  fallback: T[],
): T[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item): item is T => isRecord(item) && isValid(item));
}

/** Merge persisted fields over a fresh seed; drop corrupt entity records. */
function normalizeState(value: unknown): NetworkState | undefined {
  if (!isRecord(value)) return undefined;
  const seed = createSeedState();

  return {
    schemaVersion: 1,
    intents: pickEntities<Intent>(value.intents, isIntentRecord, seed.intents),
    goals: pickEntities<SynthesizedGoal>(value.goals, isGoalRecord, seed.goals),
    workers: pickEntities<WorkerNode>(value.workers, isWorkerRecord, seed.workers),
    artifacts: pickEntities<Artifact>(value.artifacts, isArtifactRecord, seed.artifacts),
    inbox: pickEntities<InboxProposal>(value.inbox, isInboxRecord, seed.inbox),
    ledger: pickEntities<LedgerEntry>(value.ledger, isLedgerRecord, seed.ledger),
    dispatches: pickEntities<DispatchRequest>(
      value.dispatches,
      isDispatchRecord,
      seed.dispatches,
    ),
    joinedGoalIds: Array.isArray(value.joinedGoalIds)
      ? value.joinedGoalIds.filter((id): id is string => typeof id === 'string')
      : seed.joinedGoalIds,
    tokensSaved: isFiniteNumber(value.tokensSaved) ? value.tokensSaved : seed.tokensSaved,
    seededAt: hasString(value, 'seededAt') ? (value.seededAt as string) : seed.seededAt,
  };
}

function loadInitialState(): NetworkState {
  const storage = getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(NETWORK_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed) && parsed.version === STORAGE_VERSION) {
          const normalized = normalizeState(parsed.state);
          if (normalized) return normalized;
        }
      }
    } catch {
      /* malformed JSON or unreadable storage -> seed */
    }
  }
  return createSeedState();
}

function persist(next: NetworkState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      NETWORK_STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, state: next }),
    );
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

function cloneState(value: NetworkState): NetworkState {
  return JSON.parse(JSON.stringify(value)) as NetworkState;
}

/* -------------------------------------------------------------------------- */
/* Module state                                                               */
/* -------------------------------------------------------------------------- */

interface UndoRecord {
  /** State captured immediately before the last approve / dismiss. */
  state: NetworkState;
  /** Goals whose pending simulator timers must be cancelled on undo. */
  timerGoalIds: string[];
}

const networkListeners = new Set<() => void>();
const completionTimers = new Map<string, TimerHandle>();
let undoRecord: UndoRecord | null = null;
let state: NetworkState = loadInitialState();
let storageMode: 'd1' | 'local' = 'local';
let lastSyncError: string | null = null;

function notifyNetwork(): void {
  for (const listener of [...networkListeners]) listener();
}

/** Swap in a freshly cloned state, persist it, and notify subscribers. */
function applyState(next: NetworkState): void {
  state = next;
  persist(state);
  notifyNetwork();
}

function isBrowserRuntime(): boolean {
  return typeof globalThis !== 'undefined' && typeof (globalThis as { window?: unknown }).window !== 'undefined';
}

export function getStorageMode(): 'd1' | 'local' {
  return storageMode;
}

export function getSyncError(): string | null {
  return lastSyncError;
}

export function useStorageMode(): 'd1' | 'local' {
  return useSyncExternalStore(
    (listener) => {
      networkListeners.add(listener);
      return () => {
        networkListeners.delete(listener);
      };
    },
    getStorageMode,
    getStorageMode,
  );
}

/**
 * Hydrate client network state from Cloudflare D1 (`GET /api/network`).
 * Preserves local-only private dispatches; gracefully stays on local state if
 * running offline or against a static preview without Worker API.
 */
export async function syncNetworkFromApi(): Promise<boolean> {
  if (!isBrowserRuntime()) return false;
  try {
    const res = await fetch('/api/network', { credentials: 'same-origin' });
    if (!res.ok) return false;
    const payload = (await res.json()) as Record<string, unknown>;
    const normalized = normalizeState(payload);
    if (!normalized) return false;

    const merged: NetworkState = {
      ...normalized,
      // Keep local private dispatches strictly on-device.
      dispatches: state.dispatches,
    };
    storageMode = payload.storage === 'd1' ? 'd1' : 'local';
    lastSyncError = null;
    applyState(merged);
    return true;
  } catch (err) {
    lastSyncError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function localizedPair(value: LocalizedText | undefined, fallback: string): LocalizedText {
  if (value && typeof value.zh === 'string' && typeof value.en === 'string') return value;
  return { zh: fallback, en: fallback };
}

function currentLedgerBalance(entries: readonly LedgerEntry[]): number {
  const last = entries[entries.length - 1];
  if (last && isFiniteNumber(last.balanceAfter)) return last.balanceAfter;
  return entries.reduce(
    (sum, entry) => sum + (isFiniteNumber(entry.deltaCredits) ? entry.deltaCredits : 0),
    0,
  );
}

function roundCredits(value: number): number {
  return Math.round(value * 100) / 100;
}

interface LedgerDraft {
  type: LedgerEntry['type'];
  deltaCredits: number;
  descriptionI18n: LocalizedText;
  counterpartyI18n: LocalizedText;
}

function appendLedger(next: NetworkState, draft: LedgerDraft): LedgerEntry {
  const delta = isFiniteNumber(draft.deltaCredits) ? draft.deltaCredits : 0;
  const entry: LedgerEntry = {
    id: makeId('ledger'),
    timestamp: new Date().toISOString(),
    type: draft.type,
    description: draft.descriptionI18n.en,
    descriptionI18n: draft.descriptionI18n,
    counterparty: draft.counterpartyI18n.en,
    counterpartyI18n: draft.counterpartyI18n,
    deltaCredits: delta,
    balanceAfter: roundCredits(currentLedgerBalance(next.ledger) + delta),
  };
  next.ledger.push(entry);
  return entry;
}

function cleanStringList(values: readonly string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function privacyRank(tier: PrivacyTier): number {
  return tier === 'private' ? 2 : tier === 'sanitized' ? 1 : 0;
}

function combineSanitizeResults(title: SanitizeResult, body: SanitizeResult): SanitizeResult {
  const recommendedTier =
    privacyRank(title.recommendedTier) >= privacyRank(body.recommendedTier)
      ? title.recommendedTier
      : body.recommendedTier;
  return {
    sanitizedText: [title.sanitizedText, body.sanitizedText]
      .filter((part) => part.length > 0)
      .join('\n'),
    redactions: [...title.redactions, ...body.redactions],
    recommendedTier,
  };
}

function termTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff]+/g)
    .filter((token) => token.length > 0);
}

/** Count how many of a worker's capabilities overlap a goal's terms. */
function capabilityScore(worker: WorkerNode, goal: SynthesizedGoal): number {
  const exactTerms = new Set<string>();
  const tokens = new Set<string>();
  for (const term of [...goal.tags, ...goal.needs, ...goal.offers]) {
    const normalized = term.trim().toLowerCase();
    if (!normalized) continue;
    exactTerms.add(normalized);
    for (const token of termTokens(normalized)) tokens.add(token);
  }

  let score = 0;
  for (const capability of worker.capabilities) {
    const normalized = capability.trim().toLowerCase();
    if (!normalized) continue;
    if (exactTerms.has(normalized)) {
      score += 2;
      continue;
    }
    if (termTokens(normalized).some((token) => tokens.has(token))) score += 1;
  }
  return score;
}

function workerPreference(worker: WorkerNode): number {
  return worker.kind === 'community' ? 0 : 1;
}

/**
 * Pick an online worker for a goal: community workers with matching
 * capabilities first, then any online worker (community still preferred),
 * otherwise undefined.
 */
function pickWorkerForGoal(
  goal: SynthesizedGoal,
  workers: readonly WorkerNode[],
): WorkerNode | undefined {
  const online = workers.filter((worker) => worker.online);
  if (online.length === 0) return undefined;

  const scored = online
    .map((worker) => ({ worker, score: capabilityScore(worker, goal) }))
    .filter((entry) => entry.score > 0);
  const candidates =
    scored.length > 0 ? scored : online.map((worker) => ({ worker, score: 0 }));

  candidates.sort(
    (left, right) =>
      workerPreference(left.worker) - workerPreference(right.worker) ||
      right.score - left.score ||
      left.worker.id.localeCompare(right.worker.id),
  );
  return candidates[0]?.worker;
}

/** Deterministic 64-hex-character proof hash for simulated verification. */
function createProofHash(seed: string): string {
  let hash = 0x811c9dc5;
  let out = '';
  for (let block = 0; block < 8; block += 1) {
    for (let index = 0; index < seed.length; index += 1) {
      hash ^= seed.charCodeAt(index) + block;
      hash = Math.imul(hash, 0x01000193);
      hash ^= hash >>> 15;
    }
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
    out += (hash >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

function workerRewardFor(goal: SynthesizedGoal): number {
  const share = Number.isFinite(goal.splitCredits) ? goal.splitCredits : 0;
  return Math.max(1, Math.round(share * WORKER_REWARD_SHARE));
}

/* -------------------------------------------------------------------------- */
/* Simulated completion timers                                                */
/* -------------------------------------------------------------------------- */

function clearCompletionTimer(goalId: string): void {
  const handle = completionTimers.get(goalId);
  if (handle === undefined) return;
  completionTimers.delete(goalId);
  clearTimeout(handle);
}

function clearAllCompletionTimers(): void {
  for (const handle of completionTimers.values()) clearTimeout(handle);
  completionTimers.clear();
}

function completeRunningGoal(goalId: string): void {
  const current = state.goals.find((goal) => goal.id === goalId);
  if (!current || current.status !== 'running' || current.proofHash) return;

  const next = cloneState(state);
  const goal = next.goals.find((candidate) => candidate.id === goalId);
  if (!goal) return;

  const worker = goal.workerId
    ? next.workers.find((candidate) => candidate.id === goal.workerId)
    : undefined;
  const now = new Date().toISOString();
  goal.status = 'verified';
  goal.proofHash = createProofHash(`${goal.id}:${goal.workerId ?? 'unassigned'}:${now}`);

  const title = localizedPair(goal.titleI18n, goal.title);
  const counterpartyI18n: LocalizedText = worker
    ? { en: worker.name, zh: worker.name }
    : { en: 'Agenet Worker Pool', zh: 'Agenet 节点池' };
  appendLedger(next, {
    type: 'worker-reward',
    deltaCredits: workerRewardFor(goal),
    descriptionI18n: {
      en: `Worker reward for verified goal · ${title.en}`,
      zh: `已验证目标节点奖励 · ${title.zh}`,
    },
    counterpartyI18n,
  });

  // Auto-completion of the goal that was just approved is part of that same
  // action, so its undo entry survives. Any other timer is a newer mutation.
  if (undoRecord && !undoRecord.timerGoalIds.includes(goalId)) undoRecord = null;

  applyState(next);
}

function scheduleCompletion(goalId: string, replace = false): void {
  if (!replace && completionTimers.has(goalId)) return;
  if (replace) clearCompletionTimer(goalId);

  let handle: TimerHandle | undefined;
  handle = setTimeout(() => {
    if (completionTimers.get(goalId) !== handle) return;
    completionTimers.delete(goalId);
    completeRunningGoal(goalId);
  }, COMPLETION_DELAY_MS);
  completionTimers.set(goalId, handle);
}

/** Re-arm completion timers for persisted goals that were still running. */
function armRunningGoals(): void {
  for (const goal of state.goals) {
    if (goal.status === 'running' && !goal.proofHash) scheduleCompletion(goal.id);
  }
}

/* -------------------------------------------------------------------------- */
/* Subscriptions                                                              */
/* -------------------------------------------------------------------------- */

export function getNetworkState(): NetworkState {
  return state;
}

export function subscribeNetwork(listener: () => void): () => void {
  networkListeners.add(listener);
  return () => {
    networkListeners.delete(listener);
  };
}

export function useNetworkState(): NetworkState {
  return useSyncExternalStore(subscribeNetwork, getNetworkState, getNetworkState);
}

export function getSpotPrice(): number {
  return computeSpotPrice(state.workers, state.goals);
}

/** Live spot rate derived from the current workers and goals. */
export function useSpotPrice(): number {
  return useSyncExternalStore(subscribeNetwork, getSpotPrice, getSpotPrice);
}

/* -------------------------------------------------------------------------- */
/* Intent submission                                                          */
/* -------------------------------------------------------------------------- */

export interface SubmitIntentResult {
  intent: Intent;
  analysis: AnalysisResult;
  sanitize: SanitizeResult;
}

/**
 * Sanitize, analyze, and broadcast a new intent.
 *
 * The title is sanitized on its own; `summary` plus optional `rawContext` are
 * sanitized together as the body. Only sanitized text is stored or analyzed.
 */
export function submitIntent(input: CreateIntentInput): SubmitIntentResult {
  const titleResult = sanitizeContext(input.title);
  const rawBody = `${input.summary}${input.rawContext ? `\n${input.rawContext}` : ''}`;
  const bodyResult = sanitizeContext(rawBody);
  const sanitize = combineSanitizeResults(titleResult, bodyResult);

  const title = titleResult.sanitizedText.trim();
  const summary = bodyResult.sanitizedText.trim();
  const privacy: PrivacyTier = PRIVACY_TIERS.includes(input.privacy) ? input.privacy : 'public';
  const signal: SignalKind =
    input.signal && SIGNAL_KINDS.includes(input.signal) ? input.signal : 'demand';
  const author =
    typeof input.author === 'string' && input.author.trim() ? input.author.trim() : 'You';
  const authorI18n: LocalizedText =
    input.authorI18n ??
    (author === 'You' ? { zh: '你', en: 'You' } : { zh: author, en: author });
  const budgetCredits = Number.isFinite(input.budgetCredits) ? Math.max(0, input.budgetCredits) : 0;
  const now = new Date().toISOString();

  const intent: Intent = {
    id: makeId('intent'),
    title,
    summary,
    signal,
    privacy,
    tags: cleanStringList(input.tags),
    offers: cleanStringList(input.offers),
    needs: cleanStringList(input.needs),
    budgetCredits,
    author,
    authorI18n,
    createdAt: now,
    status: 'open',
    sanitized: sanitize.redactions.length > 0 || privacy === 'sanitized',
  };

  const next = cloneState(state);
  const analysis = analyzeIntent(intent, state.intents, state.workers);
  next.intents.push(intent);

  if (privacy === 'private') {
    // Never pools, matches, or synthesizes; only the own-worker dispatch record.
    intent.status = 'isolated';
    if (analysis.dispatch) next.dispatches.push(analysis.dispatch);
  } else if (analysis.action === 'pooled' && analysis.goal) {
    const goal = analysis.goal;
    goal.status = 'open';
    next.goals.push(goal);
    intent.status = 'pooled';
    const saved = Math.round((goal.totalBudgetCredits * 48 * goal.savingsPct) / 100);
    if (Number.isFinite(saved) && saved > 0) next.tokensSaved += saved;
  } else if (analysis.action === 'emergent' && analysis.goal) {
    const goal = analysis.goal;
    goal.status = 'proposed';
    next.goals.push(goal);
    intent.status = 'matched';
    const proposal: InboxProposal = {
      id: makeId('proposal'),
      goalId: goal.id,
      kind: goal.kind,
      title: goal.title,
      titleI18n: goal.titleI18n,
      recap: goal.recap,
      recapI18n: goal.recapI18n,
      costImpactCredits: -goal.splitCredits,
      savingsPct: goal.savingsPct,
      createdAt: now,
      status: 'pending',
    };
    next.inbox.push(proposal);
  } else {
    intent.status = 'open';
  }

  undoRecord = null;
  applyState(next);

  // Sync non-private intents to Cloudflare D1 in the background (strictly never send private intents).
  if (isBrowserRuntime() && intent.privacy !== 'private') {
    void fetch('/api/intents', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: intent.title,
        summary: intent.summary,
        signal: intent.signal,
        privacy: intent.privacy,
        tags: intent.tags,
        offers: intent.offers,
        needs: intent.needs,
        budgetCredits: intent.budgetCredits,
        author: intent.author,
      }),
    })
      .then((res) => {
        if (res.ok) return syncNetworkFromApi();
        return undefined;
      })
      .catch(() => {
        /* keep optimistic local state if offline */
      });
  }

  return { intent, analysis, sanitize };
}

/* -------------------------------------------------------------------------- */
/* Inbox actions                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Approve a pending proposal: remove it from the inbox, run the goal,
 * reserve its credits, and schedule simulated verification (~900ms).
 */
export function approveProposal(proposalId: string): boolean {
  const proposal = state.inbox.find(
    (candidate) => candidate.id === proposalId && candidate.status === 'pending',
  );
  if (!proposal) return false;

  const snapshot = cloneState(state);
  const next = cloneState(state);
  next.inbox = next.inbox.filter((candidate) => candidate.id !== proposalId);

  const goal = next.goals.find((candidate) => candidate.id === proposal.goalId);
  let willComplete = false;
  if (goal) {
    const worker = pickWorkerForGoal(goal, next.workers);
    const alreadyVerified = goal.status === 'verified' || Boolean(goal.proofHash);
    if (!alreadyVerified) {
      goal.status = 'running';
      if (worker) goal.workerId = worker.id;
      willComplete = true;
    }
  }

  const titlePair = goal
    ? localizedPair(goal.titleI18n, goal.title)
    : localizedPair(proposal.titleI18n, proposal.title);
  appendLedger(next, {
    type: 'goal-approval',
    deltaCredits: isFiniteNumber(proposal.costImpactCredits) ? proposal.costImpactCredits : 0,
    descriptionI18n: {
      en: `Approved dispatch · ${titlePair.en}`,
      zh: `批准调度 · ${titlePair.zh}`,
    },
    counterpartyI18n: titlePair,
  });

  undoRecord = {
    state: snapshot,
    timerGoalIds: goal && willComplete ? [goal.id] : [],
  };
  if (goal && willComplete) scheduleCompletion(goal.id, true);
  applyState(next);

  if (isBrowserRuntime()) {
    void fetch(`/api/goals/${encodeURIComponent(proposal.goalId)}/approve`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    })
      .then((res) => {
        if (res.ok) return syncNetworkFromApi();
        return undefined;
      })
      .catch(() => {
        /* optimistic state retained */
      });
  }

  return true;
}

/** Dismiss a pending proposal and mark its goal dismissed (history kept). */
export function dismissProposal(proposalId: string): boolean {
  const proposal = state.inbox.find(
    (candidate) => candidate.id === proposalId && candidate.status === 'pending',
  );
  if (!proposal) return false;

  const snapshot = cloneState(state);
  const next = cloneState(state);
  next.inbox = next.inbox.filter((candidate) => candidate.id !== proposalId);
  const goal = next.goals.find((candidate) => candidate.id === proposal.goalId);
  if (goal) goal.status = 'dismissed';

  undoRecord = { state: snapshot, timerGoalIds: [] };
  applyState(next);

  if (isBrowserRuntime()) {
    void fetch(`/api/goals/${encodeURIComponent(proposal.goalId)}/approve`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss' }),
    })
      .then((res) => {
        if (res.ok) return syncNetworkFromApi();
        return undefined;
      })
      .catch(() => {
        /* optimistic state retained */
      });
  }

  return true;
}

/**
 * Restore the snapshot captured before the latest approve / dismiss, clearing
 * any pending completion timer for the affected goal and re-arming timers for
 * goals that are still running in the restored state.
 */
export function undoLastInboxAction(): boolean {
  if (!undoRecord) return false;
  const record = undoRecord;
  undoRecord = null;

  for (const goalId of record.timerGoalIds) clearCompletionTimer(goalId);
  applyState(cloneState(record.state));
  armRunningGoals();
  return true;
}

/** Whether an inbox action is currently undoable (backing the Console toast). */
export function canUndoLastInboxAction(): boolean {
  return undoRecord !== null;
}

/* -------------------------------------------------------------------------- */
/* Market actions                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Join an open or proposed goal: bump the participant count, recompute the
 * split and savings, reserve the new split in the ledger, and remember the
 * goal in `joinedGoalIds`.
 */
export function joinPool(goalId: string): boolean {
  if (
    !state.goals.some(
      (goal) =>
        goal.id === goalId &&
        goal.privacy !== 'private' &&
        (goal.status === 'open' || goal.status === 'proposed') &&
        !state.joinedGoalIds.includes(goalId),
    )
  ) {
    return false;
  }

  const next = cloneState(state);
  const goal = next.goals.find((candidate) => candidate.id === goalId);
  if (!goal) return false;

  goal.participantCount += 1;
  goal.splitCredits = calculateSplitCredits(goal.totalBudgetCredits, goal.participantCount);
  goal.savingsPct = calculateSavingsPct(goal.totalBudgetCredits, goal.participantCount);
  next.joinedGoalIds.push(goalId);

  const title = localizedPair(goal.titleI18n, goal.title);
  appendLedger(next, {
    type: 'pool-reserve',
    deltaCredits: -goal.splitCredits,
    descriptionI18n: {
      en: `Reserved your split for ${title.en}`,
      zh: `为「${title.zh}」共算预留你的分摊额度`,
    },
    counterpartyI18n: { en: `${title.en} pool`, zh: `${title.zh}共算池` },
  });

  undoRecord = null;
  applyState(next);

  if (isBrowserRuntime()) {
    void fetch(`/api/goals/${encodeURIComponent(goalId)}/join`, {
      method: 'POST',
      credentials: 'same-origin',
    })
      .then((res) => {
        if (res.ok) return syncNetworkFromApi();
        return undefined;
      })
      .catch(() => {
        /* optimistic state retained */
      });
  }

  return true;
}

/**
 * Dispatch a non-private goal that is not already running or verified:
 * assign a compatible online worker and schedule simulated verification.
 */
export function dispatchGoal(goalId: string): boolean {
  const target = state.goals.find((goal) => goal.id === goalId);
  if (
    !target ||
    target.privacy === 'private' ||
    target.status === 'verified' ||
    target.status === 'running'
  ) {
    return false;
  }

  const next = cloneState(state);
  const goal = next.goals.find((candidate) => candidate.id === goalId);
  if (!goal) return false;

  const worker = pickWorkerForGoal(goal, next.workers);
  goal.status = 'running';
  if (worker) goal.workerId = worker.id;

  undoRecord = null;
  applyState(next);
  scheduleCompletion(goal.id, true);

  if (isBrowserRuntime()) {
    void fetch(`/api/goals/${encodeURIComponent(goalId)}/approve`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    })
      .then((res) => {
        if (res.ok) return syncNetworkFromApi();
        return undefined;
      })
      .catch(() => {
        /* optimistic state retained */
      });
  }

  return true;
}

/* -------------------------------------------------------------------------- */
/* Worker controls                                                            */
/* -------------------------------------------------------------------------- */

export function toggleWorker(workerId: string): void {
  const next = cloneState(state);
  const worker = next.workers.find((candidate) => candidate.id === workerId);
  if (!worker) return;
  worker.online = !worker.online;
  undoRecord = null;
  applyState(next);
}

export function setWorkerPrivacy(workerId: string, tier: PrivacyTier): void {
  if (!PRIVACY_TIERS.includes(tier)) return;
  const next = cloneState(state);
  const worker = next.workers.find((candidate) => candidate.id === workerId);
  if (!worker || worker.defaultPrivacy === tier) return;
  worker.defaultPrivacy = tier;
  undoRecord = null;
  applyState(next);
}

export function setWorkerCap(workerId: string, cap: number): void {
  if (!Number.isFinite(cap)) return;
  const clamped = Math.min(MAX_WORKER_CAP, Math.max(0, cap));
  const next = cloneState(state);
  const worker = next.workers.find((candidate) => candidate.id === workerId);
  if (!worker || worker.dailyCapCredits === clamped) return;
  worker.dailyCapCredits = clamped;
  undoRecord = null;
  applyState(next);
}

/* -------------------------------------------------------------------------- */
/* Demo reset                                                                 */
/* -------------------------------------------------------------------------- */

/** Restore the canonical seed, clearing timers and undo history. */
export function resetDemoState(): void {
  clearAllCompletionTimers();
  undoRecord = null;
  applyState(createSeedState());
}

/* Resume simulated completions for goals that were running before a reload. */
armRunningGoals();

/* Hydrate live Cloudflare D1 state on browser startup. */
if (isBrowserRuntime()) {
  void syncNetworkFromApi();
}
