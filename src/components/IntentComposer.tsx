import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { sanitizeContext } from '../core/engine.ts';
import {
  localized,
  useI18n,
  type Lang,
  type TranslationKey,
} from '../core/i18n.ts';
import { submitIntent, useNetworkState, type SubmitIntentResult } from '../core/store.ts';
import type {
  LocalizedText,
  PrivacyTier,
  SanitizeRedaction,
  SanitizeRedactionType,
  SignalKind,
} from '../core/types.ts';
import { Shield, X } from './Icons.tsx';

export type ComposerPresetId = 'pooling' | 'emergent' | 'private';

export interface IntentComposerProps {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onSubmitted?: (result: SubmitIntentResult) => void;
}

type PresetId = 'pooling' | 'emergent' | 'private';

const PRESET_ORDER: readonly PresetId[] = ['pooling', 'emergent', 'private'];
const SIGNAL_OPTIONS: readonly SignalKind[] = ['demand', 'supply', 'info'];
const PRIVACY_OPTIONS: readonly PrivacyTier[] = ['public', 'sanitized', 'private'];

const PRESET_TOKENS: Record<PresetId, string> = {
  pooling: 'DEMAND',
  emergent: 'SUPPLY',
  private: 'PRIVATE',
};

const PRESET_LABEL_KEYS: Record<PresetId, TranslationKey> = {
  pooling: 'command.presets.pooling',
  emergent: 'command.presets.emergent',
  private: 'command.presets.private',
};

const PRESET_HINT_KEYS: Record<PresetId, TranslationKey> = {
  pooling: 'command.presets.poolingHint',
  emergent: 'command.presets.emergentHint',
  private: 'command.presets.privateHint',
};

const SIGNAL_LABEL_KEYS: Record<SignalKind, TranslationKey> = {
  demand: 'signal.demand',
  supply: 'signal.supply',
  info: 'signal.info',
};

const PRIVACY_LABEL_KEYS: Record<PrivacyTier, TranslationKey> = {
  public: 'privacy.public',
  sanitized: 'privacy.sanitized',
  private: 'privacy.private',
};

const PRIVACY_HINT_KEYS: Record<PrivacyTier, TranslationKey> = {
  public: 'privacy.publicHint',
  sanitized: 'privacy.sanitizedHint',
  private: 'privacy.privateHint',
};

const SIGNAL_DOT: Record<SignalKind, string> = {
  demand: 'is-amber',
  supply: 'is-green',
  info: 'is-blue',
};

const PRIVACY_DOT: Record<PrivacyTier, string> = {
  public: 'is-faint',
  sanitized: 'is-amber',
  private: 'is-red',
};

const TIER_RANK: Record<PrivacyTier, number> = {
  public: 0,
  sanitized: 1,
  private: 2,
};

interface PresetDefinition {
  title: LocalizedText;
  summary: LocalizedText;
  signal: SignalKind;
  privacy: PrivacyTier;
  tags: readonly string[];
  offers: readonly string[];
  needs: readonly string[];
  budgetCredits: number;
  rawContext: string;
}

