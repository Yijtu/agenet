/**
 * Console-local formatting and label maps.
 *
 * All numbers rendered by the console go through these helpers so credits,
 * deltas, and balances share one locale-aware, tabular-friendly format.
 */

import type { Lang, TranslationKey } from '../../core/i18n.ts';
import type { GoalKind, LedgerEntryType, PrivacyTier } from '../../core/types.ts';

export const GOAL_KIND_BADGE: Record<GoalKind, string> = {
  pooled: 'badge badge-pooled',
  emergent: 'badge badge-emergent',
};

export const GOAL_KIND_LABEL_KEY: Record<GoalKind, TranslationKey> = {
  pooled: 'kind.pooled',
  emergent: 'kind.emergent',
};

export const PRIVACY_LABEL_KEY: Record<PrivacyTier, TranslationKey> = {
  public: 'privacy.public',
  sanitized: 'privacy.sanitized',
  private: 'privacy.private',
};

export const LEDGER_TYPE_LABEL_KEY: Record<LedgerEntryType, TranslationKey> = {
  'seed-credit': 'ledger.type.seed-credit',
  'seed-debit': 'ledger.type.seed-debit',
  'pool-reserve': 'ledger.type.pool-reserve',
  'worker-reward': 'ledger.type.worker-reward',
  'goal-approval': 'ledger.type.goal-approval',
  refund: 'ledger.type.refund',
  adjustment: 'ledger.type.adjustment',
};

function localeFor(lang: Lang): string {
  return lang === 'zh' ? 'zh-CN' : 'en-US';
}

export function formatNumber(value: number, lang: Lang): string {
  if (!Number.isFinite(value)) return '0';
  try {
    return new Intl.NumberFormat(localeFor(lang), { maximumFractionDigits: 2 }).format(value);
  } catch {
    return String(value);
  }
}

/** Signed credits with an explicit sign, e.g. `+12`, `-36`, `0`. */
export function formatSignedCredits(value: number, lang: Lang): string {
  if (!Number.isFinite(value)) return '0';
  const magnitude = formatNumber(Math.abs(value), lang);
  if (value > 0) return `+${magnitude}`;
  if (value < 0) return `-${magnitude}`;
  return '0';
}

/** Compact cost impact label, e.g. `-134 cr`. */
export function formatCostImpact(value: number, lang: Lang): string {
  return `${formatSignedCredits(value, lang)} cr`;
}

export function formatDateTime(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(localeFor(lang), {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date);
  } catch {
    return iso;
  }
}

export function formatFullDateTime(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(localeFor(lang), {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return iso;
  }
}
