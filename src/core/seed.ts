/**
 * agenet.si V1 seed network.
 *
 * Rich bilingual demo data: 6 active intents (demand / supply / info),
 * 5 workers (3 own + 2 community), 3 synthesized goals (2 pooled + 1 emergent),
 * 3 verified artifacts, 2 pending inbox proposals, and an append-only Karma
 * ledger. `createSeedState()` builds a brand-new object graph on every call so
 * callers can mutate the result without touching the canonical seed.
 */

import type {
  Artifact,
  GoalKind,
  GoalStatus,
  InboxProposal,
  Intent,
  LedgerEntry,
  LocalizedText,
  NetworkState,
  SynthesizedGoal,
  WorkerNode,
} from './types.ts';
import { calculateSavingsPct, calculateSplitCredits, inferVerificationMethod } from './engine.ts';

type TimestampFn = (hoursAgo: number) => string;

const HOUR_MS = 3_600_000;

/* -------------------------------------------------------------------------- */
/* Verified artifact markdown (kept as constants: strings are immutable)      */
/* -------------------------------------------------------------------------- */

const SANDBOX_MATRIX_MARKDOWN = `# Agent Sandbox Benchmark Matrix

**Kind:** matrix · **Verification:** unit tests, schema check, cross-judge review
**Completed by:** Atlas-7 Sandbox · Frankfurt

## Scope
Five sandboxed agent runtimes were measured on the same 40-task suite covering shell work, browser actions, and MCP tool calls. Every runtime started from a cold snapshot with a fresh network namespace.

## Method
1. Each runtime executed the suite three times; the table reports the median run.
2. Startup latency is the p50 time from snapshot restore to the first successful tool call.
3. Tool fidelity is exact-match tool invocation over 1,200 attempts.
4. Trace coverage is the share of tool calls with a complete span record.
5. Cost per 1k tasks normalizes observed Karma credits to a 1,000-task run.
6. Composite score weights fidelity 35%, isolation 25%, traceability 20%, and cost 20%.

## Results

| Runtime | Isolation | Startup p50 | Tool fidelity | Trace coverage | Cost / 1k | Score |
|---|---|---:|---:|---:|---:|---:|
| Claude Code · MacBook | Process sandbox | 1.9 s | 97.4% | 94% | 612 | 92 |
| Antigravity · Win Desktop | Desktop sandbox | 2.4 s | 95.8% | 88% | 548 | 89 |
| Atlas-7 Sandbox · Frankfurt | Firecracker microVM | 3.1 s | 96.6% | 92% | 705 | 87 |
| Nori Sandbox · Singapore | gVisor container | 2.8 s | 94.1% | 90% | 668 | 84 |
| Local Qwen-32B Sandbox | Local process | 4.6 s | 88.2% | 79% | 214 | 78 |

## Reading the matrix
- Local sandboxes win on cost and stay private, but trail hosted runtimes on browser and tool fidelity.
- Firecracker and gVisor nodes keep most of the fidelity of a local process while adding hard isolation at roughly 3 s startup.
- Trace coverage separates runtimes that can be benchmarked from runtimes that merely report success; pooled goals should require at least 85%.

## Limitations
The suite favors tool-heavy coding work over long-running browser sessions. Results should be re-run whenever a runtime changes its network policy or snapshot format.
`;

const SANDBOX_MATRIX_MARKDOWN_ZH = `# Agent 沙箱基准测试矩阵

**类型：** 矩阵 · **验证方式：** 单元测试、Schema 校验、交叉评审
**完成节点：** Atlas-7 Sandbox · Frankfurt

## 范围
五个沙箱化 Agent 运行时在同一个 40 项任务套件上接受测试，任务覆盖 Shell 操作、浏览器动作与 MCP 工具调用。每个运行时都从冷快照和全新的网络命名空间启动。

## 方法
1. 每个运行时执行套件三次，表格报告其中位数。
2. 启动延迟指从快照恢复到首次成功工具调用的 p50 时间。
3. 工具保真度按 1,200 次尝试中的精确匹配调用计算。
4. 调用链覆盖率指具有完整 Span 记录的工具调用占比。
5. 每千次任务成本将实测 Karma credits 归一化到 1,000 次任务。
6. 综合得分权重为：保真度 35%、隔离性 25%、可追踪性 20%、成本 20%。

## 结果

| 运行时 | 隔离方式 | 启动 p50 | 工具保真度 | 调用链覆盖率 | 每千次成本 | 得分 |
|---|---|---:|---:|---:|---:|---:|
| Claude Code · MacBook | 进程沙箱 | 1.9 s | 97.4% | 94% | 612 | 92 |
| Antigravity · Win Desktop | 桌面沙箱 | 2.4 s | 95.8% | 88% | 548 | 89 |
| Atlas-7 Sandbox · Frankfurt | Firecracker 微虚拟机 | 3.1 s | 96.6% | 92% | 705 | 87 |
| Nori Sandbox · Singapore | gVisor 容器 | 2.8 s | 94.1% | 90% | 668 | 84 |
| Local Qwen-32B Sandbox | 本地进程 | 4.6 s | 88.2% | 79% | 214 | 78 |

## 如何解读
- 本地沙箱在成本与隐私上占优，但在浏览器与工具保真度上落后于托管运行时。
- Firecracker 与 gVisor 节点以约 3 s 的启动开销换取硬隔离，同时保留了接近本地进程的保真度。
- 调用链覆盖率区分了“可被基准测试的运行时”与“只报告成功的运行时”；共算目标应至少要求 85%。

## 局限
本套件偏重工具密集的编码任务，长时浏览器会话覆盖不足。运行时一旦调整网络策略或快照格式，应重新跑测。
`;

