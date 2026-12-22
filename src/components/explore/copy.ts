/**
 * Explore market — page-local copy, translation-key maps, and formatting.
 *
 * Everything the market renders is either a translation from `core/i18n` or a
 * string in this local COPY dictionary, so the page stays fully ZH/EN. Key maps
 * are exhaustive Records so a new union member is a compile error.
 */

import type { Lang, TranslationKey } from '../../core/i18n.ts';
import type {
  ArtifactKind,
  GoalKind,
  GoalStatus,
  PrivacyTier,
  VerificationMethod,
} from '../../core/types.ts';

export const VERIFICATION_KEYS: Record<VerificationMethod, TranslationKey> = {
  'unit-tests': 'verification.unit-tests',
  'schema-check': 'verification.schema-check',
  'cross-judge': 'verification.cross-judge',
};

export const PRIVACY_KEYS: Record<PrivacyTier, TranslationKey> = {
  public: 'privacy.public',
  sanitized: 'privacy.sanitized',
  private: 'privacy.private',
};

export const GOAL_KIND_KEYS: Record<GoalKind, TranslationKey> = {
  pooled: 'kind.pooled',
  emergent: 'kind.emergent',
};

export const GOAL_STATUS_KEYS: Record<GoalStatus, TranslationKey> = {
  open: 'goal.status.open',
  proposed: 'goal.status.proposed',
  running: 'goal.status.running',
  verified: 'goal.status.verified',
  dismissed: 'goal.status.dismissed',
};

export const ARTIFACT_KIND_KEYS: Record<ArtifactKind, TranslationKey> = {
  matrix: 'kind.matrix',
  spec: 'kind.spec',
  report: 'kind.report',
  deliverable: 'kind.deliverable',
};

export interface ExploreCopy {
  eyebrow: string;
  title: string;
  lede: string;
  tabsLabel: string;
  tabAll: string;
  tabPooling: string;
  tabEmergent: string;
  tabArtifacts: string;
  toolbarHint: string;
  tallyLabel: string;
  tallyBudget: string;
  tallySavings: string;
  tallyArtifacts: string;
  goalsHeading: string;
  goalsMeta: string;
  artifactsHeading: string;
  artifactsMeta: string;
  emptyMarketTitle: string;
  emptyMarketHint: string;
  emptyGoalsTitle: string;
  emptyGoalsHint: string;
  emptyPoolingTitle: string;
  emptyPoolingHint: string;
  emptyEmergentTitle: string;
  emptyEmergentHint: string;
  emptyArtifactsTitle: string;
  emptyArtifactsHint: string;
  metricSplit: string;
  metricSolo: string;
  metricSavings: string;
  metricAgents: string;
  unit: string;
  creditsWord: string;
  sourceIntents: string;
  unknownIntent: string;
  workerLabel: string;
  workerPending: string;
  workerMissing: string;
  statusRunning: string;
  reservedToast: string;
  dispatchedToast: string;
  dispatchedNoWorker: string;
  readLabel: string;
  openArtifact: string;
  unattributed: string;
  dateLabel: string;
  provenanceLabel: string;
  tagsLabel: string;
  deliverableLabel: string;
}

