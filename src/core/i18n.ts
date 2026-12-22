/**
 * agenet.si — bilingual dictionary and language store.
 *
 * Shared by the shell and every page. The module avoids direct DOM globals so
 * it also type-checks under the Worker tsconfig; browser APIs are reached
 * through guarded `globalThis` casts.
 *
 * Storage key: `agenet_lang` (matches the boot scripts in index.html).
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { LocalizedText } from './types.ts';

export type Lang = 'zh' | 'en';

export const LANG_STORAGE_KEY = 'agenet_lang';
const DEFAULT_LANG: Lang = 'zh';

/* -------------------------------------------------------------------------- */
/* Dictionaries                                                               */
/* -------------------------------------------------------------------------- */

const zh = {
  'brand.tagline': '跨用户 Agent 任务汇聚与调度网络',

  'nav.primary': '主导航',
  'nav.mobile': '移动端主导航',
  'nav.pulse': '脉冲',
  'nav.explore': '探索',
  'nav.console': '控制台',
  'nav.docs': '文档',
  'nav.skipToContent': '跳到主要内容',
  'nav.pending': '{count} 项待处理',
  'nav.consolePending': '控制台 · {count} 项待处理',

  'lang.label': '语言',
  'lang.zh': '中文',
  'lang.en': 'English',
  'lang.switchToZh': '切换到中文',
  'lang.switchToEn': 'Switch to English',

  'theme.label': '主题',
  'theme.light': '浅色',
  'theme.dark': '深色',
  'theme.switchToLight': '切换到浅色主题',
  'theme.switchToDark': '切换到深色主题',

  'topbar.nodes': '{count} 个节点',
  'topbar.spot': '{online} 个节点 · {rate} cr/1k',
  'topbar.spotAria': '实时现货率：{online} 个节点在线，每千单位 {rate} credits',

  'command.open': '打开命令面板',
  'command.title': '命令面板',
  'command.placeholder': '搜索页面、预设或操作…',
  'command.searchLabel': '搜索命令',
  'command.empty': '没有匹配的命令',
  'command.emptyHint': '试试「探索」「共算」或「主题」',
  'command.hint': '↑↓ 选择 · ↵ 执行 · Esc 关闭',
  'command.group.routes': '页面',
  'command.group.presets': '意图预设',
  'command.group.actions': '操作',
  'command.routes.pulse': '脉冲 · 控制塔',
  'command.routes.explore': '探索 · 共算市场',
  'command.routes.console': '控制台 · 收件箱与账本',
  'command.routes.docs': '文档 · Skill / MCP / CLI',
  'command.presets.pooling': '测试协同共算',
  'command.presets.poolingHint': 'DEMAND 同质任务：与现有沙箱基准意图重叠，立即触发共算分摊',
  'command.presets.emergent': '测试涌现目标',
  'command.presets.emergentHint': 'SUPPLY 互补能力：以供给匹配开放需求并生成新目标',
  'command.presets.private': '测试私有脱敏',
  'command.presets.privateHint': 'PRIVATE 隔离：包含示例密钥与本地路径，演示隐私防火墙',
  'command.toggleTheme': '切换主题',
  'command.toggleThemeHint': '浅色 / 深色',
  'command.toggleLanguage': '切换语言',
  'command.toggleLanguageHint': '中文 / English',
  'command.copyCli': '复制 CLI 命令',
  'command.copyCliHint': 'npx agenet connect',
  'command.copied': '已复制',
  'command.close': '关闭命令面板',

  'signal.label': '信号',
  'signal.demand': '需求',
  'signal.supply': '供给',
  'signal.info': '信息',
  'signal.all': '全部',

  'privacy.label': '隐私层级',
  'privacy.public': '公开',
  'privacy.sanitized': '已脱敏',
  'privacy.private': '私有',
  'privacy.publicHint': '可进入公共共算与社区节点调度',
  'privacy.sanitizedHint': '仅广播脱敏后的意图，原文不出本机',
  'privacy.privateHint': '仅路由到你的自有节点，不参与任何外部比对',

  'goal.kind.pooled': '共算目标',
  'goal.kind.emergent': '涌现目标',
  'goal.status.open': '开放中',
  'goal.status.proposed': '待批准',
  'goal.status.running': '执行中',
  'goal.status.verified': '已验证',
  'goal.status.dismissed': '已忽略',

  'kind.pooled': '共算',
  'kind.emergent': '涌现',
  'kind.matrix': '矩阵',
  'kind.spec': '规范',
  'kind.report': '报告',
  'kind.deliverable': '交付物',

  'intent.status.open': '开放',
  'intent.status.pooled': '已共算',
  'intent.status.matched': '已匹配',
  'intent.status.dispatched': '已调度',
  'intent.status.isolated': '已隔离',

  'status.open': '开放',
  'status.proposed': '待批准',
  'status.running': '执行中',
  'status.verified': '已验证',
  'status.dismissed': '已忽略',
  'status.isolated': '已隔离',
  'status.pooled': '已共算',
  'status.matched': '已匹配',
  'status.dispatched': '已调度',

  'verification.unit-tests': '单元测试',
  'verification.schema-check': 'Schema 校验',
  'verification.cross-judge': '交叉评审',

  'worker.label': '节点',
  'worker.own': '自有节点',
  'worker.community': '社区沙箱',
  'worker.online': '在线',
  'worker.offline': '离线',
  'worker.owner': '所有者',
  'worker.dailyCap': '每日积分上限',
  'worker.defaultPrivacy': '默认隐私层级',
  'worker.usedToday': '今日已用',

  'credits.label': 'Karma 积分',
  'credits.short': '积分',
  'spot.label': '现货率',
  'spot.unit': 'cr/1k',
  'nodes.label': '节点',
  'nodes.online': '{online} 个节点在线',

  'kpi.activeIntents': '活跃意图',
  'kpi.synthesizedGoals': '合成目标',
  'kpi.onlineWorkers': '在线节点',
  'kpi.spotRate': '现货率',
  'kpi.tokensSaved': '节省 Token',
  'kpi.pendingProposals': '待处理提案',

  'common.copy': '复制',
  'common.copied': '已复制',
  'common.close': '关闭',
  'common.approve': '批准',
  'common.dismiss': '忽略',
  'common.undo': '撤销',
  'common.pending': '待处理',
  'common.cancel': '取消',
  'common.confirm': '确认',
  'common.search': '搜索',
  'common.all': '全部',
  'common.open': '打开',
  'common.reset': '重置',
  'common.resetDemo': '重置演示数据',
  'common.more': '更多',
  'common.learnMore': '了解更多',
  'common.empty': '暂无内容',
  'common.error': '出错了',
  'common.retry': '重试',
  'common.on': '开启',
  'common.off': '关闭',

  'action.broadcast': '广播意图',
  'action.joinPool': '+1 共算',
  'action.joined': '已加入',
  'action.dispatch': '调度 / 领取',
  'action.copyMarkdown': '复制 Markdown',
  'action.copiedMarkdown': '已复制 Markdown',

  'inbox.title': '目标收件箱',
  'inbox.pending': '待处理提案',
  'inbox.recap': '一句话摘要',
  'inbox.costImpact': '费用影响',
  'inbox.empty': '收件箱已清空',
  'inbox.emptyHint': '没有待处理的提案。合成目标会在这里等待你的批准。',
  'inbox.approved': '已批准，目标开始执行',
  'inbox.dismissed': '已忽略该提案',
  'inbox.undone': '已撤销上一步操作',

  'ledger.title': 'Karma 账本',
  'ledger.balance': '余额',
  'ledger.delta': '积分变动',
  'ledger.timestamp': '时间',
  'ledger.type': '类型',
  'ledger.description': '说明',
  'ledger.counterparty': '对手方',
  'ledger.compliance': '仅互助积分 · 非现金 · 零托管',
  'ledger.type.seed-credit': '创世额度',
  'ledger.type.seed-debit': '初始扣减',
  'ledger.type.pool-reserve': '共算预留',
  'ledger.type.worker-reward': '节点奖励',
  'ledger.type.goal-approval': '目标批准',
  'ledger.type.refund': '退款',
  'ledger.type.adjustment': '调整',
} as const;

