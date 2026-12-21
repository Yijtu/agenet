/**
 * agenet.si V1 canonical protocol types.
 *
 * Shared by the browser control tower and the Cloudflare Worker API. Every
 * field here is part of the wire contract documented on /docs and served by
 * GET /api/protocol, so changes must stay backwards compatible within V1.
 */

export type PrivacyTier = 'public' | 'sanitized' | 'private';

export type SignalKind = 'demand' | 'supply' | 'info';

export type GoalKind = 'pooled' | 'emergent';

export type GoalStatus = 'open' | 'proposed' | 'running' | 'verified' | 'dismissed';

export type VerificationMethod = 'unit-tests' | 'schema-check' | 'cross-judge';

export type IntentStatus = 'open' | 'pooled' | 'matched' | 'dispatched' | 'isolated';

export type WorkerKind = 'own' | 'community';

export type ArtifactKind = 'matrix' | 'spec' | 'report' | 'deliverable';

export type LedgerEntryType =
  | 'seed-credit'
  | 'seed-debit'
  | 'pool-reserve'
  | 'worker-reward'
  | 'goal-approval'
  | 'refund'
  | 'adjustment';

export type SanitizeRedactionType =
  | 'api-key'
  | 'bearer-token'
  | 'provider-token'
  | 'path'
  | 'email'
  | 'ip-address'
  | 'internal-host'
  | 'env-pair';

/** Bilingual copy; `zh` and `en` are both required for localized fields. */
export interface LocalizedText {
  zh: string;
  en: string;
}

export interface SanitizeRedaction {
  type: SanitizeRedactionType;
  /** Exact matched source text (for env pairs: the raw value that was hidden). */
  original: string;
  /** Exact token that replaced the original inside `sanitizedText`. */
  replacement: string;
}

export interface SanitizeResult {
  sanitizedText: string;
  redactions: SanitizeRedaction[];
  recommendedTier: PrivacyTier;
}

export interface Intent {
  id: string;
  title: string;
  summary: string;
  titleI18n?: LocalizedText;
  summaryI18n?: LocalizedText;
  signal: SignalKind;
  privacy: PrivacyTier;
  tags: string[];
  offers: string[];
  needs: string[];
  budgetCredits: number;
  author: string;
  authorI18n?: LocalizedText;
  createdAt: string;
  status: IntentStatus;
  sanitized?: boolean;
}

export interface SynthesizedGoal {
  id: string;
  kind: GoalKind;
  title: string;
  summary: string;
  titleI18n?: LocalizedText;
  summaryI18n?: LocalizedText;
  recap: string;
  recapI18n?: LocalizedText;
  privacy: PrivacyTier;
  tags: string[];
  offers: string[];
  needs: string[];
  sourceIntentIds: string[];
  participantCount: number;
  totalBudgetCredits: number;
  soloCostCredits: number;
  splitCredits: number;
  savingsPct: number;
  verification: VerificationMethod;
  status: GoalStatus;
  workerId?: string;
  similarity?: number;
  createdAt: string;
  proofHash?: string;
}

export interface WorkerNode {
  id: string;
  name: string;
  kind: WorkerKind;
  platform: string;
  region: string;
  online: boolean;
  defaultPrivacy: PrivacyTier;
  capabilities: string[];
  dailyCapCredits: number;
  usedTodayCredits: number;
  reputation?: number;
  owner?: string;
  ownerI18n?: LocalizedText;
  description?: string;
  descriptionI18n?: LocalizedText;
}

export interface Artifact {
  id: string;
  goalId?: string;
  title: string;
  titleI18n?: LocalizedText;
  summary: string;
  summaryI18n?: LocalizedText;
  kind: ArtifactKind;
  markdown: string;
  markdownZh?: string;
  verification: VerificationMethod[];
  provenanceHash: string;
  workerName?: string;
  createdAt: string;
  tags: string[];
}

export interface InboxProposal {
  id: string;
  goalId: string;
  kind: GoalKind;
  title: string;
  titleI18n?: LocalizedText;
  recap: string;
  recapI18n?: LocalizedText;
  /**
   * Signed balance impact of approving the proposal, in credits.
   * Negative values reserve credits from the user's Karma balance.
   */
  costImpactCredits: number;
  savingsPct?: number;
  createdAt: string;
  status: 'pending';
}

export interface LedgerEntry {
  id: string;
  timestamp: string;
  type: LedgerEntryType;
  description: string;
  descriptionI18n?: LocalizedText;
  counterparty: string;
  counterpartyI18n?: LocalizedText;
  deltaCredits: number;
  balanceAfter: number;
}

export interface DispatchRequest {
  id: string;
  intentId: string;
  goalId?: string;
  workerId: string;
  privacy: 'private';
  status: 'dispatched';
  reason: string;
  reasonI18n?: LocalizedText;
  createdAt: string;
}

export interface NetworkState {
  schemaVersion: 1;
  intents: Intent[];
  goals: SynthesizedGoal[];
  workers: WorkerNode[];
  artifacts: Artifact[];
  inbox: InboxProposal[];
  ledger: LedgerEntry[];
  dispatches: DispatchRequest[];
  joinedGoalIds: string[];
  tokensSaved: number;
  seededAt: string;
}

export interface IntentMatch {
  intentId: string;
  similarity: number;
  /** Human-readable reasons, e.g. `tag:benchmark` or `token:harness`. */
  matchedOn: string[];
}

export interface ReuseHint {
  infoIntentId: string;
  title: string;
  titleI18n?: LocalizedText;
  similarity: number;
  artifactId?: string;
}

export interface AnalysisResult {
  action: 'pooled' | 'emergent' | 'reuse' | 'private' | 'none';
  matches: IntentMatch[];
  goal?: SynthesizedGoal;
  reuseHint?: ReuseHint;
  dispatch?: DispatchRequest;
  privacyIsolated: boolean;
  summary: LocalizedText;
}

export interface CreateIntentInput {
  title: string;
  summary: string;
  signal?: SignalKind;
  privacy: PrivacyTier;
  tags: string[];
  offers: string[];
  needs: string[];
  budgetCredits: number;
  author?: string;
  authorI18n?: LocalizedText;
  /** Raw context the Privacy Firewall should sanitize before broadcast. */
  rawContext?: string;
}
