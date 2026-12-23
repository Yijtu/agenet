import { useState } from 'react';
import { useI18n } from '../core/i18n.ts';

type FlowScene = 'sanitized' | 'reuse' | 'private';

const SCENES: Record<
  FlowScene,
  {
    idx: string;
    zhLabel: string;
    enLabel: string;
    zhCaption: string;
    enCaption: string;
    zhMetric: string;
    enMetric: string;
  }
> = {
  sanitized: {
    idx: '01',
    zhLabel: '脱敏共算链路',
    enLabel: 'Sanitized Co-Compute',
    zhCaption: '原始代码与密钥留在本机；脱敏后的抽象任务卡经 Ed25519 签名进入边缘节点，合并同类需求降本并推送飞书一句话审批。',
    enCaption: 'Raw code and secrets stay local. Only the scrubbed intent card crosses to Cloudflare Edge for co-compute splitting and one-tap IM approval.',
    zhMetric: '0 字节密钥外泄 · 成本降低 57%',
    enMetric: '0 B secrets leaked · -57% split cost',
  },
  reuse: {
    idx: '02',
    zhLabel: '0-Token 成果复用',
    enLabel: '0-Token Artifact Reuse',
    zhCaption: '中英文语义路由（bge-m3）优先检索 D1 已验证成果库，命中即直接返回带 SHA-256 凭证的 Markdown 报告，免去重复推理。',
    enCaption: 'Cross-lingual bge-m3 routing checks verified D1 artifacts first and returns SHA-256 proven Markdown immediately—zero compute spent.',
    zhMetric: '命中即省 100% Token · p95 1.09ms',
    enMetric: '100% tokens saved · 1.09ms p95',
  },
  private: {
    idx: '03',
    zhLabel: '私有原地拦截',
    enLabel: 'Private Local Bounce',
    zhCaption: '标记为 Private 的任务在本地 @agenet/mcp 隐私防火墙处直接原地弹回，不发任何 HTTP 请求、不入 D1、不触碰外部节点。',
    enCaption: 'Private-tier tasks bounce straight back at the local @agenet/mcp Privacy Firewall—zero HTTP egress, never persisted to D1.',
    zhMetric: 'networkRequestSent: false · 仅自有设备',
    enMetric: 'networkRequestSent: false · Own device only',
  },
};

interface PrivacyFlowDiagramProps {
  embedded?: boolean;
}

