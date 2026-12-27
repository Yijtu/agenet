import { useEffect, useRef, useState } from 'react';
import ConsoleAgentControls from '../components/console/ConsoleAgentControls.tsx';
import ConsoleBoundDevices from '../components/console/ConsoleBoundDevices.tsx';
import ConsoleWebhookConfig from '../components/console/ConsoleWebhookConfig.tsx';
import DriftInstrument from '../components/console/DriftInstrument.tsx';
import { CONSOLE_COPY, fillTemplate, type ConsoleCopy } from '../components/console/ConsoleCopy.ts';
import ConsoleImPreview from '../components/console/ConsoleImPreview.tsx';
import ConsoleInbox from '../components/console/ConsoleInbox.tsx';
import ConsoleLedger from '../components/console/ConsoleLedger.tsx';
import { RotateCcw, X } from '../components/Icons.tsx';
import { localized, useI18n, type Lang } from '../core/i18n.ts';
import {
  approveProposal,
  canUndoLastInboxAction,
  dismissProposal,
  resetDemoState,
  undoLastInboxAction,
  useNetworkState,
  useSpotPrice,
} from '../core/store.ts';
import type { InboxProposal, LocalizedText } from '../core/types.ts';
import '../styles/console.css';

const TOAST_TIMEOUT_MS = 8000;

type ToastKind = 'approved' | 'dismissed' | 'undone' | 'undo-unavailable' | 'reset';

interface ToastState {
  id: number;
  kind: ToastKind;
  undoable: boolean;
  proposalId?: string;
  titleI18n?: LocalizedText;
  titleFallback?: string;
}

function nextPendingAfter(pending: readonly InboxProposal[], removedId: string): string | null {
  const index = pending.findIndex((proposal) => proposal.id === removedId);
  if (index < 0) return pending[0]?.id ?? null;
  const ordered = [...pending.slice(index + 1), ...pending.slice(0, index)];
  return ordered[0]?.id ?? null;
}

function describeToast(toast: ToastState, copy: ConsoleCopy, lang: Lang): string {
  switch (toast.kind) {
    case 'approved':
      return fillTemplate(copy.toastApproved, {
        title: localized(toast.titleI18n, toast.titleFallback ?? '', lang),
      });
    case 'dismissed':
      return fillTemplate(copy.toastDismissed, {
        title: localized(toast.titleI18n, toast.titleFallback ?? '', lang),
      });
    case 'undone':
      return copy.toastUndone;
    case 'undo-unavailable':
      return copy.toastUndoUnavailable;
    case 'reset':
      return copy.toastReset;
  }
}