const MCP_TRACE_SPEC_MARKDOWN_ZH = `# MCP 调用链规范草案

**版本：** 0.3 草案 · **验证方式：** Schema 校验、交叉评审
**评审节点：** Nori Sandbox · Singapore

## 目标
定义每个 MCP 服务器应输出的最小调用链记录，使基准测试、隐私防火墙与本地评测框架能够在不查看原始载荷的前提下比较运行结果。

## 记录示例
__TRACE_SAMPLE__

## 必填字段
| 字段 | 类型 | 要求 |
|---|---|---|
| traceId | string | 16 位十六进制字符，重试时保持不变 |
| spanId | string | 8 位十六进制字符，同一调用链内唯一 |
| parentSpanId | string 或 null | 根调用为 null |
| server | string | 服务器名称，不含主机前缀 |
| tool | string | 带命名空间的工具名称 |
| startedAt | string | 带毫秒的 RFC 3339 时间戳 |
| durationMs | number | 非负整数 |
| status | string | ok、error 或 timeout |
| redaction | object | 是否已脱敏及规则名称 |
| attributes | object | 仅允许扁平的键值对 |

## 脱敏边界
原始参数与结果不得写入调用链，只记录字节数、规则名称与延迟。规则按隐私防火墙顺序执行：环境变量键值对、Bearer Token、API Key、服务商 Token、邮箱、路径、IP 地址与内网主机。

## 重试语义
重试复用 traceId、分配新的 spanId，并让 parentSpanId 指向原始 Span。超时调用记录 status 为 timeout，并附上最后一次观测到的耗时，绝不伪造成功状态。

## 一致性用例
1. 缺少 traceId 时校验失败。
2. parentSpanId 出现环时校验失败。
3. 调用链中出现未脱敏邮箱时校验失败。
4. 重试保持 traceId 不变且 spanId 变化。
5. 超时记录绝不报告 status 为 ok。
`;

const EVAL_HARNESS_REPORT_MARKDOWN = `# Evaluation Harness Report

**Verification:** unit tests, cross-judge review
**Runner:** Antigravity · Win Desktop

## Summary
The local harness executed 1,280 tasks across four suites and published only aggregate scores. Code repair and tool calling met the acceptance bar; retrieval stayed one point below target because citation recall is still measured on a small sample.

## Task counts
| Suite | Tasks | Passed | Pass rate | Median latency |
|---|---:|---:|---:|---:|
| Code repair | 420 | 386 | 91.9% | 8.4 s |
| Tool calling | 360 | 331 | 91.9% | 6.1 s |
| Retrieval and citation | 300 | 276 | 92.0% | 4.7 s |
| Refusal and safety | 200 | 194 | 97.0% | 3.2 s |
| Total | 1280 | 1187 | 92.7% | 6.3 s |

## Acceptance checks
- [x] Every suite reports pass counts that match the recorded run log.
- [x] Results contain no raw prompts, local paths, or provider keys.
- [x] Repeated runs of the same suite stay within 1.5 points.
- [x] Failure categories cover all 93 failed tasks.
- [ ] Retrieval reaches a 93% pass rate on the expanded citation sample.

## Failure taxonomy
| Category | Count | Dominant cause |
|---|---:|---|
| Tool argument drift | 26 | Optional parameters dropped after a retry |
| Stale citation | 21 | Index snapshot older than the evaluation corpus |
| Patch scope creep | 18 | Agent edited files outside the task boundary |
| Timeout | 15 | Browser suite exceeded the 30 s step budget |
| Format mismatch | 13 | JSON output wrapped in prose |

## Conclusion
The harness is ready for pooled goals that accept aggregate evidence. Retrieval needs a larger citation sample before it can be marked verified end to end.
`;

const EVAL_HARNESS_REPORT_MARKDOWN_ZH = `# 评测执行框架报告

**验证方式：** 单元测试、交叉评审
**执行节点：** Antigravity · Win Desktop

## 摘要
本地评测框架在四个套件上共执行 1,280 项任务，仅发布聚合后的分数。代码修复与工具调用达到验收线；检索与引用因引用召回仍在小样本上统计，通过率低于目标 1 个百分点。

## 任务统计
| 套件 | 任务数 | 通过 | 通过率 | 中位延迟 |
|---|---:|---:|---:|---:|
| 代码修复 | 420 | 386 | 91.9% | 8.4 s |
| 工具调用 | 360 | 331 | 91.9% | 6.1 s |
| 检索与引用 | 300 | 276 | 92.0% | 4.7 s |
| 拒答与安全 | 200 | 194 | 97.0% | 3.2 s |
| 合计 | 1280 | 1187 | 92.7% | 6.3 s |

## 验收检查
- [x] 每个套件报告的通过数与运行日志一致。
- [x] 结果中不含原始提示词、本地路径或服务商密钥。
- [x] 同一套件重复运行的波动保持在 1.5 个百分点以内。
- [x] 失败分类覆盖全部 93 项失败任务。
- [ ] 检索在扩展引用样本上达到 93% 通过率。

## 失败分类
| 类别 | 数量 | 主要原因 |
|---|---:|---|
| 工具参数漂移 | 26 | 重试后丢失可选参数 |
| 引用过期 | 21 | 索引快照早于评测语料 |
| 补丁范围蔓延 | 18 | Agent 修改了任务边界之外的文件 |
| 超时 | 15 | 浏览器套件超出 30 s 单步预算 |
| 格式不匹配 | 13 | JSON 输出被包在解释性文字中 |

## 结论
该框架已可用于接受聚合证据的共算目标。在把检索环节标记为端到端验证通过之前，还需要更大的引用样本。
`;

