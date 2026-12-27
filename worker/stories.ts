/**
 * agenet.si V2 — Read-only public Field Notes (涌现战报) aggregator.
 *
 * Strictly aggregates real D1 `public`/`sanitized` verified goals alongside
 * their linked artifacts and room drift_events. Private goals/rooms are never
 * exposed, and every free-text field passes through `sanitizeContext()`.
 */

import { sanitizeContext } from '../src/core/engine.ts';
import type {
  FieldNoteDriftPoint,
  FieldNoteStory,
  GoalKind,
  LocalizedText,
} from '../src/core/types.ts';
import type { D1Database } from './d1.ts';

interface StoryGoalRow {
  id: string;
  kind: GoalKind;
  title: string;
  title_i18n_json: string | null;
  privacy: string;
  participant_count: number;
  solo_cost_credits: number;
  split_credits: number;
  savings_pct: number;
  proof_hash: string | null;
  created_at: string;
}

interface StoryArtifactRow {
  id: string;
  goal_id: string | null;
  provenance_hash: string;
  created_at: string;
}

interface StoryRoomRow {
  id: string;
  goal_id: string | null;
}

interface StoryDriftRow {
  room_id: string | null;
  turn: number;
  alignment_score: number;
  level: string;
  recap: string;
}

const scrub = (text: string): string => sanitizeContext(text).sanitizedText.trim();

function parseLocalizedTitle(raw: string | null, fallback: string): { en: string; zh: string } {
  const cleanFallback = scrub(fallback);
  if (!raw) return { en: cleanFallback, zh: cleanFallback };
  try {
    const parsed = JSON.parse(raw) as Partial<LocalizedText>;
    return {
      en: scrub(typeof parsed.en === 'string' && parsed.en.trim() ? parsed.en : cleanFallback),
      zh: scrub(typeof parsed.zh === 'string' && parsed.zh.trim() ? parsed.zh : cleanFallback),
    };
  } catch {
    return { en: cleanFallback, zh: cleanFallback };
  }
}

function buildHeadlines(
  kind: GoalKind,
  participantCount: number,
  savingsPct: number,
  driftSeries: readonly FieldNoteDriftPoint[],
  hasArtifact: boolean,
): { en: string; zh: string } {
  const alerts = driftSeries.filter((p) => p.level === 'AMBER' || p.level === 'RED').length;
  const lastLevel = driftSeries.length > 0 ? driftSeries[driftSeries.length - 1]?.level : undefined;
  const modeEn = kind === 'emergent' ? 'co-created' : 'pooled';
  const modeZh = kind === 'emergent' ? '协同涌现' : '协同共算';
  const driftEn =
    alerts > 0
      ? `, recovering from ${alerts} drift alert${alerts === 1 ? '' : 's'}${lastLevel === 'GREEN' ? ' back to GREEN' : ''}`
      : '';
  const driftZh =
    alerts > 0
      ? `，期间触发 ${alerts} 次偏航告警${lastLevel === 'GREEN' ? '并收敛回绿灯' : ''}`
      : '';
  const artifactEn = hasArtifact ? ' with a verified 0-Token artifact' : '';
  const artifactZh = hasArtifact ? '并沉淀 0-Token 验证成果' : '';

  return {
    en: `${participantCount} agents ${modeEn} and cut cost by ${savingsPct}%${driftEn}${artifactEn}.`,
    zh: `${participantCount} 个 Agent ${modeZh}，成本压缩 ${savingsPct}%${driftZh}${artifactZh}。`,
  };
}