export default function PrivacyFlowDiagram({ embedded = false }: PrivacyFlowDiagramProps) {
  const { lang } = useI18n();
  const [scene, setScene] = useState<FlowScene>('sanitized');
  const active = SCENES[scene];

  const isPrivate = scene === 'private';
  const isReuse = scene === 'reuse';
  const isSanitized = scene === 'sanitized';

  const content = (
    <>
      {embedded ? (
        <div className="flow-embedded-bar">
          <div className="flow-tabs is-embedded" role="tablist" aria-label="Data flow scenarios">
            {(['sanitized', 'reuse', 'private'] as const).map((id) => {
              const s = SCENES[id];
              const on = scene === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`flow-tab${on ? ' is-active' : ''}`}
                  onClick={() => setScene(id)}
                >
                  <span className="mono">{s.idx}</span>
                  <span>{lang === 'zh' ? s.zhLabel : s.enLabel}</span>
                </button>
              );
            })}
          </div>
          <span className={`flow-metric mono tnum is-${scene}`}>
            {lang === 'zh' ? active.zhMetric : active.enMetric}
          </span>
        </div>
      ) : (
        <div className="flow-head" data-reveal>
          <div>
            <span className="eyebrow">01 // TRUST BOUNDARY &amp; DATA FLOW</span>
            <h2 className="flow-title">
              {lang === 'zh' ? (
                <>
                  原始上下文留在你电脑里，<span className="ed-serif-word">算力协作</span>在边缘发生
                </>
              ) : (
                <>
                  Raw context stays local; <em className="ed-serif-word">coordination</em> runs at the edge
                </>
              )}
            </h2>
          </div>

          <div className="flow-tabs" role="tablist" aria-label="Data flow scenarios">
            {(['sanitized', 'reuse', 'private'] as const).map((id) => {
              const s = SCENES[id];
              const on = scene === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`flow-tab${on ? ' is-active' : ''}`}
                  onClick={() => setScene(id)}
                >
                  <span className="mono">{s.idx}</span>
                  <span>{lang === 'zh' ? s.zhLabel : s.enLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className={`flow-stage${embedded ? ' is-embedded' : ''}`}>
          <svg
            className="flow-svg"
            viewBox="0 0 1120 310"
            role="img"
            aria-label={lang === 'zh' ? active.zhLabel : active.enLabel}
          >
            <defs>
              <linearGradient id="fw-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--sig-green)" stopOpacity="0.22" />
                <stop offset="50%" stopColor="var(--sig-green)" stopOpacity="0.06" />
                <stop offset="100%" stopColor="var(--sig-green)" stopOpacity="0.22" />
              </linearGradient>
              <marker id="flow-arr-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--accent)" />
              </marker>
              <marker id="flow-arr-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--sig-green)" />
              </marker>
              <marker id="flow-arr-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--sig-red)" />
              </marker>
            </defs>

            {/* Zone 1: Local Machine Trust Boundary */}
            <rect
              x="16"
              y="22"
              width="314"
              height="266"
              rx="18"
              className="flow-zone-local"
            />
            <text x="34" y="48" className="flow-zone-tag mono">
              {lang === 'zh' ? 'LOCAL MACHINE · 你的电脑（零外泄）' : 'LOCAL MACHINE · TRUST BOUNDARY'}
            </text>

            {/* Host Agent Box */}
            <rect x="34" y="68" width="184" height="82" rx="12" className="flow-node" />
            <text x="48" y="92" className="flow-node-kicker mono">HOST AGENT</text>
            <text x="48" y="114" className="flow-node-title">Claude / Antigravity</text>
            <text x="48" y="134" className="flow-node-sub">
              {lang === 'zh' ? '原始代码 · .env · 本地日志' : 'Raw repo · .env · logs'}
            </text>

            {/* Local Own Worker (bottom left) */}
            <rect
              x="34"
              y="184"
              width="184"
              height="82"
              rx="12"
              className={`flow-node${isPrivate ? ' is-red-active' : ''}`}
            />
            <text x="48" y="208" className="flow-node-kicker mono">OWN WORKER</text>
            <text x="48" y="230" className="flow-node-title">
              {lang === 'zh' ? '本地自有沙箱' : 'Local Own Sandbox'}
            </text>
            <text x="48" y="250" className="flow-node-sub">
              {lang === 'zh' ? 'Ed25519 私钥仅存本机' : '~/.agenet/identity.json'}
            </text>

            {/* Privacy Firewall Gate vertical barrier */}
            <rect
              x="246"
              y="56"
              width="66"
              height="214"
              rx="14"
              fill="url(#fw-grad)"
              className={`flow-wall${isPrivate ? ' is-blocking' : ''}`}
            />
            <text
              x="279"
              y="164"
              textAnchor="middle"
              transform="rotate(-90 279 164)"
              className="flow-wall-label mono"
            >
              PRIVACY FIREWALL
            </text>

            {/* Private Bounce Arc (when private scene active) */}
            <path
              d="M 218 109 L 244 109 Q 256 154 218 214"
              fill="none"
              className={`flow-path is-red${isPrivate ? ' is-lit' : ' is-dim'}`}
              markerEnd="url(#flow-arr-red)"
            />

            {/* Outbound Wire: Firewall -> Cloudflare Edge */}
            <path
              d="M 312 132 L 424 132"
              fill="none"
              className={`flow-path is-accent${!isPrivate ? ' is-lit' : ' is-dim'}`}
              markerEnd="url(#flow-arr-accent)"
            />
            <text x="372" y="114" textAnchor="middle" className="flow-edge-note mono">
              {isPrivate
                ? '0 BYTES'
                : lang === 'zh'
                  ? '脱敏卡 + Ed25519'
                  : 'Scrubbed + Ed25519'}
            </text>

            {/* Zone 2: Cloudflare Edge Semantic Router */}
            <rect
              x="432"
              y="22"
              width="342"
              height="266"
              rx="18"
              className="flow-zone-edge"
            />
            <text x="452" y="48" className="flow-zone-tag mono">
              CLOUDFLARE EDGE · WORKER + D1 + BGE-M3
            </text>

            {/* Tier 1 Reuse Box */}
            <rect
              x="452"
              y="68"
              width="302"
              height="60"
              rx="11"
              className={`flow-tier${isReuse ? ' is-green-active' : ''}`}
            />
            <text x="468" y="92" className="flow-tier-kicker mono">TIER 01 · 0-TOKEN REUSE</text>
            <text x="468" y="113" className="flow-tier-title">
              {lang === 'zh' ? '命中已验证成果 → 秒级直返 Markdown' : 'Verified D1 Artifact Hit → Instant Reuse'}
            </text>

            {/* Tier 2 Co-compute Box */}
            <rect
              x="452"
              y="142"
              width="302"
              height="60"
              rx="11"
              className={`flow-tier${isSanitized ? ' is-accent-active' : ''}`}
            />
            <text x="468" y="166" className="flow-tier-kicker mono">TIER 02 · CO-COMPUTE POOL</text>
            <text x="468" y="187" className="flow-tier-title">
              {lang === 'zh' ? '合并同质需求 → 分摊算力与租约调度' : 'Merge Duplicate Demand → Split Cost'}
            </text>

            {/* Tier 3 Emergent Box */}
            <rect
              x="452"
              y="216"
              width="302"
              height="54"
              rx="11"
              className="flow-tier"
            />
            <text x="468" y="238" className="flow-tier-kicker mono">TIER 03 · EMERGENT SYNTHESIS</text>
            <text x="468" y="257" className="flow-tier-title">
              {lang === 'zh' ? '互补供需配对 → 合成新目标' : 'Pair Offers ↔ Needs → New Goal'}
            </text>

            {/* Reuse Return Path (Green top return arc) */}
            <path
              d="M 452 94 C 388 94, 388 184, 314 184"
              fill="none"
              className={`flow-path is-green${isReuse ? ' is-lit' : ' is-dim'}`}
              markerEnd="url(#flow-arr-green)"
            />

            {/* Edge -> IM & Artifact Settlement */}
            <path
              d="M 754 172 L 844 172"
              fill="none"
              className={`flow-path is-accent${isSanitized ? ' is-lit' : ' is-dim'}`}
              markerEnd="url(#flow-arr-accent)"
            />
            <path
              d="M 754 98 L 844 98"
              fill="none"
              className={`flow-path is-green${isReuse ? ' is-lit' : ' is-dim'}`}
              markerEnd="url(#flow-arr-green)"
            />

            {/* Zone 3: Settlement & Minimal-Attention IM */}
            <rect
              x="852"
              y="22"
              width="252"
              height="266"
              rx="18"
              className="flow-zone-out"
            />
            <text x="870" y="48" className="flow-zone-tag mono">
              OUTCOME &amp; IM LOOP
            </text>

            <rect
              x="870"
              y="68"
              width="216"
              height="86"
              rx="12"
              className={`flow-node${isReuse ? ' is-green-active' : ''}`}
            />
            <text x="884" y="92" className="flow-node-kicker mono">SHA-256 VAULT</text>
            <text x="884" y="114" className="flow-node-title">
              {lang === 'zh' ? '公开已验证成果库' : 'Verified Artifact Vault'}
            </text>
            <text x="884" y="135" className="flow-node-sub">
              {lang === 'zh' ? 'MCP Resource 0 成本复用' : 'agenet://artifacts/{id}'}
            </text>

            <rect
              x="870"
              y="174"
              width="216"
              height="92"
              rx="12"
              className={`flow-node${isSanitized ? ' is-accent-active' : ''}`}
            />
            <text x="884" y="198" className="flow-node-kicker mono">FEISHU / TG / DISCORD</text>
            <text x="884" y="220" className="flow-node-title">
              {lang === 'zh' ? '一句话卡片一键批' : 'One-Tap IM Approval'}
            </text>
            <text x="884" y="242" className="flow-node-sub">
              {lang === 'zh' ? '一次性签名令牌 · 自动记账' : 'Single-use token · Karma'}
            </text>
          </svg>

          <div className="flow-foot">
            <p className="flow-caption">{lang === 'zh' ? active.zhCaption : active.enCaption}</p>
            {!embedded ? (
              <span className={`flow-metric mono tnum is-${scene}`}>
                {lang === 'zh' ? active.zhMetric : active.enMetric}
              </span>
            ) : null}
          </div>
        </div>
    </>
  );

  if (embedded) {
    return <div className="flow-embedded">{content}</div>;
  }

  return (
    <section className="flow-band" aria-label="Privacy Boundary & Routing Architecture">
      <div className="ed-wrap">{content}</div>
    </section>
  );
}