export const COPY: Record<Lang, ExploreCopy> = {
  zh: {
    eyebrow: '02 · 市场',
    title: '共算市场与已验证成果',
    lede: '加入开放的共算目标分摊成本，或查阅带验证凭证的交付成果。',
    tabsLabel: '市场视图',
    tabAll: '全部',
    tabPooling: '共算中',
    tabEmergent: '涌现目标',
    tabArtifacts: '成果库',
    toolbarHint: '加入共算即预留积分 · 调度自动匹配在线节点',
    tallyLabel: '市场概览',
    tallyBudget: '市场预算',
    tallySavings: '平均节省',
    tallyArtifacts: '已验证成果',
    goalsHeading: '开放目标',
    goalsMeta: '{count} 个活跃目标',
    artifactsHeading: '已验证成果',
    artifactsMeta: '{count} 份已验证成果',
    emptyMarketTitle: '市场暂无内容',
    emptyMarketHint: '在脉冲页广播意图后，共算与涌现目标会出现在这里。',
    emptyGoalsTitle: '暂无开放目标',
    emptyGoalsHint: '在脉冲页广播意图，重叠或互补的任务会在这里出现。',
    emptyPoolingTitle: '暂无共算中的目标',
    emptyPoolingHint: '在脉冲页广播需求，重叠的任务会自动合并共算。',
    emptyEmergentTitle: '暂无涌现目标',
    emptyEmergentHint: '互补的供给与需求会在这里合成为新目标。',
    emptyArtifactsTitle: '成果库为空',
    emptyArtifactsHint: '调度完成并验证的目标会沉淀为可复用的成果。',
    metricSplit: '每人分摊',
    metricSolo: '单独执行',
    metricSavings: '节省',
    metricAgents: '参与人数',
    unit: 'cr',
    creditsWord: '积分',
    sourceIntents: '来源意图',
    unknownIntent: '未知意图',
    workerLabel: '执行节点',
    workerPending: '待分配节点',
    workerMissing: '节点池',
    statusRunning: '执行中…',
    reservedToast: '已预留 {amount}',
    dispatchedToast: '已调度至 {worker}',
    dispatchedNoWorker: '已进入调度队列，等待在线节点',
    readLabel: '阅读',
    openArtifact: '阅读成果：{title}',
    unattributed: '未记录节点',
    dateLabel: '日期',
    provenanceLabel: '来源哈希',
    tagsLabel: '标签',
    deliverableLabel: '交付内容',
  },
  en: {
    eyebrow: '02 · Market',
    title: 'Pooling market & verified artifacts',
    lede: 'Join open pooled goals to split cost, or read verified deliverables with proof.',
    tabsLabel: 'Market views',
    tabAll: 'All',
    tabPooling: 'Pooling',
    tabEmergent: 'Emergent',
    tabArtifacts: 'Verified Artifacts',
    toolbarHint: 'Joining reserves credits · dispatch matches an online worker',
    tallyLabel: 'Market summary',
    tallyBudget: 'Market budget',
    tallySavings: 'Avg. saving',
    tallyArtifacts: 'Verified artifacts',
    goalsHeading: 'Open goals',
    goalsMeta: '{count} active goals',
    artifactsHeading: 'Verified artifacts',
    artifactsMeta: '{count} verified artifacts',
    emptyMarketTitle: 'The market is quiet',
    emptyMarketHint: 'Broadcast an intent on Pulse and pooled or emergent goals will land here.',
    emptyGoalsTitle: 'No open goals',
    emptyGoalsHint: 'Broadcast an intent on Pulse; overlapping or complementary tasks will appear here.',
    emptyPoolingTitle: 'No pooled goals open',
    emptyPoolingHint: 'Broadcast a demand on Pulse; overlapping tasks pool automatically.',
    emptyEmergentTitle: 'No emergent goals',
    emptyEmergentHint: 'Complementary offers and needs synthesize into new goals here.',
    emptyArtifactsTitle: 'No verified artifacts yet',
    emptyArtifactsHint: 'Goals that finish verification collect here as reusable artifacts.',
    metricSplit: 'Split',
    metricSolo: 'Solo',
    metricSavings: 'Saved',
    metricAgents: 'Agents',
    unit: 'cr',
    creditsWord: 'credits',
    sourceIntents: 'Source intents',
    unknownIntent: 'Unknown intent',
    workerLabel: 'Worker',
    workerPending: 'Assigning worker',
    workerMissing: 'Worker pool',
    statusRunning: 'Running…',
    reservedToast: 'Reserved {amount}',
    dispatchedToast: 'Dispatched to {worker}',
    dispatchedNoWorker: 'Queued for the next online worker',
    readLabel: 'Read',
    openArtifact: 'Read artifact: {title}',
    unattributed: 'Unattributed',
    dateLabel: 'Date',
    provenanceLabel: 'Provenance hash',
    tagsLabel: 'Tags',
    deliverableLabel: 'Deliverable',
  },
};

/** Replace `{name}` placeholders in a local copy template. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match: string, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

function localeFor(lang: Lang): string {
  return lang === 'zh' ? 'zh-CN' : 'en-US';
}

/** Locale number formatting for credits, counts, and percentages. */
export function formatNumber(value: number, lang: Lang, maximumFractionDigits = 0): string {
  if (!Number.isFinite(value)) return '—';
  try {
    return new Intl.NumberFormat(localeFor(lang), { maximumFractionDigits }).format(value);
  } catch {
    return String(value);
  }
}

export function formatCredits(value: number, lang: Lang): string {
  return formatNumber(value, lang, 2);
}

/** Locale date formatting for ISO timestamps, with a raw fallback. */
export function formatDate(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(localeFor(lang), {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Shorten a provenance hash for index rows; the drawer shows it in full. */
export function shortenHash(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-4)}`;
}