export default function ConsolePage() {
  const { t, lang } = useI18n();
  const copy = CONSOLE_COPY[lang];
  const state = useNetworkState();
  const spotPrice = useSpotPrice();

  const pending = state.inbox.filter((proposal) => proposal.status === 'pending');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastCounter = useRef(0);

  const preview = pending.find((proposal) => proposal.id === selectedId) ?? pending[0] ?? null;
  const previewId = preview?.id ?? null;
  const undoAvailable = Boolean(toast && toast.undoable) && canUndoLastInboxAction();

  useEffect(() => {
    if (!toast) return;
    const handle = window.setTimeout(() => {
      setToast((current) => (current && current.id === toast.id ? null : current));
    }, TOAST_TIMEOUT_MS);
    return () => window.clearTimeout(handle);
  }, [toast]);

  function showToast(next: Omit<ToastState, 'id'>): void {
    toastCounter.current += 1;
    setToast({ ...next, id: toastCounter.current });
  }

  function handleSelect(proposalId: string): void {
    setSelectedId(proposalId);
  }

  function handleApprove(proposalId: string): void {
    const target = pending.find((proposal) => proposal.id === proposalId);
    if (!target) return;
    if (!approveProposal(proposalId)) return;
    if (previewId === proposalId) setSelectedId(nextPendingAfter(pending, proposalId));
    showToast({
      kind: 'approved',
      undoable: true,
      proposalId,
      titleI18n: target.titleI18n,
      titleFallback: target.title,
    });
  }

  function handleDismiss(proposalId: string): void {
    const target = pending.find((proposal) => proposal.id === proposalId);
    if (!target) return;
    if (!dismissProposal(proposalId)) return;
    if (previewId === proposalId) setSelectedId(nextPendingAfter(pending, proposalId));
    showToast({
      kind: 'dismissed',
      undoable: true,
      proposalId,
      titleI18n: target.titleI18n,
      titleFallback: target.title,
    });
  }

  function handleUndo(): void {
    if (!toast || !toast.undoable) return;
    const restored = undoLastInboxAction();
    if (restored) {
      if (toast.proposalId) setSelectedId(toast.proposalId);
      showToast({ kind: 'undone', undoable: false });
    } else {
      showToast({ kind: 'undo-unavailable', undoable: false });
    }
  }

  function handleReset(): void {
    resetDemoState();
    setSelectedId(null);
    showToast({ kind: 'reset', undoable: false });
  }

  return (
    <div className="page console-page">
      <header className="rack-header">
        <div>
          <p className="eyebrow">03 // HARDWARE RACK &amp; DECISION DECK</p>
          <h1 className="rack-title">
            {lang === 'zh' ? (
              <>
                一句话<span className="is-accent">审批</span>，物理级掌控算力机架
              </>
            ) : (
              <>
                One-line <em className="serif-accent is-accent">approvals</em> &amp; node rack
              </>
            )}
          </h1>
          <p className="rack-lede">{copy.lede}</p>
        </div>

        <div className="rack-telemetry">
          <div className="rack-gauge">
            <span className="mono-label">{t('common.pending')}</span>
            <strong className="rack-gauge-val tnum">
              <span className={`status-dot ${pending.length > 0 ? 'is-orange is-live' : 'is-faint'}`} />
              {pending.length}
            </strong>
          </div>
          <div className="rack-gauge">
            <span className="mono-label">{t('spot.label')}</span>
            <strong className="rack-gauge-val mono tnum">
              {spotPrice.toFixed(2)} <small>{t('spot.unit')}</small>
            </strong>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="reset-demo"
            onClick={handleReset}
          >
            <RotateCcw size={13} />
            {t('common.resetDemo')}
          </button>
        </div>
      </header>

      {/* Top Split: One-Line Decision Deck + Pocket IM Simulator */}
      <div className="rack-command-grid">
        <ConsoleInbox
          pending={pending}
          selectedId={previewId}
          onSelect={handleSelect}
          onApprove={handleApprove}
          onDismiss={handleDismiss}
        />
        <ConsoleImPreview
          pending={pending}
          preview={preview}
          onSelect={handleSelect}
          onApprove={handleApprove}
          onDismiss={handleDismiss}
        />
      </div>

      {/* Active Collaboration Rooms: Swiss Flight-Instrument Drift Trajectory */}
      <DriftInstrument />

      {/* Bound Local Agent Devices (Ed25519) & IM Approval Webhooks */}
      <ConsoleBoundDevices />
      <ConsoleWebhookConfig />

      {/* Middle: 1U Hardware Node Rack */}
      <ConsoleAgentControls />

      {/* Bottom: Swiss Bank-Tape Karma Ledger */}
      <ConsoleLedger />

      {toast ? (
        <div className="toast-region">
          <div
            className="toast console-toast"
            role="status"
            aria-live="polite"
            data-testid="console-toast"
          >
            <span className="console-toast-text">{describeToast(toast, copy, lang)}</span>
            {toast.undoable ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="toast-undo"
                title={undoAvailable ? undefined : copy.toastUndoUnavailable}
                onClick={handleUndo}
              >
                <RotateCcw size={12} />
                {t('common.undo')}
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              aria-label={t('common.close')}
              onClick={() => setToast(null)}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