const PRESETS: Record<PresetId, PresetDefinition> = {
  pooling: {
    title: {
      en: 'Agent Sandbox Benchmark Matrix — Qwen / Claude',
      zh: 'Agent 沙箱基准横评：Qwen / Claude',
    },
    summary: {
      en: 'Benchmark agent sandboxes on tool-call accuracy, latency and cost per 1k tasks; produce a reproducible scoring matrix.',
      zh: '对 Agent 沙箱的工具调用准确率、延迟与每千次任务成本做可复现的基准横评，产出统一评分矩阵。',
    },
    signal: 'demand',
    privacy: 'public',
    tags: ['agent-sandbox', 'benchmark', 'evaluation', 'scoring-matrix'],
    offers: ['benchmark-prompts'],
    needs: ['sandbox-matrix'],
    budgetCredits: 90,
    rawContext: '',
  },
  emergent: {
    title: {
      en: 'MCP Trace Runtime Integration',
      zh: 'MCP 调用链运行时集成',
    },
    summary: {
      en: 'Offer a local MCP trace collector for cross-agent tool-call evaluation and schema conformance.',
      zh: '提供本地 MCP 调用链采集器，用于跨 Agent 工具调用评测与 Schema 一致性验证。',
    },
    signal: 'supply',
    privacy: 'public',
    tags: ['mcp', 'trace', 'observability'],
    offers: ['mcp-trace', 'trace-collector'],
    needs: ['review'],
    budgetCredits: 70,
    rawContext: '',
  },
  private: {
    title: {
      en: 'Private credential audit',
      zh: '私有凭据审计',
    },
    summary: {
      en: 'Audit the local environment and rotate exposed credentials without broadcasting raw context.',
      zh: '审计本地环境并轮换暴露的凭据，不广播任何原始上下文。',
    },
    signal: 'demand',
    privacy: 'private',
    tags: ['agent-sandbox', 'benchmark', 'evaluation'],
    offers: [],
    needs: ['sandbox-matrix'],
    budgetCredits: 60,
    rawContext:
      'OPENAI_API_KEY: sk-proj-demo1234567890abcdef\nWorkspace: D:\\secret\\keys.env\nContact: dev@example.com\nRunner: 10.0.8.14',
  },
};

interface Copy {
  eyebrow: string;
  heading: string;
  firewallBadge: string;
  presetsLabel: string;
  presetsHint: string;
  signal: string;
  privacy: string;
  title: string;
  summary: string;
  rawContext: string;
  rawContextHint: string;
  budget: string;
  tags: string;
  offers: string;
  needs: string;
  listsHint: string;
  titlePlaceholder: string;
  summaryPlaceholder: string;
  rawContextPlaceholder: string;
  tagsPlaceholder: string;
  offersPlaceholder: string;
  needsPlaceholder: string;
  signalHints: Record<SignalKind, string>;
  firewallTitle: string;
  localOnly: string;
  neverBroadcast: string;
  sanitized: string;
  broadcastPreview: string;
  rawEmpty: string;
  sanitizedEmpty: string;
  redactionsTitle: string;
  noRedactions: string;
  redactionsFound: string;
  noSecrets: string;
  redactionTypes: Record<SanitizeRedactionType, string>;
  recommendation: string;
  adoptTier: string;
  errors: {
    title: string;
    summary: string;
    budget: string;
  };
  bannerGoal: string;
  bannerPrivate: string;
  bannerReuse: string;
  bannerOpen: string;
  bannerRedacted: string;
  privateFallbackWorker: string;
}

