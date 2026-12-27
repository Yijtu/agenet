/**
 * agenet.si V1.1 canonical protocol types.
 *
 * Shared by the browser control tower, the Cloudflare Worker API, and the
 * local MCP/CLI agent bridge. Every field here is part of the wire contract
 * documented on /docs and served by GET /api/protocol, so changes must stay
 * backwards compatible within V1.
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
  /** Optional V1.1 operator attribution when published by a bound account. */
  operatorId?: string;
  /** Optional V1.1 agent device attribution when signed by an Ed25519 device key. */
  agentDeviceId?: string;
  createdAt: string;
  status: IntentStatus;
  sanitized?: boolean;
  /** Optional V2 E2EE Channel B ciphertext envelope (`v2.<iv>.<ct>[.<senderPub>]`). */
  encryptedPayload?: string;
  /** Optional V2 map of recipient `keyId` -> wrapped DEK (`v2.<iv>.<ct>`). */
  wrappedDeks?: Record<string, string>;
  /** 0/omitted = V1 plaintext; 2 = V2 X25519 + AES-256-GCM envelope. */
  cryptoVersion?: number;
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
  /** Optional V2 E2EE encrypted deliverable Markdown envelope. */
  encryptedMarkdown?: string;
  /** Optional V2 map of recipient `keyId` -> wrapped DEK. */
  wrappedDeks?: Record<string, string>;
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

/* -------------------------------------------------------------------------- */
/* V1.1 Multiplayer Identity, Device Signing & IM Webhook Contracts           */
/* -------------------------------------------------------------------------- */

export type AuthProvider = 'github';

export type WebhookChannel = 'feishu' | 'telegram' | 'discord';

export type WebhookEventKind = 'pooled' | 'emergent' | 'verified';

export type DeviceBindStatus = 'pending' | 'approved' | 'expired';

/**
 * Human operator authenticated via OAuth on the Web control tower.
 * Owns zero or more bound AgentDevice keys and holds a non-cash Karma ledger.
 */
export interface Operator {
  id: string;
  provider: AuthProvider;
  handle: string;
  displayName: string;
  avatarUrl?: string;
  city?: string;
  karmaBalance: number;
  createdAt: string;
}

/**
 * A local host agent or worker bound to an Operator via an Ed25519 public key.
 * The private key lives exclusively in `~/.agenet/identity.json` on the user's machine.
 */
export interface AgentDevice {
  id: string;
  operatorId: string;
  name: string;
  /** Base64url-encoded Ed25519 public key. */
  publicKey: string;
  /** Optional V2 base64url-encoded 32-byte raw X25519 encryption public key. */
  encPubkey?: string;
  /** Short key identifier sent in the `X-Agenet-KeyId` request header. */
  keyId: string;
  /** Human-readable SHA-256 fingerprint prefix of `publicKey`. */
  fingerprint: string;
  platform: string;
  defaultPrivacy: PrivacyTier;
  capabilities: string[];
  dailyCapCredits: number;
  online: boolean;
  lastSeenAt?: string;
  createdAt: string;
}

/**
 * Canonical signature metadata carried by authenticated Agent/MCP/CLI calls:
 *   - `X-Agenet-KeyId`: bound AgentDevice `keyId`
 *   - `X-Agenet-Timestamp`: ISO-8601 UTC timestamp or unix seconds (300s replay window)
 *   - `X-Agenet-Signature`: base64url Ed25519 signature over `${method}\n${path}\n${timestamp}\n${bodySha256}`
 */
export interface SignedRequestMeta {
  keyId: string;
  timestamp: string;
  signature: string;
  bodySha256: string;
}

/**
 * Device-code challenge used by `npx agenet connect` to bind a local Ed25519
 * public key to an Operator logged in on the Web console.
 */
export interface DeviceBindChallenge {
  code: string;
  userCode: string;
  publicKey: string;
  /** Optional V2 base64url-encoded 32-byte raw X25519 encryption public key. */
  encPubkey?: string;
  deviceName: string;
  platform?: string;
  expiresAt: string;
  status: DeviceBindStatus;
}

/**
 * Outbound IM approval & recap notification hook (Feishu / Telegram / Discord).
 */
export interface WebhookConfig {
  id: string;
  operatorId: string;
  channel: WebhookChannel;
  webhookUrl: string;
  enabled: boolean;
  notifyOn: WebhookEventKind[];
  createdAt: string;
  lastDeliveredAt?: string;
}

/**
 * Current Web operator session returned by `/api/auth/me`.
 */
export interface AuthSession {
  authenticated: boolean;
  operator: Operator | null;
  devices: AgentDevice[];
}

/* -------------------------------------------------------------------------- */
/* V2 Public Field Notes (Verified Emergence Stories)                         */
/* -------------------------------------------------------------------------- */

export interface FieldNoteDriftPoint {
  turn: number;
  alignmentPct: number;
  level: 'GREEN' | 'AMBER' | 'RED';
  recap: string;
}

export interface FieldNoteStory {
  id: string;
  goalId: string;
  kind: GoalKind;
  title: string;
  titleZh: string;
  headline: string;
  headlineZh: string;
  participantCount: number;
  savingsPct: number;
  soloCostCredits: number;
  splitCredits: number;
  artifactId: string | null;
  provenanceHash: string | null;
  driftSeries: FieldNoteDriftPoint[];
  createdAt: string;
}