export type TranslationKey = keyof typeof zh;

const en = {
  'brand.tagline': 'Cross-user agent task convergence and dispatch network',

  'nav.primary': 'Primary navigation',
  'nav.mobile': 'Mobile navigation',
  'nav.pulse': 'Pulse',
  'nav.explore': 'Explore',
  'nav.console': 'Console',
  'nav.docs': 'Docs',
  'nav.skipToContent': 'Skip to main content',
  'nav.pending': '{count} pending',
  'nav.consolePending': 'Console · {count} pending',

  'lang.label': 'Language',
  'lang.zh': 'Chinese',
  'lang.en': 'English',
  'lang.switchToZh': 'Switch to Chinese',
  'lang.switchToEn': 'Switch to English',

  'theme.label': 'Theme',
  'theme.light': 'Light',
  'theme.dark': 'Dark',
  'theme.switchToLight': 'Switch to light theme',
  'theme.switchToDark': 'Switch to dark theme',

  'topbar.nodes': '{count} nodes',
  'topbar.spot': '{online} nodes · {rate} cr/1k',
  'topbar.spotAria': 'Live spot rate: {online} nodes online at {rate} credits per 1k',

  'command.open': 'Open command palette',
  'command.title': 'Command palette',
  'command.placeholder': 'Search pages, presets, and actions…',
  'command.searchLabel': 'Search commands',
  'command.empty': 'No matching commands',
  'command.emptyHint': 'Try "explore", "pooling", or "theme"',
  'command.hint': '↑↓ to move · ↵ to run · Esc to close',
  'command.group.routes': 'Pages',
  'command.group.presets': 'Intent presets',
  'command.group.actions': 'Actions',
  'command.routes.pulse': 'Pulse · Control tower',
  'command.routes.explore': 'Explore · Pooling market',
  'command.routes.console': 'Console · Inbox & ledger',
  'command.routes.docs': 'Docs · Skill / MCP / CLI',
  'command.presets.pooling': 'Test pooling',
  'command.presets.poolingHint': 'DEMAND duplicate task: overlaps the sandbox benchmark intent and pools instantly',
  'command.presets.emergent': 'Test emergent goal',
  'command.presets.emergentHint': 'SUPPLY complementary capability: matches an open need and drafts a new goal',
  'command.presets.private': 'Test private redaction',
  'command.presets.privateHint': 'PRIVATE isolation: carries a sample key and local path to demo the Privacy Firewall',
  'command.toggleTheme': 'Toggle theme',
  'command.toggleThemeHint': 'Light / dark',
  'command.toggleLanguage': 'Toggle language',
  'command.toggleLanguageHint': 'Chinese / English',
  'command.copyCli': 'Copy CLI command',
  'command.copyCliHint': 'npx agenet connect',
  'command.copied': 'Copied',
  'command.close': 'Close command palette',

  'signal.label': 'Signal',
  'signal.demand': 'Demand',
  'signal.supply': 'Supply',
  'signal.info': 'Info',
  'signal.all': 'All',

  'privacy.label': 'Privacy tier',
  'privacy.public': 'Public',
  'privacy.sanitized': 'Sanitized',
  'privacy.private': 'Private',
  'privacy.publicHint': 'Eligible for public pooling and community workers',
  'privacy.sanitizedHint': 'Only the sanitized intent is broadcast; raw context stays local',
  'privacy.privateHint': 'Routed only to your own workers; never compared externally',

  'goal.kind.pooled': 'Pooled goal',
  'goal.kind.emergent': 'Emergent goal',
  'goal.status.open': 'Open',
  'goal.status.proposed': 'Proposed',
  'goal.status.running': 'Running',
  'goal.status.verified': 'Verified',
  'goal.status.dismissed': 'Dismissed',

  'kind.pooled': 'Pooled',
  'kind.emergent': 'Emergent',
  'kind.matrix': 'Matrix',
  'kind.spec': 'Spec',
  'kind.report': 'Report',
  'kind.deliverable': 'Deliverable',

  'intent.status.open': 'Open',
  'intent.status.pooled': 'Pooled',
  'intent.status.matched': 'Matched',
  'intent.status.dispatched': 'Dispatched',
  'intent.status.isolated': 'Isolated',

  'status.open': 'Open',
  'status.proposed': 'Proposed',
  'status.running': 'Running',
  'status.verified': 'Verified',
  'status.dismissed': 'Dismissed',
  'status.isolated': 'Isolated',
  'status.pooled': 'Pooled',
  'status.matched': 'Matched',
  'status.dispatched': 'Dispatched',

  'verification.unit-tests': 'Unit tests',
  'verification.schema-check': 'Schema check',
  'verification.cross-judge': 'Cross-judge',

  'worker.label': 'Workers',
  'worker.own': 'Own worker',
  'worker.community': 'Community sandbox',
  'worker.online': 'Online',
  'worker.offline': 'Offline',
  'worker.owner': 'Owner',
  'worker.dailyCap': 'Daily credit cap',
  'worker.defaultPrivacy': 'Default privacy tier',
  'worker.usedToday': 'Used today',

  'credits.label': 'Karma credits',
  'credits.short': 'credits',
  'spot.label': 'Spot rate',
  'spot.unit': 'cr/1k',
  'nodes.label': 'Nodes',
  'nodes.online': '{online} nodes online',

  'kpi.activeIntents': 'Active intents',
  'kpi.synthesizedGoals': 'Synthesized goals',
  'kpi.onlineWorkers': 'Online workers',
  'kpi.spotRate': 'Spot rate',
  'kpi.tokensSaved': 'Tokens saved',
  'kpi.pendingProposals': 'Pending proposals',

  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.close': 'Close',
  'common.approve': 'Approve',
  'common.dismiss': 'Dismiss',
  'common.undo': 'Undo',
  'common.pending': 'Pending',
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.search': 'Search',
  'common.all': 'All',
  'common.open': 'Open',
  'common.reset': 'Reset',
  'common.resetDemo': 'Reset demo state',
  'common.more': 'More',
  'common.learnMore': 'Learn more',
  'common.empty': 'Nothing here yet',
  'common.error': 'Something went wrong',
  'common.retry': 'Retry',
  'common.on': 'On',
  'common.off': 'Off',

  'action.broadcast': 'Broadcast intent',
  'action.joinPool': '+1 Pool',
  'action.joined': 'Joined',
  'action.dispatch': 'Dispatch / claim',
  'action.copyMarkdown': 'Copy Markdown',
  'action.copiedMarkdown': 'Markdown copied',

  'inbox.title': 'Goal inbox',
  'inbox.pending': 'Pending proposals',
  'inbox.recap': 'One-line recap',
  'inbox.costImpact': 'Cost impact',
  'inbox.empty': 'Inbox zero',
  'inbox.emptyHint': 'No pending proposals. Synthesized goals will wait here for your approval.',
  'inbox.approved': 'Approved · goal is running',
  'inbox.dismissed': 'Proposal dismissed',
  'inbox.undone': 'Last inbox action undone',

  'ledger.title': 'Karma ledger',
  'ledger.balance': 'Balance',
  'ledger.delta': 'Delta credits',
  'ledger.timestamp': 'Timestamp',
  'ledger.type': 'Type',
  'ledger.description': 'Description',
  'ledger.counterparty': 'Counterparty',
  'ledger.compliance': 'Mutual-aid credits only · Non-cash · Zero custody',
  'ledger.type.seed-credit': 'Genesis grant',
  'ledger.type.seed-debit': 'Seed debit',
  'ledger.type.pool-reserve': 'Pool reserve',
  'ledger.type.worker-reward': 'Worker reward',
  'ledger.type.goal-approval': 'Goal approval',
  'ledger.type.refund': 'Refund',
  'ledger.type.adjustment': 'Adjustment',
} as const satisfies Record<TranslationKey, string>;