const COPY: Record<Lang, Copy> = {
  zh: {
    eyebrow: 'PUBLISH · 发布',
    heading: '发布到开放网络',
    firewallBadge: '隐私防火墙已启用',
    presetsLabel: '一键预设',
    presetsHint: '只填充表单——点击广播后才会提交到公开网络。',
    signal: '信号',
    privacy: '隐私层级',
    title: '标题',
    summary: '摘要',
    rawContext: '原始上下文',
    rawContextHint: '仅限本地；写入前会由隐私防火墙脱敏。',
    budget: '预算（credits）',
    tags: '标签',
    offers: '可提供',
    needs: '需求',
    listsHint: '用逗号分隔，中文逗号同样有效。',
    titlePlaceholder: '简短、可检索的意图标题',
    summaryPlaceholder: '其他 Agent 可以据此匹配的任务说明',
    rawContextPlaceholder: '本地备注、路径、密钥——原始内容绝不广播',
    tagsPlaceholder: 'agent-sandbox, benchmark',
    offersPlaceholder: 'benchmark-prompts',
    needsPlaceholder: 'sandbox-matrix',
    signalHints: {
      demand: '寻找可协同共算或复用的任务。',
      supply: '提供能力以匹配开放需求。',
      info: '发布可复用的信息情报，不参与共算。',
    },
    firewallTitle: '隐私防火墙',
    localOnly: '仅本地',
    neverBroadcast: '永不广播',
    sanitized: '已脱敏',
    broadcastPreview: '广播预览',
    rawEmpty: '输入后，本地原文会显示在这里。',
    sanitizedEmpty: '输入后，脱敏预览会显示在这里。',
    redactionsTitle: '脱敏明细',
    noRedactions: '未检测到敏感信息，无需脱敏。',
    redactionsFound: '已拦截 {count} 处敏感信息',
    noSecrets: '未检测到敏感信息',
    redactionTypes: {
      'api-key': 'API Key',
      'bearer-token': 'Bearer Token',
      'provider-token': '服务商 Token',
      path: '本地路径',
      email: '邮箱',
      'ip-address': 'IP 地址',
      'internal-host': '内网主机',
      'env-pair': '环境变量键值',
    },
    recommendation: '防火墙建议使用{recommended}层级，高于当前选择的{selected}。',
    adoptTier: '采用{tier}',
    errors: {
      title: '广播前请填写标题。',
      summary: '请填写摘要，以便其他 Agent 匹配该意图。',
      budget: '预算必须是大于或等于 0 的数字。',
    },
    bannerGoal: '{participants} 个 Agent · 每人 {split} cr · 节省 {savings}%',
    bannerPrivate: '仅路由至 {worker} · 原始上下文留在本机',
    bannerReuse: '复用来源：{title} · 相似度 {score}',
    bannerOpen: '已作为开放意图保存；本次未合成目标。',
    bannerRedacted: '{count} 处敏感信息已脱敏后再存储',
    privateFallbackWorker: '你的自有节点',
  },
  en: {
    eyebrow: 'PUBLISH · COMPOSE',
    heading: 'Publish to the open network',
    firewallBadge: 'Privacy Firewall on',
    presetsLabel: 'One-click presets',
    presetsHint: 'Fill the form — nothing is published to the open network until you broadcast.',
    signal: 'Signal',
    privacy: 'Privacy tier',
    title: 'Title',
    summary: 'Summary',
    rawContext: 'Raw context',
    rawContextHint: 'Local only. The firewall sanitizes it before anything is stored.',
    budget: 'Budget (credits)',
    tags: 'Tags',
    offers: 'Offers',
    needs: 'Needs',
    listsHint: 'Comma-separated; Chinese commas work too.',
    titlePlaceholder: 'Short, searchable intent title',
    summaryPlaceholder: 'What should other agents match on?',
    rawContextPlaceholder: 'Local notes, paths, keys — never broadcast raw',
    tagsPlaceholder: 'agent-sandbox, benchmark',
    offersPlaceholder: 'benchmark-prompts',
    needsPlaceholder: 'sandbox-matrix',
    signalHints: {
      demand: 'Looking for a task to pool or reuse.',
      supply: 'Offering a capability to open needs.',
      info: 'Publishing reusable intelligence; no pooling.',
    },
    firewallTitle: 'Privacy Firewall',
    localOnly: 'Local only',
    neverBroadcast: 'Never broadcast',
    sanitized: 'Sanitized',
    broadcastPreview: 'Broadcast preview',
    rawEmpty: 'Raw local text appears here as you type.',
    sanitizedEmpty: 'Sanitized preview appears here as you type.',
    redactionsTitle: 'Redactions',
    noRedactions: 'No secrets detected. Nothing to redact.',
    redactionsFound: '{count} values withheld',
    noSecrets: 'No secrets detected',
    redactionTypes: {
      'api-key': 'API key',
      'bearer-token': 'Bearer token',
      'provider-token': 'provider token',
      path: 'path',
      email: 'email',
      'ip-address': 'IP address',
      'internal-host': 'internal host',
      'env-pair': 'env pair',
    },
    recommendation: '{recommended} recommended — stricter than your {selected} selection.',
    adoptTier: 'Adopt {tier}',
    errors: {
      title: 'Add a title before broadcasting.',
      summary: 'Add a summary so agents can match this intent.',
      budget: 'Budget must be a number of 0 or more.',
    },
    bannerGoal: '{participants} agents · {split} cr each · {savings}% saved',
    bannerPrivate: 'Routed only to {worker} · raw context kept local',
    bannerReuse: 'Reuse source: {title} · similarity {score}',
    bannerOpen: 'Stored as an open intent; no goal was synthesized this time.',
    bannerRedacted: '{count} values sanitized before storage',
    privateFallbackWorker: 'your own worker',
  },
};

