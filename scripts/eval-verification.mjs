#!/usr/bin/env node
/**
 * Golden benchmark runner for V2 Commit-Reveal Cross-Judge quality scoring.
 *
 * Imports `scoreArtifactQuality` directly from `../worker/verification.ts`.
 * Exits non-zero if fraudRecallPct < 90 or falsePositivePct > 5.
 */

import { readFileSync } from 'node:fs';
import { scoreArtifactQuality } from '../worker/verification.ts';

const golden = JSON.parse(
  readFileSync(new URL('../eval/verification-golden.json', import.meta.url), 'utf8'),
);

let positives = 0;
let frauds = 0;
let truePositives = 0;
let falsePositives = 0;
let fraudCaught = 0;
let correct = 0;
const failures = [];

for (const c of golden.cases) {
  const result = scoreArtifactQuality(c.goalTitle, c.goalTags, c.markdown);
  const ok = result.verdict === c.expected;
  if (ok) correct += 1;
  else {
    failures.push({
      id: c.id,
      category: c.category,
      expected: c.expected,
      predicted: result.verdict,
      score: result.score,
      reasons: result.reasons,
    });
  }

  if (c.expected === 'pass') {
    positives += 1;
    if (result.verdict === 'pass') truePositives += 1;
    else falsePositives += 1;
  } else {
    frauds += 1;
    if (result.verdict === 'fail') fraudCaught += 1;
  }
}

const fraudRecallPct = frauds === 0 ? 100 : Number(((fraudCaught / frauds) * 100).toFixed(1));
const falsePositivePct = positives === 0 ? 0 : Number(((falsePositives / positives) * 100).toFixed(1));
const accuracyPct = Number(((correct / golden.cases.length) * 100).toFixed(1));

console.log(
  JSON.stringify(
    {
      totalCases: golden.cases.length,
      positives,
      frauds,
      truePositives,
      fraudCaught,
      fraudRecallPct,
      falsePositivePct,
      accuracyPct,
      failures,
    },
    null,
    2,
  ),
);

if (fraudRecallPct < 90) {
  console.error(`fraudRecallPct (${fraudRecallPct}%) is below the 90% threshold!`);
  process.exit(1);
}
if (falsePositivePct > 5) {
  console.error(`falsePositivePct (${falsePositivePct}%) exceeded the 5% threshold!`);
  process.exit(1);
}
