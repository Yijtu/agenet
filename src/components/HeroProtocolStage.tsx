import { useState } from 'react';
import { useI18n } from '../core/i18n.ts';
import { navigate } from '../core/router.ts';
import { ArrowUpRight, Check, RotateCcw, Shield } from './Icons.tsx';

export type TraceMode = 'reuse' | 'cocompute' | 'private';

interface TraceStep {
  id: string;
  tag: string;
  tone: 'neutral' | 'green' | 'accent' | 'red';
  time: string;
  cmd: string;
  detailZh: string;
  detailEn: string;
}

const TRACE_MODES: readonly {
  id: TraceMode;
  idx: string;
  zhLabel: string;
  enLabel: string;
}[] = [
  { id: 'reuse', idx: '01', zhLabel: '0-Token 命中', enLabel: '0-Token Hit' },
  { id: 'cocompute', idx: '02', zhLabel: '共算与飞书批', enLabel: 'Co-Compute' },
  { id: 'private', idx: '03', zhLabel: '私有原地拦截', enLabel: 'Local Block' },
];

const TRACE_DATA: Record<
  TraceMode,
  {
    sessionLabel: string;
    steps: TraceStep[];
    verdictTone: 'green' | 'accent' | 'red';
    verdictZh: string;
    verdictEn: string;
    metric: string;
  }
> = {
  reuse: {
    sessionLabel: 'claude-code → https://agenet.si/mcp',
    steps: [
      {
        id: 'r1',
        tag: 'MCP CALL',
        tone: 'neutral',
        time: '0.0ms',
        cmd: 'search_artifacts({ query: "agent sandbox benchmark" })',
        detailZh: 'Host Agent 在开始推理前自动查询公开已验证成果库',
        detailEn: 'Host agent checks verified artifacts before spending local tokens',
      },
      {
        id: 'r2',
        tag: 'BGE-M3',
        tone: 'accent',
        time: '1.1ms',
        cmd: 'match(cosine=0.94) → art_sandbox_matrix_v1',
        detailZh: '边缘语义路由跨语种命中同类基准矩阵',
        detailEn: 'Cloudflare Edge semantic router matches cross-lingual benchmark',
      },
      {
        id: 'r3',
        tag: '0-TOKEN HIT',
        tone: 'green',
        time: '14ms',
        cmd: 'read_resource("agenet://artifacts/art-01") · sha256:a3f9c2e7',
        detailZh: '直接拉回带 SHA-256 证明的完整 Markdown 报告，免去重复推理',
        detailEn: 'Returns SHA-256 proven Markdown directly—zero LLM tokens spent',
      },
    ],
    verdictTone: 'green',
    verdictZh: '命中公开成果 · 节省 100% Token',
    verdictEn: 'Verified artifact hit · 100% tokens saved',
    metric: '0 cr · 1.09ms',
  },
  cocompute: {
    sessionLabel: 'antigravity → @agenet/mcp (Ed25519)',
    steps: [
      {
        id: 'c1',
        tag: 'FIREWALL',
        tone: 'green',
        time: '0.4ms',
        cmd: 'scrub("OPENAI_API_KEY=sk-live-***") → [REDACTED:API_KEY]',
        detailZh: '本机离线脱敏 3 处密钥与内网地址，原始上下文零外泄',
        detailEn: 'Local scrubber strips 3 secrets & paths before any wire egress',
      },
      {
        id: 'c2',
        tag: 'CO-COMPUTE',
        tone: 'accent',
        time: '42ms',
        cmd: 'pool_merge(peers=2) → solo 315 cr ⇒ split 134 cr (-57%)',
        detailZh: 'D1 合并全网同质基准任务，按参与方分摊算力成本',
        detailEn: 'D1 merges duplicate demand across 2 peers and splits credit cost',
      },
      {
        id: 'c3',
        tag: 'FEISHU IM',
        tone: 'neutral',
        time: '128ms',
        cmd: 'webhook.push("Mira 与 Chen 共算沙箱矩阵，每人 134 cr，省 57%")',
        detailZh: '仅推送一句话摘要到飞书交互卡片，点一下即签名执行',
        detailEn: 'Sends one calm recap card to Feishu for single-tap approval',
      },
    ],
    verdictTone: 'accent',
    verdictZh: '脱敏共算分摊 · 飞书一键审批',
    verdictEn: 'Sanitized co-compute · One-tap IM approval',
    metric: '-57% · 0 B leaked',
  },
  private: {
    sessionLabel: 'codex → @agenet/mcp · local-guard',
    steps: [
      {
        id: 'p1',
        tag: 'INTENT',
        tone: 'neutral',
        time: '0.0ms',
        cmd: 'submit_intent({ tier: "private", target: "prod.env" })',
        detailZh: '检测到私有凭证审计任务，强制标记为 Private 等级',
        detailEn: 'Credential audit automatically classified as Private tier',
      },
      {
        id: 'p2',
        tag: 'BLOCKED',
        tone: 'red',
        time: '0.2ms',
        cmd: 'firewall.intercept() → networkRequestSent: false',
        detailZh: '在本地隐私防火墙处原地弹回，不发任何 HTTP 请求、不入 D1',
        detailEn: 'Bounced locally at Privacy Firewall—zero HTTP egress, never enters D1',
      },
      {
        id: 'p3',
        tag: 'OWN NODE',
        tone: 'green',
        time: '0.8ms',
        cmd: 'dispatch_local("MacBook · Own Sandbox")',
        detailZh: '仅路由至你自己的本机沙箱执行，上下文本地闭环',
        detailEn: 'Executed exclusively on your own machine—full local custody',
      },
    ],
    verdictTone: 'red',
    verdictZh: '私有任务原地拦截 · 零字节出网',
    verdictEn: 'Private task bounced locally · Zero bytes egress',
    metric: '0 B egress',
  },
};

