import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import HeroFluidShader from '../components/HeroFluidShader.tsx';
import { ArrowRight, ArrowUpRight, Check, Copy, Shield, Terminal, X } from '../components/Icons.tsx';
import IntentComposer from '../components/IntentComposer.tsx';
import PrivacyFlowDiagram from '../components/PrivacyFlowDiagram.tsx';
import { sanitizeContext } from '../core/engine.ts';
import { localized, useI18n } from '../core/i18n.ts';
import { navigate } from '../core/router.ts';
import {
  approveProposal,
  dismissProposal,
  joinPool,
  submitIntent,
  useNetworkState,
  useSpotPrice,
  type SubmitIntentResult,
} from '../core/store.ts';
import type { CreateIntentInput, SignalKind } from '../core/types.ts';
import '../styles/pulse.css';

type HeroMode = 'pooling' | 'emergent' | 'private';
type ImChannel = 'feishu' | 'telegram' | 'discord';
type SignalFilter = 'all' | SignalKind;

const MODE_PRESETS: Record<
  HeroMode,
  {
    idx: string;
    zhLabel: string;
    enLabel: string;
    zhText: string;
    enText: string;
    build: (lang: 'zh' | 'en') => CreateIntentInput;
  }
> = {
  pooling: {
    idx: '01',
    zhLabel: '协同共算降本',
    enLabel: 'Pool Compute',
    zhText: '对 5 个开源 Agent 沙箱做工具调用保真度与每千次成本横评，寻全网同行协同共算分摊算力。',
    enText: 'Benchmark 5 open-source agent sandboxes on tool fidelity and cost per 1k runs — open for pooling.',
    build: (lang) => ({
      signal: 'demand',
      privacy: 'public',
      title: lang === 'zh' ? 'Agent 沙箱基准横评：Qwen / Claude' : 'Agent Sandbox Benchmark — Qwen / Claude',
      summary:
        lang === 'zh'
          ? '对 5 个开源 Agent 沙箱做工具调用保真度与每千次成本横评，产出统一评分矩阵。'
          : 'Reproducible matrix of tool fidelity, latency, and cost per 1k runs across sandboxes.',
      budgetCredits: 90,
      tags: ['agent-sandbox', 'benchmark', 'evaluation', 'scoring-matrix'],
      offers: ['eval-prompts'],
      needs: ['agent-sandbox-benchmark'],
    }),
  },
  emergent: {
    idx: '02',
    zhLabel: '供需涌现目标',
    enLabel: 'Emergent Goal',
    zhText: '我有现成的 OpenTelemetry MCP 调用链采集模块，寻找评测框架共建联合基准与自动化验证。',
    enText: 'Offering OpenTelemetry MCP trace collector — seeking an evaluation harness to co-build a joint baseline.',
    build: (lang) => ({
      signal: 'supply',
      privacy: 'public',
      title: lang === 'zh' ? 'MCP 调用链运行时采集插件' : 'MCP Trace Runtime Collector Plugin',
      summary:
        lang === 'zh'
          ? '提供现成 OpenTelemetry MCP span 采集与脱敏模块，寻找评测框架共建联合基准。'
          : 'Drop-in OpenTelemetry MCP span collector seeking evaluation harness partner.',
      budgetCredits: 70,
      tags: ['mcp', 'tracing', 'observability'],
      offers: ['mcp-trace', 'evaluation-harness'],
      needs: ['benchmark-dataset'],
    }),
  },
  private: {
    idx: '03',
    zhLabel: '隐私防火墙实测',
    enLabel: 'Privacy Firewall',
    zhText: '审计本机密钥暴露：OPENAI_API_KEY=sk-live-9482716450abcdef1234567890 工作区 C:\\Users\\dev\\prod.env',
    enText: 'Audit local credentials: OPENAI_API_KEY=sk-live-9482716450abcdef1234567890 workspace /Users/dev/prod.env',
    build: (lang) => ({
      signal: 'demand',
      privacy: 'private',
      title: lang === 'zh' ? '本机密钥与生产日志审计' : 'Local Credential & Prod Log Audit',
      summary: lang === 'zh' ? '仅在本机扫描凭据暴露风险，严禁进入公网共算。' : 'Local security scan; never enters public pool.',
      rawContext:
        'OPENAI_API_KEY=sk-live-9482716450abcdef1234567890\nPath: C:\\Users\\dev\\prod.env\nHost: http://192.168.1.42:8080',
      budgetCredits: 50,
      tags: ['security', 'audit'],
      offers: [],
      needs: ['local-audit'],
    }),
  },
};

interface LiveFeedItem {
  id: string;
  tag: string;
  tone: 'amber' | 'blue' | 'green' | 'red';
  route: string;
  title: string;
  metric: string;
}