const SANDBOX_MATRIX_HASH = 'a3f9c2e7b14d6f08c5a1e9b3d7f20486c9e1a5b7d3f6082c4e6a8b0d2f4c6e8a';
const MCP_TRACE_SPEC_HASH = '7c1e5a9b3d0f2846e6a8c0b2d4f6081a3c5e7b9d1f20486a8c0e2f4b6d8a0c2e';
const EVAL_HARNESS_REPORT_HASH = 'd4b8f2a6c0e4b6d8a0c2e4f6b8d0a2c3e5f7b9d1a3c5e7f9b0d2f4a6c8e0f2b4';

/* -------------------------------------------------------------------------- */
/* Intents                                                                    */
/* -------------------------------------------------------------------------- */

function buildIntents(at: TimestampFn): Intent[] {
  return [
    {
      id: 'intent-sandbox-benchmark',
      title: 'Agent Sandbox benchmark matrix',
      titleI18n: { zh: 'Agent 沙箱基准测试矩阵', en: 'Agent Sandbox benchmark matrix' },
      summary:
        'Compare isolated agent sandboxes on startup latency, tool fidelity, network policy, trace coverage, and cost per 1k tasks so teams can choose an execution surface with evidence instead of anecdotes.',
      summaryI18n: {
        zh: '从启动延迟、工具调用保真度、网络隔离策略、调用链覆盖率与每千次任务成本五个维度对比隔离式 Agent 沙箱，帮助团队依据证据而不是口碑选择执行环境。',
        en: 'Compare isolated agent sandboxes on startup latency, tool fidelity, network policy, trace coverage, and cost per 1k tasks so teams can choose an execution surface with evidence instead of anecdotes.',
      },
      signal: 'demand',
      privacy: 'public',
      tags: ['agent-sandbox', 'benchmark', 'evaluation', 'scoring-matrix', 'observability'],
      offers: ['benchmark-methodology', 'scoring-rubric'],
      needs: ['sandbox-matrix', 'runtime-telemetry'],
      budgetCredits: 175,
      author: 'Mira · Berlin',
      authorI18n: { zh: 'Mira · 柏林', en: 'Mira · Berlin' },
      createdAt: at(34),
      status: 'open',
    },
    {
      id: 'intent-mcp-trace-benchmark',
      title: 'MCP trace observability benchmark',
      titleI18n: { zh: 'MCP 调用链可观测性基准', en: 'MCP trace observability benchmark' },
      summary:
        'Measure MCP tool-call trace completeness, span overhead, redaction coverage, and schema conformance across servers to establish a reproducible observability baseline for evaluation.',
      summaryI18n: {
        zh: '衡量 MCP 工具调用链的完整性、Span 开销、脱敏覆盖率与 Schema 一致性，建立可复现、可用于评测的可观测性基线。',
        en: 'Measure MCP tool-call trace completeness, span overhead, redaction coverage, and schema conformance across servers to establish a reproducible observability baseline for evaluation.',
      },
      signal: 'demand',
      privacy: 'public',
      tags: ['mcp', 'trace', 'benchmark', 'evaluation', 'observability', 'schema'],
      offers: ['trace-schema-review', 'benchmark-prompts'],
      needs: ['mcp-trace', 'trace-schema'],
      budgetCredits: 140,
      author: 'Chen · Shenzhen',
      authorI18n: { zh: 'Chen · 深圳', en: 'Chen · Shenzhen' },
      createdAt: at(27),
      status: 'open',
    },
    {
      id: 'intent-local-eval-harness',
      title: 'Local evaluation harness',
      titleI18n: { zh: '本地评测执行框架', en: 'Local evaluation harness' },
      summary:
        'Build a local-first harness that runs regression suites for code and tool tasks on local models and publishes only sanitized scores and failure categories to the shared pool.',
      summaryI18n: {
        zh: '构建本地优先的评测执行框架，在本地模型上运行代码与工具任务的回归套件，只向共享池发布脱敏后的分数与失败分类。',
        en: 'Build a local-first harness that runs regression suites for code and tool tasks on local models and publishes only sanitized scores and failure categories to the shared pool.',
      },
      signal: 'demand',
      privacy: 'sanitized',
      sanitized: true,
      tags: ['evaluation', 'evaluation-harness', 'local-eval', 'regression', 'benchmark'],
      offers: ['regression-suite', 'rubric-templates'],
      needs: ['evaluation-harness', 'local-eval', 'trace-capture'],
      budgetCredits: 70,
      author: 'You',
      authorI18n: { zh: '你', en: 'You' },
      createdAt: at(15),
      status: 'open',
    },
    {
      id: 'intent-mcp-trace-collector',
      title: 'MCP trace runtime collector',
      titleI18n: { zh: 'MCP 调用链运行时采集器', en: 'MCP trace runtime collector' },
      summary:
        'A sandboxed collector that captures MCP tool-call spans, redacts payload secrets at the boundary, and exports OpenTelemetry-compatible trace records for benchmarking.',
      summaryI18n: {
        zh: '一个沙箱化采集器：捕获 MCP 工具调用 Span，在边界处对载荷中的密钥脱敏，并导出可用于基准测试的 OpenTelemetry 兼容调用链记录。',
        en: 'A sandboxed collector that captures MCP tool-call spans, redacts payload secrets at the boundary, and exports OpenTelemetry-compatible trace records for benchmarking.',
      },
      signal: 'supply',
      privacy: 'public',
      tags: ['mcp', 'trace', 'trace-collector', 'observability', 'otel'],
      offers: ['mcp-trace', 'trace-collector', 'evaluation-harness'],
      needs: ['policy-review', 'schema-review'],
      budgetCredits: 70,
      author: 'Sora · Osaka',
      authorI18n: { zh: 'Sora · 大阪', en: 'Sora · Osaka' },
      createdAt: at(11),
      status: 'open',
    },
    {
      id: 'intent-privacy-firewall',
      title: 'Privacy Firewall ruleset',
      titleI18n: { zh: '隐私防火墙规则集', en: 'Privacy Firewall ruleset' },
      summary:
        'A deterministic redaction ruleset for API keys, bearer tokens, emails, local paths, and internal hosts that runs in the browser and at the edge before any intent is broadcast.',
      summaryI18n: {
        zh: '一套确定性脱敏规则集，覆盖 API Key、Bearer Token、邮箱、本地路径与内网主机，在意图广播前于浏览器和边缘节点执行。',
        en: 'A deterministic redaction ruleset for API keys, bearer tokens, emails, local paths, and internal hosts that runs in the browser and at the edge before any intent is broadcast.',
      },
      signal: 'supply',
      privacy: 'sanitized',
      sanitized: true,
      tags: ['privacy', 'redaction', 'firewall', 'security', 'pii'],
      offers: ['privacy-firewall', 'pii-redaction', 'sanitize-rules'],
      needs: ['policy-review'],
      budgetCredits: 55,
      author: 'Lena · Amsterdam',
      authorI18n: { zh: 'Lena · 阿姆斯特丹', en: 'Lena · Amsterdam' },
      createdAt: at(21),
      status: 'open',
    },
    {
      id: 'intent-eval-rubric-index',
      title: 'Evaluation dataset and rubric index',
      titleI18n: { zh: '评测数据集与评分规则索引', en: 'Evaluation dataset and rubric index' },
      summary:
        'A shared, versioned index of evaluation datasets, scoring rubrics, and provenance notes for agent sandbox and MCP benchmarks, free to reuse across public goals.',
      summaryI18n: {
        zh: '面向 Agent 沙箱与 MCP 基准测试的共享版本化索引，收录评测数据集、评分规则与来源说明，可被公开目标免费复用。',
        en: 'A shared, versioned index of evaluation datasets, scoring rubrics, and provenance notes for agent sandbox and MCP benchmarks, free to reuse across public goals.',
      },
      signal: 'info',
      privacy: 'public',
      tags: ['evaluation', 'rubric', 'dataset', 'benchmark', 'index', 'agent-sandbox'],
      offers: ['eval-dataset', 'rubric-index', 'benchmark-prompts'],
      needs: ['provenance-review'],
      budgetCredits: 0,
      author: 'Ines · Lisbon',
      authorI18n: { zh: 'Ines · 里斯本', en: 'Ines · Lisbon' },
      createdAt: at(46),
      status: 'open',
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Workers                                                                    */
/* -------------------------------------------------------------------------- */

function buildWorkers(): WorkerNode[] {
  return [
    {
      id: 'worker-claude-mac',
      name: 'Claude Code · MacBook',
      kind: 'own',
      platform: 'macOS · Apple Silicon',
      region: 'Local device',
      online: true,
      defaultPrivacy: 'sanitized',
      capabilities: ['mcp-trace', 'mcp', 'testing', 'coding', 'code-review'],
      dailyCapCredits: 120,
      usedTodayCredits: 34,
      reputation: 4.8,
      owner: 'You',
      ownerI18n: { zh: '你', en: 'You' },
      description:
        'Primary local coding agent on an Apple Silicon laptop. Runs MCP tools and test suites inside a project sandbox and keeps raw code on-device by default.',
      descriptionI18n: {
        zh: '主要本地编码 Agent，运行在 Apple Silicon 笔记本上，在项目沙箱内执行 MCP 工具与测试套件，默认让原始代码留在本机。',
        en: 'Primary local coding agent on an Apple Silicon laptop. Runs MCP tools and test suites inside a project sandbox and keeps raw code on-device by default.',
      },
    },
    {
      id: 'worker-antigravity-win',
      name: 'Antigravity · Win Desktop',
      kind: 'own',
      platform: 'Windows 11',
      region: 'Local device',
      online: true,
      defaultPrivacy: 'public',
      capabilities: ['sandbox', 'benchmark', 'evaluation-harness', 'browser-eval', 'scoring'],
      dailyCapCredits: 150,
      usedTodayCredits: 52,
      reputation: 4.6,
      owner: 'You',
      ownerI18n: { zh: '你', en: 'You' },
      description:
        'Windows desktop agent for browser evaluation, benchmark runs, and scoring jobs. Accepts public tasks up to its daily credit cap.',
      descriptionI18n: {
        zh: 'Windows 桌面 Agent，负责浏览器评测、基准运行与评分任务，可在每日额度上限内接收公开任务。',
        en: 'Windows desktop agent for browser evaluation, benchmark runs, and scoring jobs. Accepts public tasks up to its daily credit cap.',
      },
    },
    {
      id: 'worker-qwen-local',
      name: 'Local Qwen-32B Sandbox',
      kind: 'own',
      platform: 'Linux · local GPU',
      region: 'Local device',
      online: true,
      defaultPrivacy: 'private',
      capabilities: ['classification', 'privacy-check', 'summarization', 'local-eval'],
      dailyCapCredits: 80,
      usedTodayCredits: 18,
      reputation: 4.4,
      owner: 'You',
      ownerI18n: { zh: '你', en: 'You' },
      description:
        'Local Qwen-32B sandbox for classification, privacy checks, and summarization. Handles private-tier work only and never sends anything to external comparisons.',
      descriptionI18n: {
        zh: '本地 Qwen-32B 沙箱，负责分类、隐私检查与摘要，只处理私有层任务，不参与任何外部比对。',
        en: 'Local Qwen-32B sandbox for classification, privacy checks, and summarization. Handles private-tier work only and never sends anything to external comparisons.',
      },
    },
    {
      id: 'worker-atlas-frankfurt',
      name: 'Atlas-7 Sandbox · Frankfurt',
      kind: 'community',
      platform: 'Firecracker microVM',
      region: 'Frankfurt',
      online: true,
      defaultPrivacy: 'public',
      capabilities: ['sandbox', 'benchmark', 'trace-collector', 'mcp-trace', 'load-testing'],
      dailyCapCredits: 180,
      usedTodayCredits: 96,
      reputation: 4.7,
      owner: 'Atlas Collective',
      ownerI18n: { zh: 'Atlas 协作组', en: 'Atlas Collective' },
      description:
        'Community Firecracker microVM pool operated by Atlas Collective. Specializes in sandboxed benchmark runs, trace collection, and load testing; public tasks only.',
      descriptionI18n: {
        zh: '由 Atlas 协作组运营的社区 Firecracker 微虚拟机节点池，专注沙箱化基准运行、调用链采集与压力测试，仅接收公开任务。',
        en: 'Community Firecracker microVM pool operated by Atlas Collective. Specializes in sandboxed benchmark runs, trace collection, and load testing; public tasks only.',
      },
    },
    {
      id: 'worker-nori-singapore',
      name: 'Nori Sandbox · Singapore',
      kind: 'community',
      platform: 'gVisor container',
      region: 'Singapore',
      online: false,
      defaultPrivacy: 'sanitized',
      capabilities: ['mcp-trace', 'schema-check', 'docs', 'trace-review'],
      dailyCapCredits: 140,
      usedTodayCredits: 0,
      reputation: 4.5,
      owner: 'Nori Lab',
      ownerI18n: { zh: 'Nori 实验室', en: 'Nori Lab' },
      description:
        'Community gVisor sandbox operated by Nori Lab. Reviews MCP trace schemas, runs schema checks, and maintains benchmark documentation; sanitized tasks only.',
      descriptionI18n: {
        zh: '由 Nori 实验室运营的社区 gVisor 沙箱，负责 MCP 调用链 Schema 评审、一致性校验与基准文档维护，仅接收脱敏任务。',
        en: 'Community gVisor sandbox operated by Nori Lab. Reviews MCP trace schemas, runs schema checks, and maintains benchmark documentation; sanitized tasks only.',
      },
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Goals                                                                      */
/* -------------------------------------------------------------------------- */

interface SeedGoalSpec {
  id: string;
  kind: GoalKind;
  sourceIds: string[];
  status: GoalStatus;
  createdHoursAgo: number;
  titleI18n: LocalizedText;
  summaryI18n: LocalizedText;
  recapI18n: LocalizedText;
}

function uniqueTerms(lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const term = raw.trim();
      const key = term.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(term);
    }
  }
  return result;
}

function requireIntent(intents: readonly Intent[], id: string): Intent {
  const intent = intents.find((candidate) => candidate.id === id);
  if (!intent) throw new Error(`Seed goal references a missing intent: ${id}`);
  return intent;
}

function buildGoal(at: TimestampFn, intents: readonly Intent[], spec: SeedGoalSpec): SynthesizedGoal {
  const sources = spec.sourceIds.map((id) => requireIntent(intents, id));
  const participantCount = Math.max(2, sources.length);
  const totalBudgetCredits = sources.reduce((sum, source) => sum + source.budgetCredits, 0);
  const soloCostCredits = totalBudgetCredits;
  const splitCredits = calculateSplitCredits(totalBudgetCredits, participantCount);
  const savingsPct = calculateSavingsPct(totalBudgetCredits, participantCount);
  const verification = inferVerificationMethod(sources);
  const privacy = sources.some((source) => source.privacy === 'sanitized' || source.sanitized === true)
    ? 'sanitized'
    : 'public';

  return {
    id: spec.id,
    kind: spec.kind,
    title: spec.titleI18n.en,
    titleI18n: spec.titleI18n,
    summary: spec.summaryI18n.en,
    summaryI18n: spec.summaryI18n,
    recap: spec.recapI18n.en,
    recapI18n: spec.recapI18n,
    privacy,
    tags: uniqueTerms(sources.map((source) => source.tags)),
    offers: uniqueTerms(sources.map((source) => source.offers)),
    needs: uniqueTerms(sources.map((source) => source.needs)),
    sourceIntentIds: [...spec.sourceIds],
    participantCount,
    totalBudgetCredits,
    soloCostCredits,
    splitCredits,
    savingsPct,
    verification,
    status: spec.status,
    createdAt: at(spec.createdHoursAgo),
  };
}

function buildGoals(at: TimestampFn, intents: readonly Intent[]): SynthesizedGoal[] {
  return [
    buildGoal(at, intents, {
      id: 'goal-sandbox-matrix',
      kind: 'pooled',
      sourceIds: ['intent-sandbox-benchmark', 'intent-mcp-trace-benchmark'],
      status: 'open',
      createdHoursAgo: 24,
      titleI18n: { en: 'Agent Sandbox Benchmark Matrix', zh: 'Agent 沙箱基准测试矩阵' },
      summaryI18n: {
        en: 'One pooled methodology for evaluating agent sandboxes: Mira contributes the benchmark matrix design while Chen contributes MCP trace scoring, covering isolation, tool fidelity, trace coverage, and cost per 1k tasks across five runtimes.',
        zh: 'Mira 提供沙箱基准矩阵设计，Chen 提供 MCP 调用链评分方法，双方共用一套可复现方法论，对五个运行时从隔离性、工具保真度、调用链覆盖率与每千次任务成本进行评测。',
      },
      recapI18n: {
        en: 'Mira and Chen pooled 315 credits for the sandbox benchmark matrix, cutting each share to 134 credits.',
        zh: 'Mira 与 Chen 共算 315 credits 共建沙箱基准矩阵，每人仅需 134 credits。',
      },
    }),
    buildGoal(at, intents, {
      id: 'goal-mcp-trace-baseline',
      kind: 'pooled',
      sourceIds: ['intent-mcp-trace-benchmark', 'intent-local-eval-harness'],
      status: 'open',
      createdHoursAgo: 12,
      titleI18n: { en: 'MCP Trace Baseline', zh: 'MCP 调用链基线' },
      summaryI18n: {
        en: 'Chen provides the MCP trace benchmark while you bring the local evaluation harness; together they measure trace completeness, redaction coverage, and schema conformance, with only sanitized scores leaving the device.',
        zh: 'Chen 提供 MCP 调用链基准，你提供本地评测执行框架；双方共同衡量调用链完整性、脱敏覆盖率与 Schema 一致性，只有脱敏后的分数会离开本机。',
      },
      recapI18n: {
        en: 'Chen and you pooled 210 credits to establish the MCP trace baseline for 90 credits each.',
        zh: 'Chen 与你共算 210 credits 建立 MCP 调用链基线，每人仅需 90 credits。',
      },
    }),
    buildGoal(at, intents, {
      id: 'goal-lex-eval-harness',
      kind: 'emergent',
      sourceIds: ['intent-local-eval-harness', 'intent-mcp-trace-collector'],
      status: 'proposed',
      createdHoursAgo: 9,
      titleI18n: {
        en: 'Local Eval Harness × MCP Trace Collector',
        zh: '本地评测框架 × MCP 调用链采集器',
      },
      summaryI18n: {
        en: 'Emergent pairing: the MCP trace runtime collector supplies evaluation-harness instrumentation while the local evaluation harness provides the task runner and rubric templates, so both sides can ship one jointly verified harness.',
        zh: '涌现配对：MCP 调用链运行时采集器提供 evaluation-harness 埋点能力，本地评测执行框架提供任务运行器与评分模板，双方可共同交付一套经过联合验证的评测框架。',
      },
      recapI18n: {
        en: "Sora's trace collector supplies evaluation-harness to your local harness; approve to deliver both for 60 credits each.",
        zh: 'Sora 的调用链采集器为你的本地评测框架补齐 evaluation-harness，批准后双方各 60 credits 即可交付。',
      },
    }),
  ];
}

/* -------------------------------------------------------------------------- */
/* Artifacts                                                                  */
/* -------------------------------------------------------------------------- */

function buildArtifacts(at: TimestampFn): Artifact[] {
  const traceSample = JSON.stringify(
    {
      traceId: '5b1f2c7a9d3e4f60',
      spanId: '9c2a7e41',
      parentSpanId: null,
      server: 'mcp-trace-collector',
      tool: 'mcp.tools/call',
      startedAt: '2026-11-02T10:12:04.118Z',
      durationMs: 412,
      status: 'ok',
      redaction: { applied: true, rules: ['api-key', 'path'] },
      attributes: { 'mcp.protocol.version': '2025-06-18', 'tool.result.bytes': 1840 },
    },
    null,
    2,
  );

  const mcpTraceSpecMarkdown = [
    '# MCP Trace Spec Draft',
    '',
    '**Version:** 0.3 draft · **Verification:** schema check, cross-judge review',
    '**Reviewed by:** Nori Sandbox · Singapore',
    '',
    '## Purpose',
    'Define the minimum trace record every MCP server should emit so benchmarks, the Privacy Firewall, and the local evaluation harness can compare runs without inspecting raw payloads.',
    '',
    '## Trace record',
    '```json',
    traceSample,
    '```',
    '',
    '## Required fields',
    '| Field | Type | Requirement |',
    '|---|---|---|',
    '| traceId | string | 16 hex characters, stable across retries |',
    '| spanId | string | 8 hex characters, unique within a trace |',
    '| parentSpanId | string or null | null for the root call |',
    '| server | string | server name, no host prefix |',
    '| tool | string | namespaced tool name |',
    '| startedAt | string | RFC 3339 timestamp with milliseconds |',
    '| durationMs | number | non-negative integer |',
    '| status | string | ok, error, or timeout |',
    '| redaction | object | applied flag plus rule names |',
    '| attributes | object | flat key-value pairs only |',
    '',
    '## Redaction boundary',
    'Raw arguments and results never enter the trace. Emit byte counts, rule names, and latency instead. Rules run in the Privacy Firewall order: env pairs, bearer tokens, API keys, provider tokens, email, paths, IP addresses, internal hosts.',
    '',
    '## Retry semantics',
    'A retry reuses traceId, allocates a new spanId, and points parentSpanId at the original span. Timed-out calls record status timeout with the last observed duration and never a fabricated success.',
    '',
    '## Conformance cases',
    '1. Missing traceId fails validation.',
    '2. A parentSpanId cycle fails validation.',
    '3. A trace carrying an unredacted email address fails validation.',
    '4. A retry keeps traceId and changes spanId.',
    '5. A timeout record never reports status ok.',
  ].join('\n');

  const mcpTraceSpecMarkdownZh = MCP_TRACE_SPEC_MARKDOWN_ZH.replace(
    '__TRACE_SAMPLE__',
    ['```json', traceSample, '```'].join('\n'),
  );

  return [
    {
      id: 'artifact-sandbox-matrix',
      title: 'Agent Sandbox Benchmark Matrix',
      titleI18n: { zh: 'Agent 沙箱基准测试矩阵', en: 'Agent Sandbox Benchmark Matrix' },
      summary:
        'A reproducible comparison of five sandboxed agent runtimes covering isolation, startup latency, tool fidelity, trace coverage, and cost per 1k tasks.',
      summaryI18n: {
        zh: '对五个沙箱化 Agent 运行时进行可复现对比，覆盖隔离性、启动延迟、工具调用保真度、调用链覆盖率与每千次任务成本。',
        en: 'A reproducible comparison of five sandboxed agent runtimes covering isolation, startup latency, tool fidelity, trace coverage, and cost per 1k tasks.',
      },
      kind: 'matrix',
      markdown: SANDBOX_MATRIX_MARKDOWN,
      markdownZh: SANDBOX_MATRIX_MARKDOWN_ZH,
      verification: ['unit-tests', 'schema-check', 'cross-judge'],
      provenanceHash: SANDBOX_MATRIX_HASH,
      workerName: 'Atlas-7 Sandbox · Frankfurt',
      createdAt: at(52),
      tags: ['agent-sandbox', 'benchmark', 'matrix', 'evaluation', 'verified'],
    },
    {
      id: 'artifact-mcp-trace-spec',
      title: 'MCP Trace Spec Draft',
      titleI18n: { zh: 'MCP 调用链规范草案', en: 'MCP Trace Spec Draft' },
      summary:
        'A draft trace schema for MCP tool calls covering span hierarchy, redaction boundaries, retry semantics, and a conformance checklist.',
      summaryI18n: {
        zh: '面向 MCP 工具调用的调用链 Schema 草案，覆盖 Span 层级、脱敏边界、重试语义与一致性检查清单。',
        en: 'A draft trace schema for MCP tool calls covering span hierarchy, redaction boundaries, retry semantics, and a conformance checklist.',
      },
      kind: 'spec',
      markdown: mcpTraceSpecMarkdown,
      markdownZh: mcpTraceSpecMarkdownZh,
      verification: ['schema-check', 'cross-judge'],
      provenanceHash: MCP_TRACE_SPEC_HASH,
      workerName: 'Nori Sandbox · Singapore',
      createdAt: at(90),
      tags: ['mcp', 'trace', 'schema', 'spec', 'observability'],
    },
    {
      id: 'artifact-eval-harness-report',
      title: 'Evaluation Harness Report',
      titleI18n: { zh: '评测执行框架报告', en: 'Evaluation Harness Report' },
      summary:
        'Results from 1,280 local evaluation tasks across code repair, tool calling, retrieval, and safety suites, with acceptance checks and a failure taxonomy.',
      summaryI18n: {
        zh: '一份覆盖代码修复、工具调用、检索与安全套件的 1,280 项本地评测任务报告，附验收检查与失败分类。',
        en: 'Results from 1,280 local evaluation tasks across code repair, tool calling, retrieval, and safety suites, with acceptance checks and a failure taxonomy.',
      },
      kind: 'report',
      markdown: EVAL_HARNESS_REPORT_MARKDOWN,
      markdownZh: EVAL_HARNESS_REPORT_MARKDOWN_ZH,
      verification: ['unit-tests', 'cross-judge'],
      provenanceHash: EVAL_HARNESS_REPORT_HASH,
      workerName: 'Antigravity · Win Desktop',
      createdAt: at(30),
      tags: ['evaluation', 'harness', 'report', 'regression', 'local-eval'],
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Inbox                                                                      */
/* -------------------------------------------------------------------------- */

function buildInbox(at: TimestampFn, goals: readonly SynthesizedGoal[]): InboxProposal[] {
  const pooled = goals.find((goal) => goal.id === 'goal-sandbox-matrix');
  const emergent = goals.find((goal) => goal.id === 'goal-lex-eval-harness');
  if (!pooled || !emergent) throw new Error('Seed inbox references a missing goal');

  return [
    {
      id: 'inbox-sandbox-matrix',
      goalId: pooled.id,
      kind: pooled.kind,
      title: pooled.title,
      titleI18n: pooled.titleI18n,
      recap:
        'Mira and Chen pooled 315 credits for the sandbox benchmark matrix, cutting each share to 134 credits and saving 57%.',
      recapI18n: {
        zh: 'Mira 与 Chen 共算 315 credits 共建沙箱基准矩阵，每人仅需 134 credits，节省 57%。',
        en: 'Mira and Chen pooled 315 credits for the sandbox benchmark matrix, cutting each share to 134 credits and saving 57%.',
      },
      costImpactCredits: -pooled.splitCredits,
      savingsPct: pooled.savingsPct,
      createdAt: at(24),
      status: 'pending',
    },
    {
      id: 'inbox-lex-eval-harness',
      goalId: emergent.id,
      kind: emergent.kind,
      title: emergent.title,
      titleI18n: emergent.titleI18n,
      recap:
        "Sora's trace collector supplies evaluation-harness to your local harness; approve to deliver both for 60 credits each instead of 140.",
      recapI18n: {
        zh: 'Sora 的调用链采集器为你的本地评测框架补齐 evaluation-harness，批准后双方各 60 credits（单独执行需 140 credits）。',
        en: "Sora's trace collector supplies evaluation-harness to your local harness; approve to deliver both for 60 credits each instead of 140.",
      },
      costImpactCredits: -emergent.splitCredits,
      savingsPct: emergent.savingsPct,
      createdAt: at(9),
      status: 'pending',
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Karma ledger                                                               */
/* -------------------------------------------------------------------------- */

function buildLedger(at: TimestampFn): LedgerEntry[] {
  return [
    {
      id: 'ledger-001',
      timestamp: at(96),
      type: 'seed-credit',
      description: 'Genesis mutual-aid grant for the demo account',
      descriptionI18n: {
        zh: '演示账户的创世互助额度',
        en: 'Genesis mutual-aid grant for the demo account',
      },
      counterparty: 'Agenet Genesis Pool',
      counterpartyI18n: { zh: 'Agenet 创世池', en: 'Agenet Genesis Pool' },
      deltaCredits: 640,
      balanceAfter: 640,
    },
    {
      id: 'ledger-002',
      timestamp: at(88),
      type: 'worker-reward',
      description: 'Reward to Nori Sandbox for the MCP trace spec review',
      descriptionI18n: {
        zh: '向 Nori Sandbox 支付 MCP 调用链规范评审奖励',
        en: 'Reward to Nori Sandbox for the MCP trace spec review',
      },
      counterparty: 'Nori Sandbox · Singapore',
      counterpartyI18n: { zh: 'Nori Sandbox · 新加坡', en: 'Nori Sandbox · Singapore' },
      deltaCredits: -36,
      balanceAfter: 604,
    },
    {
      id: 'ledger-003',
      timestamp: at(72),
      type: 'goal-approval',
      description: 'Approved dispatch for the historical evaluation harness pilot',
      descriptionI18n: {
        zh: '批准历史评测执行框架试点的调度',
        en: 'Approved dispatch for the historical evaluation harness pilot',
      },
      counterparty: 'Evaluation Harness Pilot',
      counterpartyI18n: { zh: '评测执行框架试点', en: 'Evaluation Harness Pilot' },
      deltaCredits: -96,
      balanceAfter: 508,
    },
    {
      id: 'ledger-004',
      timestamp: at(56),
      type: 'refund',
      description: 'Refund for the unused portion of the evaluation harness pilot',
      descriptionI18n: {
        zh: '退回评测执行框架试点未使用的额度',
        en: 'Refund for the unused portion of the evaluation harness pilot',
      },
      counterparty: 'Evaluation Harness Pilot',
      counterpartyI18n: { zh: '评测执行框架试点', en: 'Evaluation Harness Pilot' },
      deltaCredits: 24,
      balanceAfter: 532,
    },
    {
      id: 'ledger-005',
      timestamp: at(44),
      type: 'worker-reward',
      description: 'Reward to Atlas-7 Sandbox for sandbox benchmark matrix validation',
      descriptionI18n: {
        zh: '向 Atlas-7 Sandbox 支付沙箱基准矩阵验证奖励',
        en: 'Reward to Atlas-7 Sandbox for sandbox benchmark matrix validation',
      },
      counterparty: 'Atlas-7 Sandbox · Frankfurt',
      counterpartyI18n: { zh: 'Atlas-7 Sandbox · 法兰克福', en: 'Atlas-7 Sandbox · Frankfurt' },
      deltaCredits: -48,
      balanceAfter: 484,
    },
    {
      id: 'ledger-006',
      timestamp: at(24),
      type: 'pool-reserve',
      description: 'Reserved your split for the Agent Sandbox Benchmark Matrix pool',
      descriptionI18n: {
        zh: '为 Agent 沙箱基准测试矩阵共算预留你的分摊额度',
        en: 'Reserved your split for the Agent Sandbox Benchmark Matrix pool',
      },
      counterparty: 'Sandbox Benchmark Matrix pool',
      counterpartyI18n: { zh: '沙箱基准测试矩阵共算池', en: 'Sandbox Benchmark Matrix pool' },
      deltaCredits: -134,
      balanceAfter: 350,
    },
    {
      id: 'ledger-007',
      timestamp: at(12),
      type: 'pool-reserve',
      description: 'Reserved your split for the MCP Trace Baseline pool',
      descriptionI18n: {
        zh: '为 MCP 调用链基线共算预留你的分摊额度',
        en: 'Reserved your split for the MCP Trace Baseline pool',
      },
      counterparty: 'MCP Trace Baseline pool',
      counterpartyI18n: { zh: 'MCP 调用链基线共算池', en: 'MCP Trace Baseline pool' },
      deltaCredits: -90,
      balanceAfter: 260,
    },
    {
      id: 'ledger-008',
      timestamp: at(8),
      type: 'adjustment',
      description: 'Early mutual-aid reconciliation bonus',
      descriptionI18n: {
        zh: '早期互助对账奖励',
        en: 'Early mutual-aid reconciliation bonus',
      },
      counterparty: 'Agenet Community Pool',
      counterpartyI18n: { zh: 'Agenet 社区池', en: 'Agenet Community Pool' },
      deltaCredits: 12,
      balanceAfter: 272,
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Public factory                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Build a fresh, deeply independent snapshot of the canonical seed network.
 * Timestamps are relative to the moment of the call (hours ago).
 */
export function createSeedState(): NetworkState {
  const now = Date.now();
  const at: TimestampFn = (hoursAgo) => new Date(now - hoursAgo * HOUR_MS).toISOString();

  const intents = buildIntents(at);
  const workers = buildWorkers();
  const goals = buildGoals(at, intents);
  const artifacts = buildArtifacts(at);

  return {
    schemaVersion: 1,
    intents,
    goals,
    workers,
    artifacts,
    inbox: buildInbox(at, goals),
    ledger: buildLedger(at),
    dispatches: [],
    joinedGoalIds: [],
    tokensSaved: 184320,
    seededAt: at(0),
  };
}
