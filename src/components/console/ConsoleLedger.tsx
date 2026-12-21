import { useMemo } from 'react';
import { localized, useI18n } from '../../core/i18n.ts';
import { useNetworkState } from '../../core/store.ts';
import { CONSOLE_COPY, fillTemplate } from './ConsoleCopy.ts';
import {
  LEDGER_TYPE_LABEL_KEY,
  formatDateTime,
  formatFullDateTime,
  formatNumber,
  formatSignedCredits,
} from './ConsoleFormat.ts';

export default function ConsoleLedger() {
  const { t, lang } = useI18n();
  const copy = CONSOLE_COPY[lang];
  const state = useNetworkState();
  const entries = state.ledger;
  const lastEntry = entries[entries.length - 1];
  const balance = lastEntry ? lastEntry.balanceAfter : 0;

  const sparkPoints = useMemo(() => {
    if (entries.length < 2) return '0,20 140,20';
    const vals = entries.map((e) => e.balanceAfter);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(1, max - min);
    return vals
      .map((v, idx) => {
        const x = (idx / (vals.length - 1)) * 140;
        const y = 30 - ((v - min) / span) * 24;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [entries]);

  return (
    <section
      className="panel console-panel console-ledger"
      aria-labelledby="console-ledger-title"
    >
      <div className="panel-head console-ledger-head">
        <div className="console-ledger-heading">
          <h2 id="console-ledger-title">{t('ledger.title')}</h2>
          <span className="console-compliance mono">
            <span className="status-dot is-green" aria-hidden="true" />
            {t('ledger.compliance')}
          </span>
        </div>
        <div className="console-ledger-meta">
          <svg
            className="ledger-spark"
            viewBox="0 0 140 34"
            aria-hidden="true"
          >
            <polyline
              fill="none"
              stroke="var(--sig-green)"
              strokeWidth="1.75"
              strokeLinejoin="round"
              points={sparkPoints}
            />
          </svg>
          <span className="console-ledger-balance">
            <span className="mono-label">{t('ledger.balance')}</span>
            <span
              className="console-ledger-balance-value tnum"
              data-testid="ledger-balance"
            >
              {formatNumber(balance, lang)}
            </span>
            <span className="console-ledger-balance-unit mono">cr</span>
          </span>
          <span className="console-ledger-count mono tnum">
            {fillTemplate(copy.ledgerEntries, { count: entries.length })}
          </span>
        </div>
      </div>

      <div className="table-wrap">
        <table className="table console-ledger-table" data-testid="ledger-table">
          <caption className="sr-only">{t('ledger.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('ledger.timestamp')}</th>
              <th scope="col">{t('ledger.type')}</th>
              <th scope="col">{t('ledger.description')}</th>
              <th scope="col">{t('ledger.counterparty')}</th>
              <th scope="col" className="num">
                {t('ledger.delta')}
              </th>
              <th scope="col" className="num">
                {t('ledger.balance')}
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const deltaTone =
                entry.deltaCredits > 0
                  ? 'is-positive'
                  : entry.deltaCredits < 0
                    ? 'is-negative'
                    : 'is-zero';
              return (
                <tr key={entry.id}>
                  <td
                    className="console-col-time mono"
                    data-label={t('ledger.timestamp')}
                    title={formatFullDateTime(entry.timestamp, lang)}
                  >
                    {formatDateTime(entry.timestamp, lang)}
                  </td>
                  <td className="console-col-type" data-label={t('ledger.type')}>
                    <span className="badge badge-neutral">
                      {t(LEDGER_TYPE_LABEL_KEY[entry.type])}
                    </span>
                  </td>
                  <td className="console-col-desc" data-label={t('ledger.description')}>
                    {localized(entry.descriptionI18n, entry.description, lang)}
                  </td>
                  <td className="console-col-party" data-label={t('ledger.counterparty')}>
                    {localized(entry.counterpartyI18n, entry.counterparty, lang)}
                  </td>
                  <td className="num console-col-delta" data-label={t('ledger.delta')}>
                    <span className={`console-delta mono tnum ${deltaTone}`}>
                      {formatSignedCredits(entry.deltaCredits, lang)}
                    </span>
                  </td>
                  <td className="num console-col-balance mono" data-label={t('ledger.balance')}>
                    <span className="tnum">{formatNumber(entry.balanceAfter, lang)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
