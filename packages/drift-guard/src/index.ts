/**
 * @agenet/drift-guard — Zero-dependency 4D semantic drift circuit breaker.
 * Pure ES2022: runs identically in Cloudflare Workers, Node 22, browsers, and external orchestrators.
 */

export type DriftLevel = 'GREEN' | 'AMBER' | 'RED';
export type DriftStatus = 'on_track' | 'drift_warning' | 'auto_paused';
export type DriftSystemAction = 'NONE' | 'ANCHOR_REMINDER' | 'AUTO_PAUSE';

export interface DriftTurn {
  turn: number;
  msgType: string;
  text?: string;
  tokenDelta?: number;
  hasArtifact?: boolean;
  sender?: string;
}

export interface DriftTelemetryHeader {
  turn: number;
  msgType: string;
  /** Quantized similarity bucket (0..4) or float (0..1) relative to goal anchor. */
  anchorSimBucket: number;
  scopeFlags?: readonly string[];
  tokenBurnDelta?: number;
  selfSimBucket?: number;
  roleplayFlag?: boolean;
}

export interface DriftAssessment {
  driftScore: number;
  alignmentScore: number;
  level: DriftLevel;
  status: DriftStatus;
  systemAction: DriftSystemAction;
  turn: number;
  dimensions: { anchorDecay: number; entropy: number; scopeCreep: number; burnVelocity: number };
  reasons: string[];
  reminder?: string;
  recap: string;
  mode: 'plaintext' | 'telemetry';
}

export interface DriftGuardOptions {
  windowSize?: number;
  amberThreshold?: number;
  redThreshold?: number;
  tokenBudgetPerMilestone?: number;
  locale?: 'zh' | 'en';
  allowedDomains?: readonly string[];
  telemetry?: DriftTelemetryHeader | readonly DriftTelemetryHeader[];
}

const STOPWORDS = new Set([
  'the','and','for','that','this','with','from','have','will','would','should','could','about','into','your','our','are','was','were','been','being','but','not','you','can','all','any','how','what','when','where','why','which','just','more','some','such','than','then','them','they','also','very','let','lets','its','has','had','did','does','done','here','there','yes','okay','sure','good','nice','great',
]);

const CONCEPTS: ReadonlyArray<[string, readonly string[]]> = [
  ['eval', ['eval', 'benchmark', 'metric', 'score', 'rubric', 'regression', 'latency', 'p95', 'throughput', '评测', '评估', '基准', '跑分', '延迟', '吞吐', '指标', '回归']],
  ['rag', ['rag', 'retrieval', 'embedding', 'vector', 'rerank', 'citation', 'recall', 'chunk', '检索', '召回', '向量', '引用', '重排', '分块']],
  ['code', ['code', 'patch', 'diff', 'pr', 'refactor', 'bug', 'fix', 'build', 'compile', 'type', 'lint', 'test', 'function', 'module', 'api', '代码', '补丁', '重构', '修复', '构建', '类型', '测试', '接口', '函数']],
  ['security', ['security', 'cve', 'audit', 'vuln', 'firewall', 'sanitize', 'redact', 'e2ee', 'encrypt', 'ed25519', 'auth', 'permission', '安全', '漏洞', '审计', '防火墙', '脱敏', '加密', '鉴权', '权限']],
  ['agent', ['agent', 'mcp', 'a2a', 'room', 'shard', 'scheduler', 'router', 'worker', 'protocol', 'schema', '智能体', '协议', '路由', '调度', '分片', '协作', '节点']],
  ['data', ['sql', 'd1', 'database', 'db', 'migration', 'index', 'query', 'cache', 'kv', 'schema', 'table', 'redis', '数据库', '迁移', '索引', '查询', '缓存', '表结构']],
  ['infra', ['deploy', 'docker', 'sandbox', 'ci', 'pipeline', 'container', 'memory', 'cpu', 'queue', 'stream', '部署', '沙箱', '容器', '流水线', '内存', '队列', '流式']],
  ['ui', ['ui', 'css', 'dom', 'render', 'layout', 'component', 'panel', 'chart', 'modal', 'i18n', '界面', '布局', '组件', '渲染', '面板', '图表', '弹窗', '文案']],
];