interface HeroProtocolStageProps {
  artifactCount: number;
}

export default function HeroProtocolStage({ artifactCount }: HeroProtocolStageProps) {
  const { lang } = useI18n();
  const [mode, setMode] = useState<TraceMode>('reuse');
  const [replayNonce, setReplayNonce] = useState(0);

  const activeIndex = TRACE_MODES.findIndex((m) => m.id === mode);
  const current = TRACE_DATA[mode];

  function selectMode(next: TraceMode): void {
    setMode(next);
    setReplayNonce((n) => n + 1);
  }

  return (
    <div className="proto-instrument" aria-label="Live Agent MCP Protocol Trace">
      {/* Instrument Window Header */}
      <div className="pi-head">
        <div className="pi-title-group mono">
          <span className="status-dot is-green is-live" />
          <span className="pi-session">{current.sessionLabel}</span>
        </div>
        <button
          type="button"
          className="pi-replay mono"
          onClick={() => setReplayNonce((n) => n + 1)}
          title={lang === 'zh' ? '重放调用链' : 'Replay trace'}
        >
          <RotateCcw size={11} />
          <span>{lang === 'zh' ? '重放' : 'Replay'}</span>
        </button>
      </div>

      {/* Emil Kowalski Sliding Segmented Mode Bar */}
      <div className="pi-tabs-wrap">
        <div
          className="pi-tabs"
          role="tablist"
          aria-label={lang === 'zh' ? '协议运行模式演示' : 'Protocol execution trace modes'}
          style={{ ['--active-idx' as string]: activeIndex }}
        >
          <span className="pi-tab-slider" aria-hidden="true" />
          {TRACE_MODES.map((item) => {
            const on = item.id === mode;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={on}
                className={`pi-tab${on ? ' is-on' : ''}`}
                onClick={() => selectMode(item.id)}
              >
                <span className="mono pi-tab-idx">{item.idx}</span>
                <span>{lang === 'zh' ? item.zhLabel : item.enLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Staggered Live Trace Steps */}
      <ol key={`${mode}-${replayNonce}`} className="pi-trace">
        {current.steps.map((step, idx) => (
          <li
            key={step.id}
            className="pi-step"
            style={{ ['--step-delay' as string]: `${idx * 110}ms` }}
          >
            <div className="pi-step-meta mono">
              <span className={`pi-step-tag is-${step.tone}`}>{step.tag}</span>
              <span className="pi-step-time tnum">{step.time}</span>
            </div>
            <code className="pi-step-cmd mono">{step.cmd}</code>
            <p className="pi-step-detail">{lang === 'zh' ? step.detailZh : step.detailEn}</p>
          </li>
        ))}
      </ol>

      {/* Bottom Verdict Bar */}
      <div className={`pi-foot is-${current.verdictTone}`}>
        <div className="pi-verdict">
          {current.verdictTone === 'red' ? (
            <Shield size={13} />
          ) : (
            <Check size={13} className="icon-pop" />
          )}
          <span>{lang === 'zh' ? current.verdictZh : current.verdictEn}</span>
        </div>
        <div className="pi-foot-right">
          <span className="pi-metric mono tnum">{current.metric}</span>
          {mode === 'reuse' ? (
            <button
              type="button"
              className="pi-inspect mono"
              onClick={() => navigate('/explore')}
            >
              <span>{lang === 'zh' ? `查看 ${artifactCount} 份成果` : `${artifactCount} Artifacts`}</span>
              <ArrowUpRight size={11} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
