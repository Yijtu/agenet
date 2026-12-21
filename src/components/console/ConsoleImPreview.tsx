import { useState } from 'react';
import { localized, useI18n } from '../../core/i18n.ts';
import type { InboxProposal } from '../../core/types.ts';
import { Check, X } from '../Icons.tsx';
import { CONSOLE_COPY, fillTemplate } from './ConsoleCopy.ts';
import { GOAL_KIND_BADGE, GOAL_KIND_LABEL_KEY, formatCostImpact } from './ConsoleFormat.ts';

type ChannelId = 'feishu' | 'telegram' | 'discord';
type ChannelLabelKey = 'channelFeishu' | 'channelTelegram' | 'channelDiscord';

const CHANNELS: readonly { id: ChannelId; labelKey: ChannelLabelKey }[] = [
  { id: 'feishu', labelKey: 'channelFeishu' },
  { id: 'telegram', labelKey: 'channelTelegram' },
  { id: 'discord', labelKey: 'channelDiscord' },
];

const CHANNEL_LABEL_KEY: Record<ChannelId, ChannelLabelKey> = {
  feishu: 'channelFeishu',
  telegram: 'channelTelegram',
  discord: 'channelDiscord',
};

/** Monochrome geometric platform marks; the adjacent label carries the name. */
function ChannelGlyph({ channel }: { channel: ChannelId }) {
  return (
    <svg
      className="console-channel-glyph"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      {channel === 'feishu' ? (
        <>
          <path d="M2.6 4.8 8 7.6l5.4-2.8" />
          <path d="M4.1 8.2 8 10.2l3.9-2" />
          <path d="M6 11 8 12.4 10 11" />
        </>
      ) : channel === 'telegram' ? (
        <>
          <path d="M14 2.6 2 7l4.7 1.7L8.4 14z" />
          <path d="M6.7 8.7 14 2.6" />
        </>
      ) : (
        <>
          <path d="M3 5.2c1.6-.8 3.3-1.2 5-1.2s3.4.4 5 1.2c.7 1.7 1 3.4 1 5.2-.6 1.3-1.5 2.3-2.6 3-.5-.6-.9-1.2-1.2-1.9H5.8c-.3.7-.7 1.3-1.2 1.9-1.1-.7-2-1.7-2.6-3 0-1.8.3-3.5 1-5.2z" />
          <circle cx="5.9" cy="8.3" r="0.7" fill="currentColor" stroke="none" />
          <circle cx="10.1" cy="8.3" r="0.7" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  );
}

interface ConsoleImPreviewProps {
  pending: readonly InboxProposal[];
  preview: InboxProposal | null;
  onSelect: (proposalId: string) => void;
  onApprove: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
}

/**
 * Live IM delivery preview: the same pending proposal arrives as one recap
 * sentence plus Approve / Dismiss in Feishu, Telegram, or Discord.
 */
export default function ConsoleImPreview({
  pending,
  preview,
  onSelect,
  onApprove,
  onDismiss,
}: ConsoleImPreviewProps) {
  const { t, lang } = useI18n();
  const copy = CONSOLE_COPY[lang];
  const [channel, setChannel] = useState<ChannelId>('feishu');
  const channelLabel = copy[CHANNEL_LABEL_KEY[channel]];

  return (
    <section
      className="panel console-panel console-im-panel"
      data-testid="im-preview"
      aria-labelledby="console-im-title"
    >
      <div className="panel-head console-panel-head console-im-head">
        <h2 id="console-im-title">{copy.imTitle}</h2>
        <span className="console-nomobile">
          <Check size={12} strokeWidth={1.5} className="console-nomobile-icon" />
          {copy.noMobileApp}
        </span>
      </div>

      <div className="console-im-body">
        <div className="console-channels" role="group" aria-label={copy.channelGroup}>
          {CHANNELS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="console-channel"
              aria-pressed={channel === entry.id}
              data-testid={`im-channel-${entry.id}`}
              onClick={() => setChannel(entry.id)}
            >
              <ChannelGlyph channel={entry.id} />
              <span>{copy[entry.labelKey]}</span>
            </button>
          ))}
        </div>

        {pending.length > 1 ? (
          <label className="console-im-pick">
            <span className="console-im-pick-label">{copy.pickProposal}</span>
            <select
              className="select console-im-select"
              value={preview?.id ?? ''}
              data-testid="im-select"
              onChange={(event) => {
                const proposalId = event.target.value;
                if (proposalId) onSelect(proposalId);
              }}
            >
              {pending.map((proposal) => (
                <option key={proposal.id} value={proposal.id}>
                  {localized(proposal.titleI18n, proposal.title, lang)}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div
          className="console-im-window"
          data-channel={channel}
          role="group"
          aria-label={fillTemplate(copy.windowAria, { channel: channelLabel })}
        >
          <div className="console-im-window-head">
            <ChannelGlyph channel={channel} />
            <span className="console-im-window-channel">{channelLabel}</span>
            <span className="console-im-window-sep" aria-hidden="true">
              ·
            </span>
            <span className="console-im-window-bot">{copy.botName}</span>
            <span className="console-im-window-time">{copy.now}</span>
          </div>

          <div className="console-im-window-body">
            {preview ? (
              <div className="console-im-bubble">
                <p className="console-im-text">
                  {localized(preview.recapI18n, preview.recap, lang)}
                </p>
                <div className="console-im-meta">
                  <span className={GOAL_KIND_BADGE[preview.kind]}>
                    {t(GOAL_KIND_LABEL_KEY[preview.kind])}
                  </span>
                  <span className="console-im-cost tnum">
                    {formatCostImpact(preview.costImpactCredits, lang)}
                  </span>
                </div>
                <div className="console-im-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="im-approve"
                    onClick={() => onApprove(preview.id)}
                  >
                    <Check size={13} />
                    {t('common.approve')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="im-dismiss"
                    onClick={() => onDismiss(preview.id)}
                  >
                    <X size={13} />
                    {t('common.dismiss')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="console-im-bubble console-im-bubble-empty">
                <p className="console-im-empty-title">{copy.emptyPreviewTitle}</p>
                <p className="console-im-empty-hint">{copy.emptyPreviewHint}</p>
                <div className="console-im-actions" aria-hidden="true">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="im-approve"
                    disabled
                  >
                    <Check size={13} />
                    {t('common.approve')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="im-dismiss"
                    disabled
                  >
                    <X size={13} />
                    {t('common.dismiss')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