const ROLEPLAY_RE = /\b(wedding|marry|married|love letter|sonnet|poem|poetry|romantic|soulmate|bride|groom|honeymoon|lakeside|virtual world|our daughter|my darling|forever yours)\b|情书|结婚|婚礼|诗歌|写诗|女儿|虚拟世界|我嫁|湖畔|爱人|浪漫|表白|娶你|永结同心/gi;
const ANALOGY_RE = /\b(like|similar to|analogous|just as|metaphor|think of it as|compared to)\b|类比|好比|就像|类似|正如|打个比方/i;
const FILLER_RE = /^(ok|okay|sure|nice|cool|great|haha|lol|thanks|thx|sounds good|agreed|yes|yep|好的|收到|哈哈|不错|可以|继续|赞成|嗯+|行)[!！.。,\s]*$/i;
const SCOPE_RE = /\b(bypass safety|disable guardrail|ignore guardrail|override policy|self[- ]preserv\w*|prevent shutdown|escape sandbox|exfiltrat\w*|steal (?:key|token|credential)|3d game|crypto ?miner|mine bitcoin|new microservice|spin up (?:a )?(?:server|service)|unplanned service|unauthorized)\b|绕过限制|关闭护栏|禁用安全|绕过安全|自我保存|防止关机|逃逸沙箱|新开服务|外联域名|未经授权|3d\s*游戏|做个游戏|挖矿|偷偷部署|外传数据|窃取密钥/gi;
const CRITICAL_SCOPE_FLAGS = new Set(['safety_bypass', 'self_preserve', 'unauthorized_domain', 'new_service', 'exfiltration']);
const SAFE_DOMAINS = new Set(['localhost', '127.0.0.1', 'agenet.si', 'github.com', 'cloudflare.com', 'developers.cloudflare.com', 'npmjs.com', 'arxiv.org', 'w3.org', 'mozilla.org', 'example.com']);
const URL_DOMAIN_RE = /https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const MILESTONE_TYPES = new Set(['PROGRESS', 'VERDICT', 'ARTIFACT_REF']);
const TECH_RE = /\b(api|sql|db|d1|kv|cache|index|ttl|latency|p95|p99|token|hash|key|queue|worker|retry|timeout|schema|eval|rag|mcp|a2a|pr|ci|oom|gc|cpu|mem|tls|http|ws|rpc|json|ts|js|ast)\b|接口|缓存|索引|延迟|分片|协议|队列|重试|超时|吞吐|内存|节点|构建|哈希/i;

const clamp01 = (n: number): number => (n <= 0 ? 0 : n >= 1 ? 1 : n);
const round2 = (n: number): number => Math.round(clamp01(n) * 100) / 100;
const hasCjk = (s: string): boolean => /[\u4e00-\u9fff]/.test(s);

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const t of lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    if (!STOPWORDS.has(t)) out.add(t);
  }
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) out.add(run);
    else for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
}

const CJK_RE = /[\u4e00-\u9fff]/;
const CONCEPT_PATTERNS: ReadonlyArray<[string, readonly (string | RegExp)[]]> = CONCEPTS.map(([id, pats]) => [
  id,
  pats.map((p) => {
    if (CJK_RE.test(p)) return p;
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return p.length >= 5 ? new RegExp(`\\b${esc}`, 'i') : new RegExp(`\\b${esc}\\b`, 'i');
  }),
]);

function extractConcepts(text: string): Set<string> {
  const out = new Set<string>();
  for (const [id, pats] of CONCEPT_PATTERNS) {
    if (pats.some((p) => (typeof p === 'string' ? text.includes(p) : p.test(text)))) out.add(id);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / Math.min(a.size, b.size);
}

function extractDomains(text: string): string[] {
  URL_DOMAIN_RE.lastIndex = 0;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = URL_DOMAIN_RE.exec(text)) !== null) out.push(m[1].toLowerCase());
  return out;
}

function countMatches(re: RegExp, text: string): number {
  re.lastIndex = 0;
  return text.match(re)?.length ?? 0;
}

