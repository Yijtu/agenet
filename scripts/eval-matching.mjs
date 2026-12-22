#!/usr/bin/env node
/**
 * Reproducible cross-lingual (ZH/EN) matching evaluation runner for Issue #6.
 *
 * Compares:
 *   1. Baseline: Pure Jaccard (`analyzeIntent` in src/core/engine.ts)
 *   2. Concept-Only Semantic (bilingual concept similarity without offer/need rules)
 *   3. Hybrid Semantic + Tag/Offer-Need (`analyzeIntentWithSemantics` in worker/semantic.ts)
 */

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { analyzeIntent } from '../src/core/engine.ts';
import { createSeedState } from '../src/core/seed.ts';
import {
  analyzeIntentWithSemantics,
  extractBilingualConcepts,
  scoreHybridArtifact,
  scoreHybridIntentPair,
  SEMANTIC_THRESHOLDS,
} from '../worker/semantic.ts';

const CLASSES = ['reuse', 'pooled', 'emergent', 'none'];

function buildEvaluationCorpus() {
  const seed = createSeedState();
  // Add active open demands for the 5 cross-lingual pooling topics (representing peer intents on the network)
  const peerDemands = [
    {
      id: 'peer-browser-eval',
      title: 'Web browser agent Playwright benchmark and cost study',
      summary: 'Evaluate Playwright and Computer Use browser agents on latency, reliability, and cost per task.',
      signal: 'demand',
      privacy: 'public',
      tags: ['browser', 'benchmark', 'evaluation', 'latency'],
      offers: ['scoring-rubric'],
      needs: ['browser-eval'],
      budgetCredits: 100,
      author: 'Peer-Tokyo',
      createdAt: seed.seededAt,
      status: 'open',
    },
    {
      id: 'peer-rag-eval',
      title: '长文档 RAG 向量检索与引用召回评测',
      summary: '评测混合向量检索与重排模型在技术文档引用准确率与召回延迟上的表现。',
      signal: 'demand',
      privacy: 'public',
      tags: ['rag', 'retrieval', 'embedding', 'citation'],
      offers: ['runner-compute'],
      needs: ['rag-benchmark'],
      budgetCredits: 85,
      author: 'Peer-Shanghai',
      createdAt: seed.seededAt,
      status: 'open',
    },
    {
      id: 'peer-swe-eval',
      title: 'SWE-bench open-source coding agent code repair benchmark',
      summary: 'Measure patch pass rate, scope discipline, and token cost across open-source code repair agents.',
      signal: 'demand',
      privacy: 'public',
      tags: ['swe-bench', 'code-repair', 'benchmark', 'cost'],
      offers: ['agent-traces'],
      needs: ['patch-eval'],
      budgetCredits: 120,
      author: 'Peer-SF',
      createdAt: seed.seededAt,
      status: 'open',
    },
    {
      id: 'peer-security-eval',
      title: '开源仓库 PR 安全审计与 CVE 漏洞扫描评测',
      summary: '对比多个安全审计 Agent 在 pull request 漏洞识别准确率与误报成本上的表现。',
      signal: 'demand',
      privacy: 'public',
      tags: ['security', 'cve', 'benchmark'],
      offers: ['cve-scanner'],
      needs: ['audit-matrix'],
      budgetCredits: 90,
      author: 'Peer-Berlin',
      createdAt: seed.seededAt,
      status: 'open',
    },
    {
      id: 'peer-router-eval',
      title: 'Multi-agent semantic router and compute scheduler latency study',
      summary: 'Benchmark semantic routing and cost-aware scheduling latency under concurrent agent demand.',
      signal: 'demand',
      privacy: 'public',
      tags: ['router', 'scheduler', 'latency', 'cost'],
      offers: ['traffic-replay'],
      needs: ['router-study'],
      budgetCredits: 80,
      author: 'Peer-Shenzhen',
      createdAt: seed.seededAt,
      status: 'open',
    },
  ];
  return {
    intents: [...seed.intents, ...peerDemands],
    artifacts: seed.artifacts,
    workers: seed.workers,
  };
}

function conceptOnlyClassify(intent, corpus) {
  if (intent.signal === 'demand') {
    for (const art of corpus.artifacts) {
      const s = scoreHybridArtifact(intent, art);
      if (s.score >= SEMANTIC_THRESHOLDS.artifactReuse) return 'reuse';
    }
    const inConcepts = extractBilingualConcepts(`${intent.title} ${intent.summary}`);
    for (const c of corpus.intents) {
      if (c.signal !== 'demand') continue;
      const p = scoreHybridIntentPair(intent, c);
      if (p.similarity >= SEMANTIC_THRESHOLDS.pooledHybrid && inConcepts.size > 0) return 'pooled';
    }
  }
  return 'none';
}

function evaluate(name, cases, corpus, classifyFn) {
  const latencies = [];
  const confusion = {};
  for (const c of CLASSES) {
    confusion[c] = { tp: 0, fp: 0, fn: 0 };
  }
  let correct = 0;
  const failures = [];

  for (const item of cases) {
    const incoming = {
      id: `eval-${item.id}`,
      createdAt: new Date().toISOString(),
      status: 'open',
      author: 'Eval',
      ...item.intent,
    };
    const t0 = performance.now();
    const predicted = classifyFn(incoming, corpus);
    latencies.push(performance.now() - t0);

    if (predicted === item.expected) {
      correct += 1;
      confusion[item.expected].tp += 1;
    } else {
      confusion[item.expected].fn += 1;
      if (confusion[predicted]) confusion[predicted].fp += 1;
      failures.push({ id: item.id, expected: item.expected, predicted });
    }
  }

  const perClass = {};
  let macroF1Sum = 0;
  for (const c of CLASSES) {
    const { tp, fp, fn } = confusion[c];
    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    perClass[c] = {
      precision: Number((precision * 100).toFixed(1)),
      recall: Number((recall * 100).toFixed(1)),
      f1: Number((f1 * 100).toFixed(1)),
    };
    macroF1Sum += f1;
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;

  return {
    name,
    accuracy: Number(((correct / cases.length) * 100).toFixed(1)),
    macroF1: Number(((macroF1Sum / CLASSES.length) * 100).toFixed(1)),
    p50Ms: Number(p50.toFixed(3)),
    p95Ms: Number(p95.toFixed(3)),
    perClass,
    failures,
  };
}

const golden = JSON.parse(readFileSync(new URL('../eval/matching-golden.json', import.meta.url), 'utf8'));
const corpus = buildEvaluationCorpus();

const baseline = evaluate('Pure Jaccard Baseline (engine.ts)', golden.cases, corpus, (inc, c) =>
  analyzeIntent(inc, c.intents, c.workers).action,
);

const conceptOnly = evaluate('Semantic Concept-Only (no offer/need rules)', golden.cases, corpus, conceptOnlyClassify);

const hybrid = evaluate('Hybrid Semantic + Tag/Offer-Need (worker/semantic.ts)', golden.cases, corpus, (inc, c) =>
  analyzeIntentWithSemantics(inc, c.intents, c.artifacts, c.workers).action,
);

console.log(JSON.stringify({ totalCases: golden.cases.length, results: [baseline, conceptOnly, hybrid] }, null, 2));

if (hybrid.macroF1 < 85) {
  console.error(`Hybrid Macro-F1 (${hybrid.macroF1}%) fell below 85% acceptance threshold!`);
  process.exit(1);
}
if (hybrid.p95Ms >= 600) {
  console.error(`Hybrid p95 latency (${hybrid.p95Ms}ms) exceeded 600ms budget!`);
  process.exit(1);
}
