/**
 * Explore market — verified artifact reader.
 *
 * A right-side dialog portaled to `document.body` (so no ancestor can clip or
 * blur it). It locks body scroll, focuses the close button, traps Tab, closes
 * on Escape or a scrim press, and restores focus to the opener on close.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { localized, useI18n } from '../../core/i18n.ts';
import type { Artifact } from '../../core/types.ts';
import { Check, Copy, X } from '../Icons.tsx';
import { copyToClipboard } from './clipboard.ts';
import { ARTIFACT_KIND_KEYS, COPY, VERIFICATION_KEYS, formatDate } from './copy.ts';
import MiniMarkdown from './MiniMarkdown.tsx';

interface ArtifactDrawerProps {
  artifact: Artifact;
  onClose: () => void;
}

export default function ArtifactDrawer({ artifact, onClose }: ArtifactDrawerProps) {
  const { lang, t } = useI18n();
  const copy = COPY[lang];
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);

  const title = localized(artifact.titleI18n, artifact.title, lang);
  const summary = localized(artifact.summaryI18n, artifact.summary, lang);
  const markdown =
    lang === 'zh' && artifact.markdownZh && artifact.markdownZh.length > 0
      ? artifact.markdownZh
      : artifact.markdown;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;

      const focusable = dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      const active = document.activeElement;
      const inside = active instanceof Node && dialog.contains(active);
      if (event.shiftKey) {
        if (active === first || !inside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !inside) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [onClose]);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );

  function handleScrimMouseDown(event: ReactMouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) onClose();
  }

  async function handleCopy(): Promise<void> {
    const ok = await copyToClipboard(markdown);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => {
      copyTimer.current = null;
      setCopied(false);
    }, 2000);
  }

  return createPortal(
    <div className="explore-drawer-scrim" onMouseDown={handleScrimMouseDown}>
      <div
        className="explore-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="artifact-drawer"
        ref={dialogRef}
      >
        <header className="explore-drawer-head">
          <div className="explore-drawer-heading">
            <div className="explore-artifact-badges">
              <span className="badge">{t(ARTIFACT_KIND_KEYS[artifact.kind])}</span>
              {artifact.verification.map((method) => (
                <span key={method} className="badge badge-green">
                  <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                  {t(VERIFICATION_KEYS[method])}
                </span>
              ))}
            </div>
            <h2 id={titleId} className="explore-drawer-title">
              {title}
            </h2>
            <p className="explore-drawer-summary">{summary}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="explore-icon-btn"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </header>

        <div className="explore-drawer-body">
          <dl className="explore-meta-grid">
            <div className="explore-meta-cell">
              <dt className="mono-label">{copy.workerLabel}</dt>
              <dd>{artifact.workerName ?? copy.unattributed}</dd>
            </div>
            <div className="explore-meta-cell">
              <dt className="mono-label">{copy.dateLabel}</dt>
              <dd className="tnum">
                <time dateTime={artifact.createdAt}>{formatDate(artifact.createdAt, lang)}</time>
              </dd>
            </div>
            <div className="explore-meta-cell explore-meta-wide">
              <dt className="mono-label">{copy.provenanceLabel}</dt>
              <dd>
                <code className="explore-hash-full">{artifact.provenanceHash}</code>
              </dd>
            </div>
            {artifact.tags.length > 0 ? (
              <div className="explore-meta-cell explore-meta-wide">
                <dt className="mono-label">{copy.tagsLabel}</dt>
                <dd>
                  <ul className="explore-tag-list">
                    {artifact.tags.map((tag) => (
                      <li key={tag} className="explore-tag">
                        #{tag}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </dl>

          <div className="explore-drawer-doc">
            <p className="mono-label explore-drawer-doc-label">{copy.deliverableLabel}</p>
            <MiniMarkdown source={markdown} />
          </div>
        </div>

        <footer className="explore-drawer-foot">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            {t('common.close')}
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {copied ? t('action.copiedMarkdown') : ''}
          </span>
          <button
            type="button"
            className={`btn btn-sm explore-copy-btn${copied ? ' is-copied' : ''}`}
            data-testid="artifact-copy"
            onClick={() => {
              void handleCopy();
            }}
          >
            {copied ? (
              <Check size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Copy size={13} strokeWidth={1.5} aria-hidden="true" />
            )}
            {copied ? t('action.copiedMarkdown') : t('action.copyMarkdown')}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