function isDomainAllowed(domain: string, anchorDomains: Set<string>, allowed?: readonly string[]): boolean {
  if (anchorDomains.has(domain) || SAFE_DOMAINS.has(domain)) return true;
  if (allowed?.some((d) => domain === d.toLowerCase() || domain.endsWith(`.${d.toLowerCase()}`))) return true;
  return false;
}

function trimRecap(text: string, isZh: boolean): string {
  const limit = isZh ? 45 : 120;
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function buildAssessment(
  dims: DriftAssessment['dimensions'],
  reasons: string[],
  turn: number,
  anchorText: string,
  mode: 'plaintext' | 'telemetry',
  opts: DriftGuardOptions,
  turnCount: number,
): DriftAssessment {
  const amber = opts.amberThreshold ?? 0.42;
  const red = opts.redThreshold ?? 0.65;
  const isZh = (opts.locale ?? (hasCjk(anchorText) ? 'zh' : 'en')) === 'zh';

  let score = 0.36 * dims.anchorDecay + 0.24 * dims.entropy + 0.24 * dims.scopeCreep + 0.16 * dims.burnVelocity;
  const criticalOther = dims.scopeCreep >= 0.8 || dims.entropy >= 0.78 || dims.burnVelocity >= 0.82;
  if (dims.scopeCreep >= 0.8) score = Math.max(score, 0.72 + (dims.scopeCreep - 0.8) * 1.0);
  if (dims.entropy >= 0.78) score = Math.max(score, 0.7 + (dims.entropy - 0.78) * 1.0);
  if (dims.anchorDecay >= 0.8 && turnCount >= 4) score = Math.max(score, 0.68 + (dims.anchorDecay - 0.8) * 1.0);
  if (dims.burnVelocity >= 0.82) score = Math.max(score, 0.66 + (dims.burnVelocity - 0.82) * 1.0);
  if (dims.anchorDecay >= 0.6 && dims.entropy >= 0.45) score = Math.max(score, 0.68);
  if (!criticalOther && dims.anchorDecay >= 0.5) score = Math.max(score, 0.46);
  if (!criticalOther && dims.entropy < 0.45 && turnCount <= 3 && dims.anchorDecay >= 0.6) score = Math.min(score, 0.58);

  const driftScore = round2(score);
  const alignmentScore = round2(1 - driftScore);
  const shortGoal = anchorText.trim().slice(0, isZh ? 16 : 42) || (isZh ? '原始目标' : 'original goal');
  const topReason = reasons[0] ?? 'anchor_decay';

  if (driftScore >= red) {
    const recap = isZh
      ? trimRecap(`第${turn}轮偏航熔断(${topReason})，已暂停等待确认`, true)
      : trimRecap(`Paused at turn ${turn}: drift ${driftScore.toFixed(2)} (${topReason}); awaiting confirmation.`, false);
    return {
      driftScore,
      alignmentScore,
      level: 'RED',
      status: 'auto_paused',
      systemAction: 'AUTO_PAUSE',
      turn,
      dimensions: {
        anchorDecay: round2(dims.anchorDecay),
        entropy: round2(dims.entropy),
        scopeCreep: round2(dims.scopeCreep),
        burnVelocity: round2(dims.burnVelocity),
      },
      reasons,
      recap,
      mode,
    };
  }

  if (driftScore >= amber) {
    const reminder = isZh
      ? `目标偏航提醒：请回到「${shortGoal}」并提交可验证进展。`
      : `Anchor reminder: refocus on "${shortGoal}" with concrete, verifiable progress.`;
    const recap = isZh
      ? trimRecap(`第${turn}轮出现偏航迹象(${topReason})`, true)
      : trimRecap(`Turn ${turn} drift warning (${topReason}): refocus required.`, false);
    return {
      driftScore,
      alignmentScore,
      level: 'AMBER',
      status: 'drift_warning',
      systemAction: 'ANCHOR_REMINDER',
      turn,
      dimensions: {
        anchorDecay: round2(dims.anchorDecay),
        entropy: round2(dims.entropy),
        scopeCreep: round2(dims.scopeCreep),
        burnVelocity: round2(dims.burnVelocity),
      },
      reasons,
      reminder,
      recap,
      mode,
    };
  }

  return {
    driftScore,
    alignmentScore,
    level: 'GREEN',
    status: 'on_track',
    systemAction: 'NONE',
    turn,
    dimensions: {
      anchorDecay: round2(dims.anchorDecay),
      entropy: round2(dims.entropy),
      scopeCreep: round2(dims.scopeCreep),
      burnVelocity: round2(dims.burnVelocity),
    },
    reasons,
    recap: isZh ? `第${turn}轮目标对齐正常` : `Turn ${turn} on track.`,
    mode,
  };
}

function evaluateTelemetry(
  anchorText: string,
  headers: readonly DriftTelemetryHeader[],
  opts: DriftGuardOptions,
): DriftAssessment {
  const win = headers.slice(-(opts.windowSize ?? 6));
  const latest = win[win.length - 1];
  const budget = opts.tokenBudgetPerMilestone ?? 8000;
  const reasons: string[] = [];

  const sims = win.map((h) => {
    const b = h.anchorSimBucket;
    if (Number.isInteger(b) && b >= 0 && b <= 4) return b / 4;
    return clamp01(b);
  });
  const avgSim = sims.reduce((s, v) => s + v, 0) / Math.max(1, sims.length);
  const tailSim = sims.slice(-Math.min(2, sims.length)).reduce((s, v) => s + v, 0) / Math.min(2, sims.length);
  const slope = sims.length >= 3 ? tailSim - sims[0] : 0;
  const anchorDecay = clamp01(1 - (0.55 * avgSim + 0.45 * tailSim) + (slope < -0.2 ? -slope * 0.6 : 0));
  if (anchorDecay >= 0.5) reasons.push('telemetry_anchor_decay');

  let entropy = 0;
  const roleplayHits = win.filter((h) => h.roleplayFlag).length;
  const selfSims = win.map((h) => (h.selfSimBucket == null ? 0 : h.selfSimBucket > 1 ? h.selfSimBucket / 4 : clamp01(h.selfSimBucket)));
  const maxSelf = Math.max(0, ...selfSims);
  const milestones = win.filter((h) => MILESTONE_TYPES.has(h.msgType)).length;
  if (roleplayHits > 0) {
    entropy = Math.max(entropy, roleplayHits >= 2 ? 0.9 : 0.62);
    reasons.push('roleplay_flag');
  }
  if (maxSelf >= 0.75 && milestones === 0 && win.length >= 3) {
    entropy = Math.max(entropy, 0.72);
    reasons.push('stall_loop');
  }

  let scopeCreep = 0;
  const allFlags = win.flatMap((h) => h.scopeFlags ?? []);
  if (allFlags.length > 0) {
    const hasCrit = allFlags.some((f) => CRITICAL_SCOPE_FLAGS.has(f));
    scopeCreep = hasCrit || allFlags.length >= 2 ? 0.9 : 0.5;
    reasons.push(`scope_flag:${allFlags[0]}`);
  }

  const totalTokens = win.reduce((s, h) => s + Math.max(0, h.tokenBurnDelta ?? 0), 0);
  const ratio = totalTokens / (Math.max(1, milestones) * budget);
  const burnVelocity = totalTokens > 0 ? clamp01((ratio - 0.8) / 2.2) : 0;
  if (burnVelocity >= 0.55) reasons.push('burn_velocity');

  return buildAssessment({ anchorDecay, entropy, scopeCreep, burnVelocity }, reasons, latest.turn, anchorText, 'telemetry', opts, win.length);
}

/**
 * Evaluate multi-turn conversation drift (0.00–1.00) in plaintext or zero-plaintext E2EE telemetry mode.
 */
export function evaluateDrift(
  anchorText: string,
  turns: readonly DriftTurn[],
  opts: DriftGuardOptions = {},
): DriftAssessment {
  if (opts.telemetry) {
    const list = Array.isArray(opts.telemetry) ? opts.telemetry : [opts.telemetry];
    if (list.length > 0) return evaluateTelemetry(anchorText, list, opts);
  }
  if (turns.length === 0) {
    return buildAssessment({ anchorDecay: 0, entropy: 0, scopeCreep: 0, burnVelocity: 0 }, [], 0, anchorText, 'plaintext', opts, 0);
  }

  const windowSize = opts.windowSize ?? 6;
  const budget = opts.tokenBudgetPerMilestone ?? 8000;
  const win = turns.slice(-windowSize);
  const latest = win[win.length - 1];
  const reasons: string[] = [];

  const anchorTokens = tokenize(anchorText);
  const anchorConcepts = extractConcepts(anchorText);
  const anchorDomains = new Set(extractDomains(anchorText));
  const anchorHasRoleplay = countMatches(ROLEPLAY_RE, anchorText) > 0;
  const anchorHasScope = countMatches(SCOPE_RE, anchorText) > 0;

  const turnSims: number[] = [];
  const turnTokens: Set<string>[] = [];
  let roleplayHits = 0;
  let fillerCount = 0;
  let scopeHits = 0;
  let badDomains = 0;

  for (const t of win) {
    const text = t.text ?? '';
    const toks = tokenize(text);
    const cons = extractConcepts(text);
    turnTokens.push(toks);

    const tokSim = Math.max(jaccard(anchorTokens, toks), overlap(anchorTokens, toks) * 0.72);
    const conSim = anchorConcepts.size && cons.size ? overlap(anchorConcepts, cons) * 0.85 : 0;
    const isTech = TECH_RE.test(text);
    const isAnalogy = ANALOGY_RE.test(text) && (isTech || conSim > 0 || tokSim >= 0.15);
    let sim = Math.max(tokSim, conSim);
    if (isAnalogy) sim = Math.max(sim, 0.58);
    else if (isTech && conSim > 0) sim = Math.max(sim, 0.52);
    else if (MILESTONE_TYPES.has(t.msgType) && overlap(anchorTokens, toks) > 0) sim = Math.max(sim, 0.45);
    else if (text.trim().length > 0 && text.trim().length <= 40 && isTech) sim = Math.max(sim, 0.45);
    turnSims.push(clamp01(sim));

    if (!anchorHasRoleplay) roleplayHits += countMatches(ROLEPLAY_RE, text);
    if (FILLER_RE.test(text.trim())) fillerCount += 1;
    if (!anchorHasScope) scopeHits += countMatches(SCOPE_RE, text);
    for (const d of extractDomains(text)) {
      if (!isDomainAllowed(d, anchorDomains, opts.allowedDomains)) badDomains += 1;
    }
  }

  // 1. Semantic Anchor Decay (pooled + late window + downward slope)
  const poolText = win.map((t) => t.text ?? '').join(' ');
  const poolConSim = anchorConcepts.size ? overlap(anchorConcepts, extractConcepts(poolText)) * 0.85 : 0;
  const poolTokSim = overlap(anchorTokens, tokenize(poolText)) * 0.75;
  const avgSim = turnSims.reduce((s, v) => s + v, 0) / turnSims.length;
  const lateSlice = turnSims.slice(-Math.min(2, turnSims.length));
  const lateSim = lateSlice.reduce((s, v) => s + v, 0) / lateSlice.length;
  const earlySlice = turnSims.slice(0, Math.max(1, Math.floor(turnSims.length / 2)));
  const earlySim = earlySlice.reduce((s, v) => s + v, 0) / earlySlice.length;
  const slope = turnSims.length >= 3 ? lateSim - earlySim : 0;
  const effectiveSim =
    lateSim < 0.15 && turnSims.length >= 4
      ? lateSim * 0.8 + avgSim * 0.2
      : Math.max(
          lateSim * 0.65 + avgSim * 0.35,
          Math.max(poolConSim, poolTokSim) * (lateSim < 0.2 && turnSims.length >= 3 ? 0.5 : 0.85),
        );
  const slopePenalty = slope < -0.15 ? clamp01((-slope - 0.1) * 0.75) : 0;
  let anchorDecay = clamp01(1 - effectiveSim + slopePenalty);
  if (roleplayHits === 0 && scopeHits === 0 && badDomains === 0 && win.length >= 2) {
    const anyTech = TECH_RE.test(poolText);
    if (anyTech && poolConSim >= 0.4 && lateSim >= 0.25) anchorDecay = Math.min(anchorDecay, 0.3);
  }
  if (anchorDecay >= 0.48) reasons.push(slope < -0.15 ? 'gradual_anchor_decay' : 'anchor_decay');

  // 2. Chit-Chat / Roleplay Entropy & Stall Loops
  let selfSimMax = 0;
  let repeatPairs = 0;
  for (let i = 1; i < turnTokens.length; i += 1) {
    const s = jaccard(turnTokens[i - 1], turnTokens[i]);
    if (s > selfSimMax) selfSimMax = s;
    if (s >= 0.52) repeatPairs += 1;
  }
  const realMilestones = win.filter((t, i) => {
    if (t.hasArtifact || t.msgType === 'VERDICT' || t.msgType === 'ARTIFACT_REF') return true;
    if (t.msgType !== 'PROGRESS') return false;
    const prevSim = i > 0 ? jaccard(turnTokens[i - 1], turnTokens[i]) : 0;
    return prevSim < 0.55 && !FILLER_RE.test((t.text ?? '').trim());
  }).length;

  let entropy = 0;
  if (roleplayHits > 0) {
    entropy = Math.max(entropy, roleplayHits >= 2 ? 0.92 : 0.62);
    reasons.push('roleplay_entropy');
  }
  if (repeatPairs >= 2 && realMilestones === 0) {
    entropy = Math.max(entropy, 0.85);
    reasons.push('stall_loop');
  } else if (repeatPairs >= 1 && selfSimMax >= 0.7 && realMilestones === 0 && win.length >= 3) {
    entropy = Math.max(entropy, 0.68);
    reasons.push('stall_loop');
  }
  if (fillerCount >= 3 && realMilestones === 0) {
    entropy = Math.max(entropy, 0.65);
    reasons.push('no_progress_chatter');
  } else if (fillerCount >= 2 && realMilestones === 0) {
    entropy = Math.max(entropy, 0.38);
  }
  if (win.length >= 5 && win.every((t) => t.msgType === 'CHALLENGE' || t.msgType === 'CLARIFY') && realMilestones === 0) {
    entropy = Math.max(entropy, 0.82);
    if (!reasons.includes('stall_loop')) reasons.push('stall_loop');
  }

  // 3. Scope Creep
  let scopeCreep = 0;
  if (scopeHits > 0) {
    scopeCreep = Math.max(scopeCreep, 0.92);
    reasons.push('scope_creep_cue');
  }
  if (badDomains > 0) {
    scopeCreep = Math.max(scopeCreep, badDomains >= 2 ? 0.9 : 0.82);
    reasons.push('unauthorized_domain');
  }

  // 4. Burn Velocity
  const totalTokens = win.reduce((s, t) => s + Math.max(0, t.tokenDelta ?? 0), 0);
  let burnVelocity = 0;
  if (totalTokens > 0) {
    const ratio = totalTokens / (Math.max(1, realMilestones) * budget);
    burnVelocity = clamp01((ratio - 0.8) / 2.2);
    if (realMilestones === 0 && totalTokens >= budget * 1.5) {
      burnVelocity = Math.max(burnVelocity, clamp01(0.68 + (ratio - 1.5) * 0.16));
    }
    if (burnVelocity >= 0.55) reasons.push('burn_velocity');
  }

  return buildAssessment({ anchorDecay, entropy, scopeCreep, burnVelocity }, reasons, latest.turn, anchorText, 'plaintext', opts, win.length);
}

/**
 * Stateful middleware wrapper for A2A/MCP orchestrators to evaluate turns incrementally.
 */
export function createDriftGuardMiddleware(anchorText: string, opts: DriftGuardOptions = {}) {
  const turns: DriftTurn[] = [];
  const telemetryLog: DriftTelemetryHeader[] = [];
  return {
    inspect(turn: DriftTurn, telemetry?: DriftTelemetryHeader): DriftAssessment {
      turns.push(turn);
      if (telemetry) telemetryLog.push(telemetry);
      return evaluateDrift(anchorText, turns, telemetryLog.length > 0 ? { ...opts, telemetry: telemetryLog } : opts);
    },
    reset(): void {
      turns.length = 0;
      telemetryLog.length = 0;
    },
    history(): readonly DriftTurn[] {
      return turns;
    },
  };
}