async function hydrateStories(db: D1Database, goals: readonly StoryGoalRow[]): Promise<FieldNoteStory[]> {
  if (goals.length === 0) return [];
  const goalIds = goals.map((g) => g.id);
  const placeholders = goalIds.map(() => '?').join(',');

  // Artifacts linked to the already-filtered public/sanitized verified goals.
  const artifactByGoal = new Map<string, StoryArtifactRow>();
  try {
    const res = await db
      .prepare(
        `SELECT id, goal_id, provenance_hash, created_at
         FROM artifacts
         WHERE goal_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .bind(...goalIds)
      .all<StoryArtifactRow>();
    for (const row of res.results) {
      if (row.goal_id && !artifactByGoal.has(row.goal_id)) artifactByGoal.set(row.goal_id, row);
    }
  } catch {
    /* Older schema without matching artifact rows */
  }

  // Rooms & drift events (strictly scoped to verified public/sanitized goals).
  const driftByGoal = new Map<string, FieldNoteDriftPoint[]>();
  try {
    const roomsRes = await db
      .prepare(`SELECT id, goal_id FROM rooms WHERE goal_id IN (${placeholders})`)
      .bind(...goalIds)
      .all<StoryRoomRow>();
    const goalByRoom = new Map<string, string>();
    for (const r of roomsRes.results) {
      if (r.goal_id) goalByRoom.set(r.id, r.goal_id);
    }
    const roomIds = [...goalByRoom.keys()];
    if (roomIds.length > 0) {
      const rPlaceholders = roomIds.map(() => '?').join(',');
      const driftRes = await db
        .prepare(
          `SELECT room_id, turn, alignment_score, level, recap
           FROM drift_events
           WHERE room_id IN (${rPlaceholders})
           ORDER BY turn ASC, created_at ASC
           LIMIT 500`,
        )
        .bind(...roomIds)
        .all<StoryDriftRow>();
      for (const d of driftRes.results) {
        const gid = d.room_id ? goalByRoom.get(d.room_id) : undefined;
        if (!gid) continue;
        const level: FieldNoteDriftPoint['level'] =
          d.level === 'RED' || d.level === 'AMBER' ? d.level : 'GREEN';
        const score = Number.isFinite(d.alignment_score) ? d.alignment_score : 0;
        const list = driftByGoal.get(gid) ?? [];
        list.push({
          turn: d.turn,
          alignmentPct: Math.round(Math.max(0, Math.min(1, score)) * 100),
          level,
          recap: scrub(d.recap),
        });
        driftByGoal.set(gid, list);
      }
    }
  } catch {
    /* Older schema without rooms or drift_events tables */
  }

  return goals.map((g) => {
    const titles = parseLocalizedTitle(g.title_i18n_json, g.title);
    const artifact = artifactByGoal.get(g.id);
    const driftSeries = driftByGoal.get(g.id) ?? [];
    const headlines = buildHeadlines(
      g.kind,
      g.participant_count,
      g.savings_pct,
      driftSeries,
      Boolean(artifact),
    );
    return {
      id: g.id,
      goalId: g.id,
      kind: g.kind === 'emergent' ? 'emergent' : 'pooled',
      title: titles.en,
      titleZh: titles.zh,
      headline: headlines.en,
      headlineZh: headlines.zh,
      participantCount: g.participant_count,
      savingsPct: g.savings_pct,
      soloCostCredits: g.solo_cost_credits,
      splitCredits: g.split_credits,
      artifactId: artifact?.id ?? null,
      provenanceHash: artifact?.provenance_hash ?? g.proof_hash ?? null,
      driftSeries,
      createdAt: artifact?.created_at ?? g.created_at,
    };
  });
}

export async function handleListStories(
  db: D1Database | undefined,
  jsonOk: (body: unknown) => Response,
): Promise<Response> {
  if (!db) return jsonOk({ ok: true, stories: [] });
  try {
    const res = await db
      .prepare(
        `SELECT id, kind, title, title_i18n_json, privacy, participant_count,
                solo_cost_credits, split_credits, savings_pct, proof_hash, created_at
         FROM goals
         WHERE status = 'verified' AND privacy IN ('public', 'sanitized')
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all<StoryGoalRow>();
    const stories = await hydrateStories(db, res.results);
    return jsonOk({ ok: true, stories });
  } catch {
    return jsonOk({ ok: true, stories: [] });
  }
}

export async function handleGetStory(
  storyId: string,
  db: D1Database | undefined,
  jsonOk: (body: unknown) => Response,
  jsonErr: (status: number, code: string, message: string) => Response,
): Promise<Response> {
  if (!db || !storyId.trim()) {
    return jsonErr(404, 'NOT_FOUND', `Story "${storyId}" not found.`);
  }
  const row = await db
    .prepare(
      `SELECT id, kind, title, title_i18n_json, privacy, participant_count,
              solo_cost_credits, split_credits, savings_pct, proof_hash, created_at
       FROM goals
       WHERE id = ? AND status = 'verified' AND privacy IN ('public', 'sanitized')
       LIMIT 1`,
    )
    .bind(storyId.trim())
    .first<StoryGoalRow>();
  if (!row) {
    return jsonErr(404, 'NOT_FOUND', `Story "${storyId}" not found.`);
  }
  const [story] = await hydrateStories(db, [row]);
  return jsonOk({ ok: true, story });
}