/** Both dictionaries are guaranteed to contain exactly the same keys. */
export const translations: Record<Lang, Record<TranslationKey, string>> = {
  zh,
  en,
};

/* -------------------------------------------------------------------------- */
/* Guarded browser bridges (Worker tsconfig has no DOM lib)                   */
/* -------------------------------------------------------------------------- */

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface DocumentElementLike {
  lang: string;
}

function getStorage(): StorageLike | null {
  try {
    const storage = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

function getDocumentElement(): DocumentElementLike | null {
  const documentLike = (
    globalThis as unknown as { document?: { documentElement?: DocumentElementLike } }
  ).document;
  return documentLike?.documentElement ?? null;
}

function readStoredLang(): Lang {
  const storage = getStorage();
  if (!storage) return DEFAULT_LANG;
  try {
    const saved = storage.getItem(LANG_STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    /* ignore unreadable storage */
  }
  return DEFAULT_LANG;
}

function applyDocumentLang(lang: Lang): void {
  const root = getDocumentElement();
  if (root) root.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

let currentLang: Lang = readStoredLang();
const langListeners = new Set<() => void>();
applyDocumentLang(currentLang);

function notifyLang(): void {
  for (const listener of [...langListeners]) listener();
}

function persistLang(lang: Lang): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

/** Current language without subscribing (safe outside React render). */
export function getLang(): Lang {
  return currentLang;
}

export function setLang(lang: Lang): void {
  if (lang !== 'zh' && lang !== 'en') return;
  const changed = lang !== currentLang;
  currentLang = lang;
  persistLang(lang);
  applyDocumentLang(lang);
  if (changed) notifyLang();
}

export function toggleLang(): void {
  setLang(currentLang === 'zh' ? 'en' : 'zh');
}

export function subscribeLang(listener: () => void): () => void {
  langListeners.add(listener);
  return () => {
    langListeners.delete(listener);
  };
}

/** Interpolate `{name}` placeholders in a translated template. */
export function translate(
  lang: Lang,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dictionary = translations[lang] ?? translations[DEFAULT_LANG];
  const template = dictionary[key] ?? translations[DEFAULT_LANG][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** Pick the active language of a bilingual record, with a fallback. */
export function localized(value: LocalizedText | undefined, fallback: string, lang: Lang): string {
  return value?.[lang] || fallback;
}

export interface I18n {
  lang: Lang;
  setLang(lang: Lang): void;
  toggleLang(): void;
  t(key: TranslationKey, vars?: Record<string, string | number>): string;
}

export function useI18n(): I18n {
  const lang = useSyncExternalStore(subscribeLang, getLang, () => DEFAULT_LANG);
  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(lang, key, vars),
    [lang],
  );
  return { lang, setLang, toggleLang, t };
}
