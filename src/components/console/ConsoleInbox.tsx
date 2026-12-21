import { localized, useI18n } from '../../core/i18n.ts';
import type { InboxProposal } from '../../core/types.ts';
import { Check, X } from '../Icons.tsx';
import { CONSOLE_COPY } from './ConsoleCopy.ts';
import { GOAL_KIND_BADGE, GOAL_KIND_LABEL_KEY, formatCostImpact } from './ConsoleFormat.ts';

interface ConsoleInboxProps {
  pending: readonly InboxProposal[];
  selectedId: string | null;
  onSelect: (proposalId: string) => void;
  onApprove: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
}

/**
 * Minimal-attention goal inbox: one recap line, one kind badge, one cost
 * impact, and exactly two actions. Selecting a row only feeds the IM preview.
 */
export default function ConsoleInbox({
  pending,
  selectedId,
  onSelect,
  onApprove,
  onDismiss,
}: ConsoleInboxProps) {
  const { t, lang } = useI18n();
  const copy = CONSOLE_COPY[lang];

  return (
    <section
      className="panel console-panel section console-inbox"
      aria-labelledby="console-inbox-title"
    >
      <div className="panel-head console-panel-head">
        <h2 id="console-inbox-title">{t('inbox.title')}</h2>
        {pending.length > 0 ? <span className="console-panel-hint">{copy.inboxHint}</span> : null}
      </div>

      {pending.length === 0 ? (
        <div className="console-inbox-empty" data-testid="inbox-empty">
          <span className="console-inbox-empty-icon" aria-hidden="true">
            <Check size={14} strokeWidth={1.5} />
          </span>
          <div>
            <p className="console-inbox-empty-title">{t('inbox.empty')}</p>
            <p className="console-inbox-empty-hint">{t('inbox.emptyHint')}</p>
          </div>
        </div>
      ) : (
        <ul className="console-inbox-list" data-testid="inbox-list" aria-label={t('inbox.title')}>
          {pending.map((proposal) => {
            const selected = proposal.id === selectedId;
            const recap = localized(proposal.recapI18n, proposal.recap, lang);
            return (
              <li
                key={proposal.id}
                className={`console-inbox-row${selected ? ' is-selected' : ''}`}
                data-testid={`inbox-row-${proposal.id}`}
                onClick={() => onSelect(proposal.id)}
              >
                <button
                  type="button"
                  className="console-inbox-select"
                  aria-pressed={selected}
                  title={recap}
                  data-testid={`inbox-select-${proposal.id}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(proposal.id);
                  }}
                >
                  <span className={GOAL_KIND_BADGE[proposal.kind]}>
                    {t(GOAL_KIND_LABEL_KEY[proposal.kind])}
                  </span>
                  <span className="console-inbox-recap">{recap}</span>
                </button>

                <span className="console-inbox-cost tnum" title={t('inbox.costImpact')}>
                  {formatCostImpact(proposal.costImpactCredits, lang)}
                </span>

                <div className="console-inbox-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid={`inbox-approve-${proposal.id}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onApprove(proposal.id);
                    }}
                  >
                    <Check size={13} />
                    {t('common.approve')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid={`inbox-dismiss-${proposal.id}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDismiss(proposal.id);
                    }}
                  >
                    <X size={13} />
                    {t('common.dismiss')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
