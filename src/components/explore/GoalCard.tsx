import { useId } from 'react';
import { localized, useI18n } from '../../core/i18n.ts';
import type { GoalStatus, Intent, SynthesizedGoal, WorkerNode } from '../../core/types.ts';
import { Check, Play, Plus } from '../Icons.tsx';
import {
  COPY,
  GOAL_KIND_KEYS,
  GOAL_STATUS_KEYS,
  PRIVACY_KEYS,
  VERIFICATION_KEYS,
  formatCredits,
  formatDate,
} from './copy.ts';

interface GoalCardProps {
  goal: SynthesizedGoal;
  intents: readonly Intent[];
  workers: readonly WorkerNode[];
  joined: boolean;
  onJoin: (goalId: string) => void;
  onDispatch: (goalId: string) => void;
}

const STATUS_DOT: Record<GoalStatus, string> = {
  open: 'is-orange',
  proposed: 'is-amber',
  running: 'is-blue',
  verified: 'is-green',
  dismissed: 'is-faint',
};

/**
 * Exchange Boarding-Pass Ticket for an active pooled/emergent goal.
 * Three physical chambers separated by perforated notches:
 * [Left Stub: Kind + Seat Dots] | [Center: Thesis + Source Chain] | [Right: Split Economics + Triggers]
 */
export default function GoalCard({
  goal,
  intents,
  workers,
  joined,
  onJoin,
  onDispatch,
}: GoalCardProps) {
  const { lang, t } = useI18n();
  const copy = COPY[lang];
  const titleId = useId();

  const isOpen = goal.status === 'open' || goal.status === 'proposed';
  const isRunning = goal.status === 'running';
  const isVerified = goal.status === 'verified';
  const title = localized(goal.titleI18n, goal.title, lang);
  const summary = localized(goal.summaryI18n, goal.summary, lang);
  const worker = goal.workerId
    ? workers.find((candidate) => candidate.id === goal.workerId)
    : undefined;
  const kindClass = goal.kind === 'pooled' ? 'badge-pooled' : 'badge-emergent';

  const sources = goal.sourceIntentIds.map((id) => {
    const intent = intents.find((candidate) => candidate.id === id);
    return {
      id,
      title: intent ? localized(intent.titleI18n, intent.title, lang) : null,
    };
  });

  const workerName = worker
    ? worker.name
    : isRunning
      ? copy.workerPending
      : isVerified
        ? copy.workerMissing
        : null;

  const showJoin = joined || (isOpen && goal.privacy !== 'private');
  const joinDisabled = joined || !isOpen;
  const totalSlots = Math.max(4, goal.participantCount + 1);
  const ratioPct =
    goal.soloCostCredits > 0
      ? Math.max(12, Math.min(100, Math.round((goal.splitCredits / goal.soloCostCredits) * 100)))
      : 45;

  return (
    <article
      className="ticket"
      data-kind={goal.kind}
      data-testid={`goal-card-${goal.id}`}
      aria-labelledby={titleId}
    >
      {/* Left Ticket Stub */}
      <div className="ticket-stub">
        <div className="ticket-stub-top">
          <span className={`badge ${kindClass}`}>{t(GOAL_KIND_KEYS[goal.kind])}</span>
          <span className="badge badge-neutral">{t(PRIVACY_KEYS[goal.privacy])}</span>
        </div>

        <div className="ticket-seats" data-testid={`goal-participants-${goal.id}`}>
          <span className="mono-label">
            {lang === 'zh' ? '席位占用' : 'SEATS'} · {goal.participantCount}/{totalSlots}
          </span>
          <div className="ticket-seat-dots" aria-hidden="true">
            {Array.from({ length: totalSlots }).map((_, idx) => (
              <span
                key={idx}
                className={`seat-dot${idx < goal.participantCount ? ' is-filled' : ''}`}
              />
            ))}
          </div>
        </div>

        <div className="ticket-stub-foot mono tnum">
          <span className="ticket-status">
            <span className={`status-dot ${STATUS_DOT[goal.status]}`} aria-hidden="true" />
            {t(GOAL_STATUS_KEYS[goal.status])}
          </span>
          <time dateTime={goal.createdAt}>{formatDate(goal.createdAt, lang)}</time>
        </div>
      </div>

      {/* Center Thesis Chamber */}
      <div className="ticket-main">
        <h3 id={titleId} className="ticket-title">
          {title}
        </h3>
        <p className="ticket-summary">{summary}</p>

        <div className="ticket-chain">
          <span className="mono-label">{copy.sourceIntents}</span>
          <div className="ticket-sources">
            {sources.map((s) => (
              <span key={s.id} className="ticket-source-chip">
                {s.title ?? s.id}
              </span>
            ))}
          </div>
        </div>

        <div className="ticket-meta-row">
          <span className="ticket-proof mono">
            <Check size={12} strokeWidth={1.75} aria-hidden="true" />
            {t(VERIFICATION_KEYS[goal.verification])}
          </span>
          {workerName ? (
            <span className="ticket-worker mono">
              {copy.workerLabel}: <strong>{workerName}</strong>
            </span>
          ) : null}
        </div>
      </div>

      {/* Right Settlement Chamber */}
      <div className="ticket-settle">
        <div className="ticket-price-block" data-testid={`goal-split-${goal.id}`}>
          <div className="ticket-price-top">
            <span className="ticket-price tnum">
              {formatCredits(goal.splitCredits, lang)}
              <small className="mono">{copy.unit}</small>
            </span>
            <span className="ticket-save mono tnum">-{Math.round(goal.savingsPct)}%</span>
          </div>
          <div className="ticket-solo mono tnum">
            {copy.metricSolo} <del>{formatCredits(goal.soloCostCredits, lang)} cr</del>
          </div>
          <div className="ticket-bar" aria-hidden="true">
            <span className="ticket-bar-fill" style={{ width: `${ratioPct}%` }} />
          </div>
        </div>

        <div className="ticket-actions">
          {showJoin ? (
            <button
              type="button"
              className={`btn btn-sm ${joined ? '' : 'btn-primary'} ticket-btn`}
              data-kind={goal.kind}
              data-testid={`goal-join-${goal.id}`}
              disabled={joinDisabled}
              onClick={() => onJoin(goal.id)}
            >
              {joined ? <Check size={13} /> : <Plus size={13} />}
              {joined ? t('action.joined') : t('action.joinPool')}
            </button>
          ) : null}

          {goal.privacy !== 'private' ? (
            <button
              type="button"
              className="btn btn-sm ticket-btn"
              data-testid={`goal-dispatch-${goal.id}`}
              disabled={isRunning || isVerified}
              aria-busy={isRunning || undefined}
              onClick={() => onDispatch(goal.id)}
            >
              {isVerified ? (
                <Check size={13} />
              ) : isRunning ? (
                <span className="status-dot is-blue is-live" aria-hidden="true" />
              ) : (
                <Play size={12} />
              )}
              {isVerified
                ? t(GOAL_STATUS_KEYS.verified)
                : isRunning
                  ? copy.statusRunning
                  : t('action.dispatch')}
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