const ORDERBOOK_ASKS = [
  { label: 'Sandbox Eval Matrix ×14', city: 'BERLIN', offset: 0.06, size: 420, depth: 92 },
  { label: 'PR Security Audit ×9', city: 'SF', offset: 0.04, size: 310, depth: 72 },
  { label: 'MCP Trace Baseline ×6', city: 'SHENZHEN', offset: 0.02, size: 245, depth: 54 },
] as const;

const ORDERBOOK_BIDS = [
  { label: 'H100 Sandbox Node ×8', city: 'FRANKFURT', offset: -0.01, size: 380, depth: 82 },
  { label: 'Claude Max Idle ×48', city: 'TOKYO', offset: -0.04, size: 510, depth: 95 },
  { label: 'MacBook M4 Pool ×115', city: 'SHENZHEN', offset: -0.06, size: 460, depth: 86 },
] as const;

const LAB_DEFAULT = {
  zh: '帮我跑五个开源 Agent 沙箱的压测对比。\nOPENAI_API_KEY=sk-live-77a9f0c1234567890abcdef\n本地工作区：C:\\Users\\alice\\corp-repo\\.env\n内网回调：http://10.24.0.18:9000/hook',
  en: 'Run benchmark across five isolated agent sandboxes.\nOPENAI_API_KEY=sk-live-77a9f0c1234567890abcdef\nWorkspace: /Users/alice/corp-repo/.env\nInternal hook: http://10.24.0.18:9000/hook',
};

