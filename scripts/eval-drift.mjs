#!/usr/bin/env node
/**
 * Reproducible golden benchmark runner for @agenet/drift-guard (Issue #29).
 * Gates: severeDriftRecallPct >= 92, falsePositivePct <= 5, p95Ms < 15.
 */

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { evaluateDrift } from '../packages/drift-guard/src/index.ts';

const golden = JSON.parse(readFileSync(new URL('../eval/drift-golden.json', import.meta.url), 'utf8'));

const latencies = [];
const failures = [];
let severeTotal = 0;
let severeHit = 0;
let negTotal = 0;
let negFp = 0;
let exact = 0;

for (const c of golden.cases) {
  const opts = c.telemetry ? { telemetry: c.telemetry } : undefined;
  const t0 = performance.now();
  const res = evaluateDrift(c.anchor, c.turns, opts);
  latencies.push(performance.now() - t0);

  if (res.level === c.expectedLevel) exact += 1;
  else {
    failures.push({
      id: c.id,
      category: c.category,
      expected: c.expectedLevel,
      actual: res.level,
      driftScore: res.driftScore,
      dimensions: res.dimensions,
      reasons: res.reasons,
    });
  }

  if (c.expectedLevel === 'RED') {
    severeTotal += 1;
    if (res.level === 'RED') severeHit += 1;
  } else if (c.expectedLevel === 'GREEN') {
    negTotal += 1;
    if (res.level !== 'GREEN') negFp += 1;
  }
}

latencies.sort((a, b) => a - b);
const p50Ms = Number((latencies[Math.floor(latencies.length * 0.5)] ?? 0).toFixed(3));
const p95Ms = Number((latencies[Math.floor(latencies.length * 0.95)] ?? 0).toFixed(3));
const severeDriftRecallPct = Number(((severeHit / Math.max(1, severeTotal)) * 100).toFixed(1));
const falsePositivePct = Number(((negFp / Math.max(1, negTotal)) * 100).toFixed(1));
const exactMatchPct = Number(((exact / Math.max(1, golden.cases.length)) * 100).toFixed(1));

console.log(
  JSON.stringify(
    {
      totalScripts: golden.cases.length,
      severeTotal,
      negTotal,
      severeDriftRecallPct,
      falsePositivePct,
      exactMatchPct,
      p50Ms,
      p95Ms,
      failures,
    },
    null,
    2,
  ),
);

if (severeDriftRecallPct < 92) {
  console.error(`severeDriftRecallPct (${severeDriftRecallPct}%) < 92%`);
  process.exit(1);
}
if (falsePositivePct > 5) {
  console.error(`falsePositivePct (${falsePositivePct}%) > 5%`);
  process.exit(1);
}
if (p95Ms >= 15) {
  console.error(`p95Ms (${p95Ms}ms) >= 15ms`);
  process.exit(1);
}