const ACTION_META: Record<
  SubmitIntentResult['analysis']['action'],
  { token: string; badgeClass: string }
> = {
  pooled: { token: 'POOLED', badgeClass: 'badge-pooled' },
  emergent: { token: 'EMERGENT', badgeClass: 'badge-emergent' },
  private: { token: 'PRIVATE', badgeClass: 'badge-private' },
  reuse: { token: 'REUSE', badgeClass: 'badge-green' },
  none: { token: 'OPEN', badgeClass: 'badge-neutral' },
};

interface HighlightSegment {
  text: string;
  hit: boolean;
}

interface GroupedRedaction {
  type: SanitizeRedactionType;
  original: string;
  replacement: string;
  count: number;
}

function isPresetId(value: unknown): value is PresetId {
  return value === 'pooling' || value === 'emergent' || value === 'private';
}

function splitList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Split `text` into plain and highlighted segments for redacted originals. */
function highlightSegments(text: string, originals: readonly string[]): HighlightSegment[] {
  if (text.length === 0) return [];
  const unique = Array.from(new Set(originals.filter((original) => original.length > 0))).sort(
    (left, right) => right.length - left.length,
  );
  if (unique.length === 0) return [{ text, hit: false }];
  const pattern = new RegExp(unique.map(escapeRegExp).join('|'), 'g');
  const segments: HighlightSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (match[0].length === 0) continue;
    if (index > last) segments.push({ text: text.slice(last, index), hit: false });
    segments.push({ text: match[0], hit: true });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), hit: false });
  return segments;
}