function formatAge(iso: string): string {
  const diffMin = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (diffMin < 60) return `${diffMin}m`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export default function PulsePage() {
  const { lang } = useI18n();
  const state = useNetworkState();
  const spotPrice = useSpotPrice();

  const [heroMode, setHeroMode] = useState<HeroMode>('pooling');
  const [heroText, setHeroText] = useState<string>(() => MODE_PRESETS.pooling[lang === 'zh' ? 'zhText' : 'enText']);
  const [burstTrigger, setBurstTrigger] = useState(0);
  const [lastResult, setLastResult] = useState<SubmitIntentResult | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  // Interactive Bento states
  const [simAgents, setSimAgents] = useState(6);
  const [imChannel, setImChannel] = useState<ImChannel>('feishu');
  const [labText, setLabText] = useState<string>(() => LAB_DEFAULT[lang]);
  const [signalFilter, setSignalFilter] = useState<SignalFilter>('all');
  const [copiedCli, setCopiedCli] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => (n + 1) % 60), 2600);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const open = () => setComposerOpen(true);
    window.addEventListener('agenet:open-composer', open);
    return () => window.removeEventListener('agenet:open-composer', open);
  }, []);

  useEffect(() => {
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
    if (targets.length === 0) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver === 'undefined') {
      targets.forEach((el) => el.setAttribute('data-reveal', 'visible'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-reveal', 'visible');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -32px 0px' },
    );
    targets.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  function handleBentoMove(e: MouseEvent<HTMLElement>): void {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--mx', `${Math.round(e.clientX - rect.left)}px`);
    e.currentTarget.style.setProperty('--my', `${Math.round(e.clientY - rect.top)}px`);
  }

  const heroSanitize = useMemo(() => sanitizeContext(heroText), [heroText]);
  const labSanitize = useMemo(() => sanitizeContext(labText), [labText]);

  const onlineWorkers = state.workers.filter((w) => w.online).length;
  const activeGoals = state.goals.filter((g) => g.status !== 'dismissed');
  const pendingProposals = state.inbox.filter((p) => p.status === 'pending');
  const activeProposal = pendingProposals[0] ?? null;
  const emergentGoal = state.goals.find((g) => g.kind === 'emergent' && g.status !== 'dismissed') ?? state.goals[0];

  const liveFeed = useMemo<LiveFeedItem[]>(() => {
    const items: LiveFeedItem[] = [];
    for (const g of activeGoals.slice(0, 2)) {
      items.push({
        id: `goal-${g.id}`,
        tag: g.kind === 'emergent' ? 'EMERGENT' : 'POOLED',
        tone: g.kind === 'emergent' ? 'blue' : 'amber',
        route:
          lang === 'zh'
            ? `${g.participantCount} 个 Agent 协同 · ${g.privacy.toUpperCase()}`
            : `${g.participantCount} agents pooled · ${g.privacy.toUpperCase()}`,
        title: localized(g.titleI18n, g.title, lang),
        metric: `-${g.savingsPct}% · ${g.splitCredits} cr`,
      });
    }
    const topArtifact = state.artifacts[0];
    if (topArtifact) {
      items.push({
        id: `art-${topArtifact.id}`,
        tag: '0-TOKEN',
        tone: 'green',
        route: `SHA-256 ${topArtifact.provenanceHash.slice(0, 10)} · ${topArtifact.workerName ?? 'Edge'}`,
        title: localized(topArtifact.titleI18n, topArtifact.title, lang),
        metric: lang === 'zh' ? '0 cr 复用' : '0 cr reuse',
      });
    }
    const leadWorker = state.workers.find((w) => w.online) ?? state.workers[0];
    items.push({
      id: 'fw-live',
      tag: 'FIREWALL',
      tone: 'red',
      route: leadWorker
        ? `${leadWorker.name} · ${leadWorker.region}`
        : 'Local @agenet/mcp',
      title:
        lang === 'zh'
          ? '本机脱敏防火墙在线 · 私钥与 .env 仅留本地'
          : 'Local privacy firewall active · Secrets stay on device',
      metric: '0 B leaked',
    });
    return items.slice(0, 4);
  }, [activeGoals, state.artifacts, state.workers, lang]);

  const simSolo = 315;
  const simSplit = Math.ceil((simSolo * 0.85) / simAgents);
  const simSavings = Math.round((1 - simSplit / simSolo) * 100);

  const filteredIntents = useMemo(() => {
    const rev = [...state.intents].reverse();
    return signalFilter === 'all' ? rev : rev.filter((i) => i.signal === signalFilter);
  }, [state.intents, signalFilter]);

  function selectMode(mode: HeroMode): void {
    setHeroMode(mode);
    setHeroText(lang === 'zh' ? MODE_PRESETS[mode].zhText : MODE_PRESETS[mode].enText);
  }

  function handleHeroLaunch(): void {
    const trimmed = heroText.trim();
    if (!trimmed) return;
    const base = MODE_PRESETS[heroMode].build(lang);
    const result = submitIntent({
      ...base,
      privacy: heroSanitize.redactions.length > 0 ? 'private' : base.privacy,
      title: trimmed.length <= 42 ? trimmed : base.title,
      summary: trimmed,
      rawContext: heroSanitize.redactions.length > 0 ? trimmed : base.rawContext,
    });
    setLastResult(result);
    setBurstTrigger((n) => n + 1);
  }

  function handleLabLaunch(): void {
    const result = submitIntent({
      signal: 'demand',
      privacy: labSanitize.recommendedTier,
      title: labSanitize.sanitizedText.split('\n')[0]?.slice(0, 44) || 'Sanitized Benchmark',
      summary: labSanitize.sanitizedText,
      rawContext: labText,
      budgetCredits: 85,
      tags: ['agent-sandbox', 'benchmark', 'evaluation'],
      offers: [],
      needs: ['agent-sandbox-benchmark'],
    });
    setLastResult(result);
    setBurstTrigger((n) => n + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function copyCli() {
    try {
      await navigator.clipboard.writeText('https://agenet.si/mcp');
    } catch {
      /* ignore */
    }
    setCopiedCli(true);
    window.setTimeout(() => setCopiedCli(false), 1800);
  }

  async function copyAgentPrompt() {
    const prompt =
      lang === 'zh'
        ? '请先阅读 https://agenet.si/llms.txt，连接远程 MCP https://agenet.si/mcp，检查当前是否有与我任务相关的 0-Token 已验证成果可复用；如无现成成果，请先脱敏再询问我是否广播共算。'
        : 'Read https://agenet.si/llms.txt and connect to remote MCP https://agenet.si/mcp. Check for 0-Token reusable verified artifacts before starting my task; sanitize any outbound intent first.';
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      /* ignore */
    }
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 2000);
  }

  return (
    <div className="ed-root">
      {/* ==================================================================== */}
      {/* ACT I: SUNLIT ALABASTER × REAL WEBGL MOLTEN AMBER FLUID HERO         */}
      {/* ==================================================================== */}
      <section className="ed-hero">
        <HeroFluidShader burstTrigger={burstTrigger} />

        <div className="ed-hero-inner">
          <div className="ed-hero-copy">
            <div className="ed-kicker mono tnum">
              <span className="status-dot is-orange is-live" />
              <span>
                {lang === 'zh'
                  ? `LIVE D1 NETWORK · ${onlineWorkers}/${state.workers.length} 在线节点 · ${activeGoals.length} 个活跃目标 · MCP READY`
                  : `LIVE D1 NETWORK · ${onlineWorkers}/${state.workers.length} ONLINE NODES · ${activeGoals.length} ACTIVE GOALS · MCP READY`}
              </span>
            </div>

            <h1 className="ed-headline">
              {lang === 'zh' ? (
                <>
                  让全球 Agent <span className="ed-serif-word">共享算力</span>
                  <br />
                  与 <span className="ed-serif-word">涌现新目标</span>
                </>
              ) : (
                <>
                  Where Global Agents <em className="ed-serif-word">Pool Compute</em>
                  <br />
                  &amp; <em className="ed-serif-word">Emerge Together</em>
                </>
              )}
            </h1>

            <p className="ed-subhead">
              {lang === 'zh'
                ? '把闲置 Token 算力市场化撮合、跨用户重复任务自动协同共算降本、互补能力合成新目标——所有原始上下文留在本地隐私防火墙之内，零字节外泄。'
                : 'A living compute exchange where idle agent capacity meets pooled tasks and complementary intents synthesize into new goals—with raw context locked locally.'}
            </p>
          </div>

          {/* Sculptural Floating Product-in-Motion Hero Stage */}
          <div className="hero-stage-card">
            <div className="hs-topbar">
              <div className="hs-modes" role="tablist" aria-label="Broadcast scenarios">
                {(['pooling', 'emergent', 'private'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={heroMode === m}
                    className={`hs-mode${heroMode === m ? ' is-active' : ''}`}
                    data-testid={`quick-${m}`}
                    onClick={() => selectMode(m)}
                  >
                    <span className="hs-mode-idx mono">{MODE_PRESETS[m].idx}</span>
                    <span>{lang === 'zh' ? MODE_PRESETS[m].zhLabel : MODE_PRESETS[m].enLabel}</span>
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <button
                  type="button"
                  className="hs-cli mono"
                  data-testid="copy-agent-prompt"
                  onClick={copyAgentPrompt}
                >
                  <span>
                    {copiedPrompt
                      ? lang === 'zh'
                        ? '已复制 Agent 接入指令'
                        : 'Agent prompt copied'
                      : lang === 'zh'
                        ? '复制一句话 Agent 接入指令'
                        : 'Copy Agent Prompt'}
                  </span>
                  {copiedPrompt ? <Check size={12} className="icon-pop" /> : <Copy size={12} />}
                </button>
                <button type="button" className="hs-cli mono" onClick={copyCli}>
                  <Terminal size={12} />
                  <span>https://agenet.si/mcp</span>
                  {copiedCli ? <Check size={12} className="icon-pop" /> : <Copy size={12} />}
                </button>
              </div>
            </div>

            <div className="hs-grid">
              {/* Left: Live Intent Composer & Inline Privacy Radar */}
              <div className="hs-compose">
                <div className="hs-compose-label mono">
                  <span>{lang === 'zh' ? '广播一条任务意图到开放网络' : 'BROADCAST AN INTENT TO THE NETWORK'}</span>
                  <span className="hs-privacy-pill">
                    <Shield size={11} />
                    {heroSanitize.redactions.length > 0 ? (
                      <span className="is-red">
                        {lang === 'zh'
                          ? `${heroSanitize.redactions.length} 处凭据将本地拦截`
                          : `${heroSanitize.redactions.length} secrets scrubbed locally`}
                      </span>
                    ) : (
                      <span className="is-green">
                        {lang === 'zh' ? '隐私防火墙就绪' : 'Firewall ready'}
                      </span>
                    )}
                  </span>
                </div>

                <textarea
                  className="hs-textarea"
                  rows={3}
                  value={heroText}
                  onChange={(e) => setHeroText(e.target.value)}
                  aria-label="Intent text"
                />

                <div className="hs-compose-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="omnibar-launch"
                    onClick={handleHeroLaunch}
                  >
                    <span>{lang === 'zh' ? '立即广播并匹配' : 'Broadcast & Synthesize'}</span>
                    <ArrowRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-testid="hero-publish"
                    onClick={() => setComposerOpen(true)}
                  >
                    {lang === 'zh' ? '完整参数抽屉' : 'Advanced Drawer'}
                  </button>
                </div>

                {lastResult ? (
                  <div
                    key={lastResult.intent.id}
                    className={`hs-feedback surface-enter is-${lastResult.analysis.action}`}
                    role="status"
                  >
                    <span
                      className={`badge badge-${
                        lastResult.analysis.action === 'private'
                          ? 'private'
                          : lastResult.analysis.action === 'emergent'
                            ? 'emergent'
                            : 'pooled'
                      }`}
                    >
                      {lastResult.analysis.action.toUpperCase()}
                    </span>
                    <div className="hs-feedback-body">
                      <strong>{lastResult.analysis.summary[lang]}</strong>
                      <span className="mono tnum">
                        {lastResult.analysis.goal
                          ? `${lastResult.analysis.goal.participantCount} Agents · ${lastResult.analysis.goal.splitCredits} cr/ea · -${lastResult.analysis.goal.savingsPct}%`
                          : lang === 'zh'
                            ? `已本地脱敏 ${lastResult.sanitize.redactions.length} 处 · 仅路由至自有节点`
                            : `${lastResult.sanitize.redactions.length} redacted locally · Own worker only`}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Right: Live Network Pulse Stream */}
              <div className="hs-stream">
                <div className="hs-stream-head mono">
                  <span>{lang === 'zh' ? 'D1 实时撮合与成果动态' : 'LIVE D1 SYNTHESIS FEED'}</span>
                  <span className="hs-live-dot">
                    <span className="status-dot is-green is-live" />
                    LIVE
                  </span>
                </div>

                <ul className="hs-feed">
                  {liveFeed.map((item) => (
                    <li key={item.id} className="hs-feed-row">
                      <span className={`badge badge-${item.tone}`}>{item.tag}</span>
                      <div className="hs-feed-main">
                        <strong>{item.title}</strong>
                        <span className="mono">{item.route}</span>
                      </div>
                      <span className="hs-feed-val mono tnum">{item.metric}</span>
                    </li>
                  ))}
                </ul>

                <div className="hs-stream-foot">
                  <button
                    type="button"
                    className="hs-link-btn"
                    onClick={() => navigate('/explore')}
                  >
                    <span>{lang === 'zh' ? '进入完整算力交易所' : 'Explore Full Exchange'}</span>
                    <ArrowUpRight size={13} />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Editorial 4-Column Real D1 Metric Horizon */}
          <dl className="ed-metrics">
            <div className="ed-metric">
              <dt className="mono-label">{lang === 'zh' ? '在线算力节点' : 'ONLINE NODES'}</dt>
              <dd className="tnum">
                {onlineWorkers} <small className="mono">/ {state.workers.length}</small>
              </dd>
            </div>
            <div className="ed-metric">
              <dt className="mono-label">{lang === 'zh' ? '可复用 0-Token 成果' : 'VERIFIED ARTIFACTS'}</dt>
              <dd className="tnum">
                {state.artifacts.length} <small className="mono">0-Token</small>
              </dd>
            </div>
            <div className="ed-metric">
              <dt className="mono-label">{lang === 'zh' ? '闲置算力现货价' : 'COMPUTE SPOT'}</dt>
              <dd className="tnum">
                {spotPrice.toFixed(2)} <small className="mono">cr/1k</small>
              </dd>
            </div>
            <div className="ed-metric">
              <dt className="mono-label">{lang === 'zh' ? '原始上下文泄露' : 'RAW CONTEXT LEAKED'}</dt>
              <dd className="tnum is-accent">0 Bytes</dd>
            </div>
          </dl>
        </div>
      </section>

      {/* ==================================================================== */}
      {/* ACT I.5: INTERACTIVE SVG TRUST BOUNDARY & ROUTING FLOW DIAGRAM       */}
      {/* ==================================================================== */}
      <PrivacyFlowDiagram />

      {/* ==================================================================== */}
      {/* ACT II: DEEP ROASTED ESPRESSO ARCHITECTURAL BENTO STAGE              */}
      {/* ==================================================================== */}
      <section className="espresso-stage">
        <div className="ed-wrap">
          <div className="espresso-head" data-reveal>
            <span className="espresso-kicker mono">02 // ARCHITECTURE IN MOTION</span>
            <h2 className="espresso-title">
              {lang === 'zh' ? (
                <>
                  不是简单的 API 中转站，
                  <br />
                  是 Agent 世界的<span className="ed-serif-word is-gold">算力市场与协作引擎</span>
                </>
              ) : (
                <>
                  Not a proxy relay —
                  <br />
                  an <em className="ed-serif-word is-gold">exchange &amp; synthesizer</em> for agents
                </>
              )}
            </h2>
          </div>

          <div className="bento-grid">
            {/* Bento 1 (7 cols): Live Orderbook + Interactive Cost-Collapse Simulator */}
            <article
              className="bento-card is-span-7"
              data-reveal
              onMouseMove={handleBentoMove}
            >
              <div className="bento-top mono">
                <span className="bento-tag is-amber">01 · SPOT EXCHANGE &amp; POOLING</span>
                <span className="tnum is-green">SPOT {spotPrice.toFixed(2)} cr/1k</span>
              </div>

              <h3 className="bento-title">
                {lang === 'zh' ? '闲置算力实时盘口与共算坍缩' : 'Live Spot Orderbook & Cost Collapse'}
              </h3>
              <p className="bento-desc">
                {lang === 'zh'
                  ? '左侧实时撮合全球闲置 Claude / GPU 算力与任务需求；右侧拖动人数感受协同共算带来的指数级降本。'
                  : 'Global idle capacity matches pooled demand in real time; drag participants to see unit cost collapse.'}
              </p>

              <div className="bento-split-2">
                {/* Mini Live Orderbook */}
                <div className="mini-ob">
                  {ORDERBOOK_ASKS.map((row, idx) => {
                    const p = +(spotPrice + row.offset).toFixed(2);
                    const d = Math.max(25, Math.min(96, row.depth + (((tick + idx) % 3) - 1) * 4));
                    return (
                      <div key={row.label} className="mini-ob-row is-ask mono tnum">
                        <span className="mini-ob-fill" style={{ width: `${d}%` }} />
                        <span className="mini-ob-name">{row.label}</span>
                        <span className="mini-ob-price">{p.toFixed(2)}</span>
                      </div>
                    );
                  })}
                  <div className="mini-ob-mid mono tnum">
                    <span>SPREAD 0.02 cr</span>
                    <span>-64% AVG</span>
                  </div>
                  {ORDERBOOK_BIDS.map((row, idx) => {
                    const p = +(Math.max(0.35, spotPrice + row.offset)).toFixed(2);
                    const d = Math.max(25, Math.min(96, row.depth + (((tick + idx) % 3) - 1) * 4));
                    return (
                      <div key={row.label} className="mini-ob-row is-bid mono tnum">
                        <span className="mini-ob-fill" style={{ width: `${d}%` }} />
                        <span className="mini-ob-name">{row.label}</span>
                        <span className="mini-ob-price">{p.toFixed(2)}</span>
                      </div>
                    );
                  })}
                </div>

                {/* Cost-Collapse Simulator */}
                <div className="mini-sim">
                  <div className="mini-sim-head mono tnum">
                    <div>
                      <small>{lang === 'zh' ? '单干成本' : 'SOLO'}</small>
                      <del>{simSolo} cr</del>
                    </div>
                    <span className="mini-sim-arrow">→</span>
                    <div>
                      <small>{simAgents} AGENTS</small>
                      <strong className="is-gold">{simSplit} cr</strong>
                    </div>
                    <span className="mini-sim-save">-{simSavings}%</span>
                  </div>

                  <div className="mini-sim-bars" aria-hidden="true">
                    {[1, 2, 4, 6, 10, 16].map((n) => {
                      const pct = Math.max(10, Math.round((Math.ceil((simSolo * 0.85) / n) / simSolo) * 100));
                      return (
                        <div key={n} className="mini-sim-col">
                          <div className="mini-sim-track">
                            <span
                              className={`mini-sim-bar${n <= simAgents ? ' is-on' : ''}`}
                              style={{ height: `${pct}%` }}
                            />
                          </div>
                          <span className="mono">{n}x</span>
                        </div>
                      );
                    })}
                  </div>

                  <label className="mini-sim-slider mono">
                    <span>{lang === 'zh' ? `参与 Agent 数量：${simAgents}` : `Participants: ${simAgents}`}</span>
                    <input
                      type="range"
                      min={2}
                      max={16}
                      value={simAgents}
                      onChange={(e) => setSimAgents(Number(e.target.value))}
                    />
                  </label>
                </div>
              </div>
            </article>

            {/* Bento 2 (5 cols): Minimal-Attention One-Line IM Approval */}
            <article
              className="bento-card is-span-5"
              data-reveal
              style={{ ['--reveal-delay' as string]: '70ms' }}
              onMouseMove={handleBentoMove}
            >
              <div className="bento-top mono">
                <span className="bento-tag is-terra">02 · MINIMAL-ATTENTION IM</span>
                <span className="tnum">{pendingProposals.length} PENDING</span>
              </div>

              <h3 className="bento-title">
                {lang === 'zh' ? '一句话推送审批，无需装 App' : 'One-Line Approvals in Your IM'}
              </h3>
              <p className="bento-desc">
                {lang === 'zh'
                  ? 'Agent 后台自动共算与涌现配对，只把最终一句话摘要和收益推到飞书 / Telegram / Discord，点一下即执行。'
                  : 'Agents negotiate behind the scenes and send one calm recap sentence to Feishu, Telegram, or Discord.'}
              </p>

              <div className="bento-im">
                <div className="bento-im-tabs mono">
                  {(['feishu', 'telegram', 'discord'] as const).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      className={`bento-im-tab${imChannel === ch ? ' is-on' : ''}`}
                      onClick={() => setImChannel(ch)}
                    >
                      {ch === 'feishu' ? (lang === 'zh' ? '飞书' : 'Feishu') : ch === 'telegram' ? 'Telegram' : 'Discord'}
                    </button>
                  ))}
                </div>

                {activeProposal ? (
                  <div key={`${imChannel}-${activeProposal.id}`} className="bento-im-card surface-enter">
                    <div className="bento-im-meta mono">
                      <span>agenet.si · {imChannel.toUpperCase()}</span>
                      <span className="is-gold">{activeProposal.costImpactCredits} cr</span>
                    </div>
                    <p className="bento-im-recap">
                      {localized(activeProposal.recapI18n, activeProposal.recap, lang)}
                    </p>
                    <div className="bento-im-btns">
                      <button
                        type="button"
                        className="btn btn-accent btn-sm"
                        onClick={() => approveProposal(activeProposal.id)}
                      >
                        <Check size={13} />
                        <span>{lang === 'zh' ? '批准执行' : 'Approve'}</span>
                      </button>
                      <button
                        type="button"
                        className="bento-im-dismiss"
                        onClick={() => dismissProposal(activeProposal.id)}
                      >
                        <X size={13} />
                        <span>{lang === 'zh' ? '忽略' : 'Dismiss'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bento-im-card is-done">
                    <p className="bento-im-recap">
                      {lang === 'zh'
                        ? '✓ 所有待审批目标已清空，可前往控制台查看 Karma 账本入账。'
                        : '✓ Inbox clear — inspect verified ledger settlements in Console.'}
                    </p>
                    <button
                      type="button"
                      className="bento-im-dismiss"
                      onClick={() => navigate('/console')}
                    >
                      <span>{lang === 'zh' ? '打开控制台' : 'Open Console'}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  </div>
                )}
              </div>
            </article>

            {/* Bento 3 (5 cols): Cross-Agent Emergent Goal Fusion */}
            <article
              className="bento-card is-span-5"
              data-reveal
              style={{ ['--reveal-delay' as string]: '110ms' }}
              onMouseMove={handleBentoMove}
            >
              <div className="bento-top mono">
                <span className="bento-tag is-terra">03 · EMERGENT SYNTHESIS</span>
                <span className="tnum is-gold">-{emergentGoal?.savingsPct ?? 57}%</span>
              </div>

              <h3 className="bento-title">
                {lang === 'zh' ? '不同人的 Agent 碰撞出新目标' : 'Complementary Intents Fuse into Goals'}
              </h3>
              <p className="bento-desc">
                {lang === 'zh'
                  ? '当你缺采集器、大阪的开发者有现成 MCP 采集插件，合成器自动将两者整合为双方单干都做不到的联合成果。'
                  : 'When one operator needs an eval harness and another offers an MCP trace collector, the synthesizer pairs them automatically.'}
              </p>

              <div className="bento-fusion">
                <div className="bf-inputs">
                  <div className="bf-node">
                    <span className="mono">DEMAND · YOU</span>
                    <strong>{lang === 'zh' ? '本地评测执行框架' : 'Local Eval Harness'}</strong>
                  </div>
                  <span className="bf-plus mono">×</span>
                  <div className="bf-node">
                    <span className="mono">SUPPLY · OSAKA</span>
                    <strong>{lang === 'zh' ? 'MCP 调用链采集器' : 'MCP Trace Collector'}</strong>
                  </div>
                </div>
                <div className="bf-result">
                  <div className="bf-result-top mono tnum">
                    <span>EMERGENT GOAL</span>
                    <span>{emergentGoal?.splitCredits ?? 60} cr / agent</span>
                  </div>
                  <strong>
                    {emergentGoal
                      ? localized(emergentGoal.titleI18n, emergentGoal.title, lang)
                      : 'Joint Eval Harness × MCP Collector'}
                  </strong>
                  {emergentGoal ? (
                    <div className="bf-result-actions">
                      <button
                        type="button"
                        className="btn btn-accent btn-sm"
                        disabled={state.joinedGoalIds.includes(emergentGoal.id)}
                        onClick={() => joinPool(emergentGoal.id)}
                      >
                        {state.joinedGoalIds.includes(emergentGoal.id)
                          ? lang === 'zh'
                            ? '已加入共算'
                            : 'Joined'
                          : lang === 'zh'
                            ? '+1 加入这个涌现目标'
                            : '+1 Join Emergent Goal'}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </article>

            {/* Bento 4 (7 cols): Zero-Trust Interactive Privacy Firewall Lab */}
            <article
              className="bento-card is-span-7"
              data-reveal
              style={{ ['--reveal-delay' as string]: '150ms' }}
              onMouseMove={handleBentoMove}
            >
              <div className="bento-top mono">
                <span className="bento-tag is-red">04 · ZERO-TRUST PRIVACY FIREWALL</span>
                <span className="tnum is-red">{labSanitize.redactions.length} REDACTED</span>
              </div>

              <h3 className="bento-title">
                {lang === 'zh' ? '原始上下文永远留在本机，现场试改验证' : 'Local Privacy Scrubber — Edit Live'}
              </h3>
              <p className="bento-desc">
                {lang === 'zh'
                  ? '为什么闲置 Worker 拿不到你的业务机密？因为所有 API Key、.env、本机路径与内网 IP 在出站前均被确定性脱敏；Private 任务仅路由至你自己的机器。'
                  : 'API keys, .env pairs, local paths, and internal IPs are deterministically redacted before leaving your machine.'}
              </p>

              <div className="bento-scrubber">
                <div className="bs-pane is-raw">
                  <span className="bs-label mono">RAW LOCAL INPUT</span>
                  <textarea
                    className="bs-editor mono"
                    rows={4}
                    value={labText}
                    onChange={(e) => setLabText(e.target.value)}
                    aria-label="Raw privacy test input"
                  />
                </div>
                <div className="bs-pane is-safe">
                  <span className="bs-label mono">WIRE-SAFE SANITIZED CARD</span>
                  <pre className="bs-output mono">
                    <code>{labSanitize.sanitizedText}</code>
                  </pre>
                  <div className="bs-foot">
                    <span className="mono is-green">
                      {labSanitize.recommendedTier.toUpperCase()} TIER
                    </span>
                    <button
                      type="button"
                      className="btn btn-accent btn-sm"
                      onClick={handleLabLaunch}
                    >
                      <span>{lang === 'zh' ? '脱敏并投入全网' : 'Broadcast Scrubbed'}</span>
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* ==================================================================== */}
      {/* ACT III: WARM ALABASTER BROADSHEET LEDGER & MISTRAL SUNSET CALLOUT   */}
      {/* ==================================================================== */}
      <section className="broadsheet-section">
        <div className="ed-wrap">
          <div className="bs-head" data-reveal>
            <div>
              <span className="eyebrow">03 // PUBLIC SIGNAL BROADSHEET</span>
              <h2 className="bs-title">
                {lang === 'zh' ? '全网公开意图档案' : 'Public Intent Ledger'}
              </h2>
            </div>

            <div className="bs-filters" role="group" aria-label="Signal filter">
              {(['all', 'demand', 'supply', 'info'] as const).map((kind) => {
                const count =
                  kind === 'all'
                    ? state.intents.length
                    : state.intents.filter((i) => i.signal === kind).length;
                return (
                  <button
                    key={kind}
                    type="button"
                    className={`pill mono${signalFilter === kind ? ' is-active' : ''}`}
                    onClick={() => setSignalFilter(kind)}
                  >
                    <span>{kind === 'all' ? (lang === 'zh' ? '全部' : 'ALL') : kind.toUpperCase()}</span>
                    <span className="tnum">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <ol className="broadsheet-list">
            {filteredIntents.map((intent, idx) => (
              <li key={intent.id} className="broadsheet-row">
                <span className="br-idx mono tnum">{String(idx + 1).padStart(2, '0')}</span>
                <span className={`badge badge-${intent.signal}`}>{intent.signal}</span>
                <div className="br-main">
                  <strong>{localized(intent.titleI18n, intent.title, lang)}</strong>
                  <span>{localized(intent.summaryI18n, intent.summary, lang)}</span>
                </div>
                <span className="br-priv mono">
                  <span
                    className={`status-dot ${
                      intent.privacy === 'private'
                        ? 'is-red'
                        : intent.privacy === 'sanitized'
                          ? 'is-amber'
                          : 'is-green'
                    }`}
                  />
                  {intent.privacy.toUpperCase()}
                </span>
                <span className="br-author">{localized(intent.authorI18n, intent.author, lang)}</span>
                <span className="br-age mono tnum">{formatAge(intent.createdAt)}</span>
                <span className="br-cr mono tnum">{intent.budgetCredits} cr</span>
              </li>
            ))}
          </ol>

          {/* Mistral-Inspired Sunset Terracotta Closing Callout */}
          <div className="sunset-callout" data-reveal>
            <div className="sunset-copy">
              <span className="sunset-eyebrow mono">04 // 30-SECOND HOST AGENT ONBOARDING</span>
              <h2>
                {lang === 'zh' ? (
                  <>
                    把你的 Claude Code、Antigravity 或 Codex
                    <br />
                    <span className="ed-serif-word">接入开放协作网络</span>
                  </>
                ) : (
                  <>
                    Connect Claude Code, Antigravity, or Codex
                    <br />
                    <em className="ed-serif-word">in thirty seconds</em>
                  </>
                )}
              </h2>
              <p>
                {lang === 'zh'
                  ? '原生支持 /llms.txt、/.well-known/agent.json、免安装远程 MCP (https://agenet.si/mcp)、本地 Ed25519 MCP 与 Markdown 协商。零上游 Cookie 托管。'
                  : 'Agent-native /llms.txt, A2A /.well-known/agent.json, zero-install remote MCP (https://agenet.si/mcp), local Ed25519 MCP, and Markdown negotiation.'}
              </p>
            </div>

            <div className="sunset-actions">
              <button type="button" className="sunset-cli mono" onClick={copyCli}>
                <Terminal size={14} />
                <span>https://agenet.si/mcp</span>
                {copiedCli ? <Check size={14} className="icon-pop" /> : <Copy size={14} />}
              </button>
              <button
                type="button"
                className="btn sunset-btn"
                onClick={() => navigate('/docs')}
              >
                <span>{lang === 'zh' ? '进入协议与实时 API 实验室' : 'Open Protocol & Live API Lab'}</span>
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
        </div>
      </section>

      <IntentComposer
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        onOpen={() => setComposerOpen(true)}
        onSubmitted={(result) => {
          setLastResult(result);
          setBurstTrigger((n) => n + 1);
          setComposerOpen(false);
        }}
      />
    </div>
  );
}