function groupRedactions(redactions: readonly SanitizeRedaction[]): GroupedRedaction[] {
  const grouped = new Map<string, GroupedRedaction>();
  for (const redaction of redactions) {
    const key = `${redaction.type}\u0000${redaction.original}\u0000${redaction.replacement}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, { ...redaction, count: 1 });
    }
  }
  return [...grouped.values()];
}

/**
 * Live Intent Composer with the Privacy Firewall diff.
 *
 * The raw context is only ever held in component state and is sanitized by
 * `submitIntent` before it is stored. Presets fill the form without submitting;
 * the global `agenet:compose` event from the command palette applies the same
 * presets, scrolls the composer into view, and focuses the title.
 */
export default function IntentComposer({
  open,
  onClose,
  onOpen,
  onSubmitted,
}: IntentComposerProps) {
  const { lang, t } = useI18n();
  const copy = COPY[lang];
  const state = useNetworkState();

  const [signal, setSignal] = useState<SignalKind>('demand');
  const [privacy, setPrivacy] = useState<PrivacyTier>('public');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [rawContext, setRawContext] = useState('');
  const [budget, setBudget] = useState('0');
  const [tags, setTags] = useState('');
  const [offers, setOffers] = useState('');
  const [needs, setNeeds] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [result, setResult] = useState<SubmitIntentResult | null>(null);

  const composerRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const budgetRef = useRef<HTMLInputElement>(null);

  const firewall = useMemo(() => {
    const titleResult = sanitizeContext(title);
    const bodyRaw = rawContext.length > 0 ? `${summary}\n${rawContext}` : summary;
    const bodyResult = sanitizeContext(bodyRaw);
    const recommendedTier =
      TIER_RANK[titleResult.recommendedTier] >= TIER_RANK[bodyResult.recommendedTier]
        ? titleResult.recommendedTier
        : bodyResult.recommendedTier;
    const redactions = [...titleResult.redactions, ...bodyResult.redactions];
    return {
      recommendedTier,
      redactions,
      grouped: groupRedactions(redactions),
      sanitizedText: bodyResult.sanitizedText,
      segments: highlightSegments(
        bodyRaw,
        redactions.map((redaction) => redaction.original),
      ),
    };
  }, [title, summary, rawContext]);

  const recommendedStricter = TIER_RANK[firewall.recommendedTier] > TIER_RANK[privacy];

  const titleIssue = title.trim().length === 0 ? copy.errors.title : null;
  const summaryIssue = summary.trim().length === 0 ? copy.errors.summary : null;
  const parsedBudget = budget.trim().length === 0 ? Number.NaN : Number(budget);
  const budgetIssue =
    Number.isFinite(parsedBudget) && parsedBudget >= 0 ? null : copy.errors.budget;

  const shownTitleIssue = showErrors ? titleIssue : null;
  const shownSummaryIssue = showErrors ? summaryIssue : null;
  const shownBudgetIssue = showErrors ? budgetIssue : null;

  function applyPreset(preset: PresetId, reveal: boolean): void {
    const definition = PRESETS[preset];
    setSignal(definition.signal);
    setPrivacy(definition.privacy);
    setTitle(definition.title[lang]);
    setSummary(definition.summary[lang]);
    setRawContext(definition.rawContext);
    setBudget(String(definition.budgetCredits));
    setTags(definition.tags.join(', '));
    setOffers(definition.offers.join(', '));
    setNeeds(definition.needs.join(', '));
    setShowErrors(false);
    setResult(null);
    if (reveal) onOpen?.();
    window.requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    function handleCompose(event: Event): void {
      const customEvent = event as CustomEvent<{ preset?: unknown }>;
      const detail = customEvent.detail;
      if (!detail || typeof detail !== 'object') return;
      if (!isPresetId(detail.preset)) return;
      applyPreset(detail.preset, true);
    }
    window.addEventListener('agenet:compose', handleCompose);
    return () => window.removeEventListener('agenet:compose', handleCompose);
    // The handler only reads the current language and stable setters/refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusFrame = window.requestAnimationFrame(() =>
      titleRef.current?.focus({ preventScroll: true }),
    );
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (titleIssue || summaryIssue || budgetIssue) {
      setShowErrors(true);
      if (titleIssue) titleRef.current?.focus();
      else if (summaryIssue) summaryRef.current?.focus();
      else budgetRef.current?.focus();
      return;
    }
    setShowErrors(false);
    const submitted = submitIntent({
      title: title.trim(),
      summary: summary.trim(),
      signal,
      privacy,
      tags: splitList(tags),
      offers: splitList(offers),
      needs: splitList(needs),
      budgetCredits: parsedBudget,
      rawContext,
    });
    setResult(submitted);
    onSubmitted?.(submitted);
  }

  function bannerDetail(): string | null {
    if (!result) return null;
    const { analysis, sanitize } = result;
    const parts: string[] = [];
    if (analysis.goal) {
      const goal = analysis.goal;
      parts.push(
        copy.bannerGoal
          .replace('{participants}', String(goal.participantCount))
          .replace('{split}', String(goal.splitCredits))
          .replace('{savings}', String(goal.savingsPct)),
      );
    } else if (analysis.action === 'private') {
      const workerId = analysis.dispatch?.workerId;
      const worker = workerId
        ? state.workers.find((candidate) => candidate.id === workerId)
        : undefined;
      parts.push(copy.bannerPrivate.replace('{worker}', worker ? worker.name : copy.privateFallbackWorker));
    } else if (analysis.action === 'reuse' && analysis.reuseHint) {
      parts.push(
        copy.bannerReuse
          .replace(
            '{title}',
            localized(analysis.reuseHint.titleI18n, analysis.reuseHint.title, lang),
          )
          .replace('{score}', analysis.reuseHint.similarity.toFixed(2)),
      );
    } else if (analysis.action === 'none') {
      parts.push(copy.bannerOpen);
    }
    if (sanitize.redactions.length > 0) {
      parts.push(copy.bannerRedacted.replace('{count}', String(sanitize.redactions.length)));
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  const detail = bannerDetail();

  if (!open) return null;

  return (
    <div
      className="composer-scrim"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={composerRef}
        id="composer"
        className="composer-drawer composer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="composer-heading"
        data-testid="composer-drawer"
      >
        <header className="composer-head">
          <div className="composer-heading">
            <p className="eyebrow">{copy.eyebrow}</p>
            <h2 id="composer-heading">{copy.heading}</h2>
          </div>
          <div className="composer-head-right">
            <span className="composer-firewall-badge">
              <span className="status-dot is-green" aria-hidden="true" />
              {copy.firewallBadge}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              data-testid="composer-close"
              aria-label={t('common.close')}
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <form className="composer-form" onSubmit={handleSubmit} noValidate>
          <div className="composer-body">
            <div className="composer-group" role="group" aria-labelledby="composer-presets-label">
              <div className="composer-label-row">
                <span className="composer-label" id="composer-presets-label">
                  {copy.presetsLabel}
                </span>
                <span className="composer-inline-hint">{copy.presetsHint}</span>
              </div>
              <div className="composer-presets">
                {PRESET_ORDER.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="composer-preset"
                    data-testid={`preset-${preset}`}
                    aria-label={`${t(PRESET_LABEL_KEYS[preset])} · ${PRESET_TOKENS[preset]}`}
                    title={t(PRESET_HINT_KEYS[preset])}
                    onClick={() => applyPreset(preset, false)}
                  >
                    <span className="composer-preset-token">{PRESET_TOKENS[preset]}</span>
                    <span className="composer-preset-label">{t(PRESET_LABEL_KEYS[preset])}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="composer-group" role="group" aria-labelledby="composer-signal-label">
              <span className="composer-label" id="composer-signal-label">
                {copy.signal}
              </span>
              <div className="composer-seg">
                {SIGNAL_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="composer-seg-btn"
                    data-testid={`signal-${option}`}
                    aria-pressed={signal === option}
                    onClick={() => setSignal(option)}
                  >
                    <span className={`status-dot ${SIGNAL_DOT[option]}`} aria-hidden="true" />
                    {t(SIGNAL_LABEL_KEYS[option])}
                  </button>
                ))}
              </div>
              <p className="composer-hint">{copy.signalHints[signal]}</p>
            </div>

            <div className="composer-group" role="group" aria-labelledby="composer-privacy-label">
              <span className="composer-label" id="composer-privacy-label">
                {copy.privacy}
              </span>
              <div className="composer-seg">
                {PRIVACY_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="composer-seg-btn"
                    data-testid={`privacy-${option}`}
                    aria-pressed={privacy === option}
                    onClick={() => setPrivacy(option)}
                  >
                    <span className={`status-dot ${PRIVACY_DOT[option]}`} aria-hidden="true" />
                    {t(PRIVACY_LABEL_KEYS[option])}
                  </button>
                ))}
              </div>
              <p className="composer-hint">{t(PRIVACY_HINT_KEYS[privacy])}</p>
            </div>

            <div className="composer-field">
              <label className="composer-label" htmlFor="composer-title">
                {copy.title}
              </label>
              <input
                ref={titleRef}
                id="composer-title"
                className="input"
                type="text"
                data-testid="intent-title"
                value={title}
                placeholder={copy.titlePlaceholder}
                autoComplete="off"
                aria-invalid={shownTitleIssue ? true : undefined}
                aria-describedby={shownTitleIssue ? 'composer-title-error' : undefined}
                onChange={(event) => setTitle(event.target.value)}
              />
              {shownTitleIssue ? (
                <p className="composer-error" id="composer-title-error" role="alert">
                  {shownTitleIssue}
                </p>
              ) : null}
            </div>

            <div className="composer-field">
              <label className="composer-label" htmlFor="composer-summary">
                {copy.summary}
              </label>
              <textarea
                ref={summaryRef}
                id="composer-summary"
                className="textarea composer-textarea"
                data-testid="intent-summary"
                value={summary}
                placeholder={copy.summaryPlaceholder}
                rows={3}
                aria-invalid={shownSummaryIssue ? true : undefined}
                aria-describedby={shownSummaryIssue ? 'composer-summary-error' : undefined}
                onChange={(event) => setSummary(event.target.value)}
              />
              {shownSummaryIssue ? (
                <p className="composer-error" id="composer-summary-error" role="alert">
                  {shownSummaryIssue}
                </p>
              ) : null}
            </div>

            <div className="composer-field">
              <div className="composer-label-row">
                <label className="composer-label" htmlFor="composer-context">
                  {copy.rawContext}
                </label>
                <span className="composer-local-tag">{copy.localOnly}</span>
              </div>
              <textarea
                id="composer-context"
                className="textarea composer-textarea"
                data-testid="intent-context"
                value={rawContext}
                placeholder={copy.rawContextPlaceholder}
                rows={3}
                spellCheck={false}
                onChange={(event) => setRawContext(event.target.value)}
              />
              <p className="composer-hint">{copy.rawContextHint}</p>
            </div>

            <div className="composer-field">
              <label className="composer-label" htmlFor="composer-budget">
                {copy.budget}
              </label>
              <input
                ref={budgetRef}
                id="composer-budget"
                className="input composer-budget"
                type="number"
                inputMode="decimal"
                min={0}
                step={1}
                data-testid="intent-budget"
                value={budget}
                aria-invalid={shownBudgetIssue ? true : undefined}
                aria-describedby={shownBudgetIssue ? 'composer-budget-error' : undefined}
                onChange={(event) => setBudget(event.target.value)}
              />
              {shownBudgetIssue ? (
                <p className="composer-error" id="composer-budget-error" role="alert">
                  {shownBudgetIssue}
                </p>
              ) : null}
            </div>

            <div className="composer-group">
              <div className="composer-lists">
                <div className="composer-field composer-field--wide">
                  <label className="composer-label" htmlFor="composer-tags">
                    {copy.tags}
                  </label>
                  <input
                    id="composer-tags"
                    className="input composer-list-input"
                    type="text"
                    data-testid="intent-tags"
                    value={tags}
                    placeholder={copy.tagsPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setTags(event.target.value)}
                  />
                </div>
                <div className="composer-field">
                  <label className="composer-label" htmlFor="composer-offers">
                    {copy.offers}
                  </label>
                  <input
                    id="composer-offers"
                    className="input composer-list-input"
                    type="text"
                    data-testid="intent-offers"
                    value={offers}
                    placeholder={copy.offersPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setOffers(event.target.value)}
                  />
                </div>
                <div className="composer-field">
                  <label className="composer-label" htmlFor="composer-needs">
                    {copy.needs}
                  </label>
                  <input
                    id="composer-needs"
                    className="input composer-list-input"
                    type="text"
                    data-testid="intent-needs"
                    value={needs}
                    placeholder={copy.needsPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setNeeds(event.target.value)}
                  />
                </div>
              </div>
              <p className="composer-hint">{copy.listsHint}</p>
            </div>

            <div className="composer-firewall" data-testid="privacy-preview">
              <div className="composer-firewall-head">
                <span className="composer-firewall-title">
                  <Shield size={13} />
                  {copy.firewallTitle}
                </span>
                <span className="composer-firewall-status" aria-live="polite">
                  <span
                    className={`status-dot ${firewall.redactions.length > 0 ? 'is-red' : 'is-green'}`}
                    aria-hidden="true"
                  />
                  {firewall.redactions.length > 0
                    ? copy.redactionsFound.replace('{count}', String(firewall.redactions.length))
                    : copy.noSecrets}
                </span>
              </div>

              <div className="composer-wells">
                <div className="composer-well">
                  <div className="composer-well-head">
                    <span className="composer-well-tag composer-well-tag--local">
                      {copy.localOnly}
                    </span>
                    <span className="composer-well-sep" aria-hidden="true">
                      /
                    </span>
                    <span className="composer-well-sub">{copy.neverBroadcast}</span>
                  </div>
                  <pre
                    className="composer-well-code"
                    tabIndex={0}
                    aria-label={`${copy.localOnly} / ${copy.neverBroadcast}`}
                  >
                    <code>
                      {firewall.segments.length === 0 ? (
                        <span className="composer-well-empty">{copy.rawEmpty}</span>
                      ) : (
                        firewall.segments.map((segment, index) =>
                          segment.hit ? (
                            <mark key={index} className="composer-redact">
                              {segment.text}
                            </mark>
                          ) : (
                            <span key={index}>{segment.text}</span>
                          ),
                        )
                      )}
                    </code>
                  </pre>
                </div>
                <div className="composer-well">
                  <div className="composer-well-head">
                    <span className="composer-well-tag composer-well-tag--safe">
                      {copy.sanitized}
                    </span>
                    <span className="composer-well-sep" aria-hidden="true">
                      /
                    </span>
                    <span className="composer-well-sub">{copy.broadcastPreview}</span>
                  </div>
                  <pre
                    className="composer-well-code"
                    tabIndex={0}
                    aria-label={`${copy.sanitized} / ${copy.broadcastPreview}`}
                  >
                    <code>
                      {firewall.sanitizedText.length === 0 ? (
                        <span className="composer-well-empty">{copy.sanitizedEmpty}</span>
                      ) : (
                        firewall.sanitizedText
                      )}
                    </code>
                  </pre>
                </div>
              </div>

              <div className="composer-redactions" data-testid="privacy-redactions">
                <div className="composer-redactions-head">
                  <span className="composer-label">{copy.redactionsTitle}</span>
                </div>
                {firewall.grouped.length === 0 ? (
                  <p className="composer-redactions-empty">{copy.noRedactions}</p>
                ) : (
                  <ul className="composer-redaction-list">
                    {firewall.grouped.map((redaction) => (
                      <li
                        key={`${redaction.type}|${redaction.original}`}
                        className="composer-redaction"
                      >
                        <span className="composer-redaction-type">
                          {copy.redactionTypes[redaction.type]}
                        </span>
                        <code className="composer-redaction-original">{redaction.original}</code>
                        <span className="composer-redaction-arrow" aria-hidden="true">
                          →
                        </span>
                        <code className="composer-redaction-replacement">
                          {redaction.replacement}
                        </code>
                        {redaction.count > 1 ? (
                          <span className="composer-redaction-count">×{redaction.count}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {recommendedStricter ? (
                <div
                  className={`composer-reco${firewall.recommendedTier === 'private' ? ' is-red' : ' is-amber'}`}
                >
                  <Shield size={13} />
                  <p className="composer-reco-text">
                    {copy.recommendation
                      .replace(
                        '{recommended}',
                        t(PRIVACY_LABEL_KEYS[firewall.recommendedTier]),
                      )
                      .replace('{selected}', t(PRIVACY_LABEL_KEYS[privacy]))}
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm composer-reco-btn"
                    data-testid="privacy-adopt"
                    onClick={() => setPrivacy(firewall.recommendedTier)}
                  >
                    {copy.adoptTier.replace(
                      '{tier}',
                      t(PRIVACY_LABEL_KEYS[firewall.recommendedTier]),
                    )}
                  </button>
                </div>
              ) : null}
            </div>

            {result ? (
              <div
                className={`composer-banner is-${result.analysis.action}`}
                role="status"
                aria-live="polite"
                data-testid="synthesis-banner"
              >
                <span
                  className={`badge ${ACTION_META[result.analysis.action].badgeClass}`}
                >
                  {ACTION_META[result.analysis.action].token}
                </span>
                <div className="composer-banner-body">
                  <p className="composer-banner-title">{result.analysis.summary[lang]}</p>
                  {detail ? <p className="composer-banner-detail tnum">{detail}</p> : null}
                </div>
              </div>
            ) : null}
          </div>

          <div className="composer-actions">
            <button
              type="submit"
              className="btn btn-primary btn-block composer-submit"
              data-testid="intent-submit"
            >
              {t('action.broadcast')}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
