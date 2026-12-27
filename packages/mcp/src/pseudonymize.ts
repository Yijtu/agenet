/**
 * Local reversible entity pseudonymization engine for @agenet/mcp (V2).
 *
 * Hard invariant: `sanitizeContext()` always runs FIRST so API keys, Bearer tokens,
 * `.env` secrets, provider tokens, emails, IPs, and user paths are irreversibly
 * redacted and never enter the local alias map.
 */

import { makeId, sanitizeContext } from '../../../src/core/engine.ts';

export type PseudonymCategory = 'Entity' | 'Repo' | 'Service' | 'Table' | 'Path';

export interface PseudonymAuditSummary {
  sessionId: string;
  totalAliases: number;
  byCategory: Record<string, number>;
  irreversibleRedactions: number;
}

const ALIAS_PREFIX_RE = /^(?:Entity|Repo|Service|Table|Path)_\d+$/;
const TABLE_ENTITY_RE = /^(?:tbl_[A-Za-z0-9_]+|[A-Za-z][A-Za-z0-9_]*_(?:table|tbl))$/i;
const WORD_ENTITY_RE = /^[A-Za-z0-9_]+$/;

const INTERNAL_HOST_RE = /\b(?:[A-Za-z0-9-]+\.)+(?:internal|local|corp|lan)(?::\d{1,5})?\b/gi;
const PATH_PREFIX_RE =
  /(?<![A-Za-z0-9_:])(?:\/(?:opt|srv|var|etc|workspace|workspaces|mnt|Volumes|Projects|repos|data)\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*|~\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*)/g;
const REPO_RE =
  /(?<![:/A-Za-z0-9._-])([A-Za-z][A-Za-z0-9_-]{1,38})\/([A-Za-z0-9][A-Za-z0-9._-]{1,63})(?![/A-Za-z0-9._-])/g;
const TABLE_RE = /\b(?:tbl_[A-Za-z0-9_]+|[A-Za-z][A-Za-z0-9_]*_(?:table|tbl))\b/gi;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class PseudonymSession {
  readonly sessionId: string;
  private readonly originalToAlias = new Map<string, string>();
  private readonly aliasToOriginal = new Map<string, string>();
  private readonly byCategory: Record<string, number> = {};
  private irreversibleRedactions = 0;

  constructor(sessionId?: string) {
    this.sessionId = sessionId && sessionId.trim() ? sessionId.trim() : makeId('pseudo');
  }

  private allocate(category: PseudonymCategory, original: string): string {
    const existing = this.originalToAlias.get(original);
    if (existing) return existing;
    const next = (this.byCategory[category] ?? 0) + 1;
    this.byCategory[category] = next;
    const alias = `${category}_${String(next).padStart(2, '0')}`;
    this.originalToAlias.set(original, alias);
    this.aliasToOriginal.set(alias, original);
    return alias;
  }

  pseudonymize(text: string, customEntities?: string[]): string {
    if (!text) return '';

    // 1. Hard Privacy Firewall first: secrets are irreversibly redacted and never aliased.
    const san = sanitizeContext(text);
    this.irreversibleRedactions += san.redactions.length;
    let out = san.sanitizedText;

    // 2. Custom entities (single-pass, longest-first; protect [REDACTED:*] placeholders).
    if (customEntities && customEntities.length > 0) {
      const cleaned = [...new Set(customEntities.map((e) => e.trim()).filter((e) => e && !e.startsWith('[REDACTED:')))]
        .sort((a, b) => b.length - a.length);
      if (cleaned.length > 0) {
        const branches = cleaned.map((entity) => {
          const escaped = escapeRegex(entity);
          return WORD_ENTITY_RE.test(entity) ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])` : escaped;
        });
        const pattern = new RegExp(`(\\[REDACTED:[A-Z_]+\\])|(?:${branches.join('|')})`, 'g');
        out = out.replace(pattern, (match, redacted: string | undefined) => {
          if (redacted) return match;
          const category: PseudonymCategory = TABLE_ENTITY_RE.test(match) ? 'Table' : 'Entity';
          return this.allocate(category, match);
        });
      }
    }

    // 3. Remaining internal hosts/domains (*.internal, *.local, *.corp, *.lan).
    out = out.replace(INTERNAL_HOST_RE, (match) => this.allocate('Service', match));

    // 4. Remaining local path prefixes (preserve trailing punctuation).
    out = out.replace(PATH_PREFIX_RE, (match) => {
      const clean = match.replace(/[.,;!?]+$/, '');
      return `${this.allocate('Path', clean)}${match.slice(clean.length)}`;
    });

    // 5. Repo-like identifiers (owner/repo), excluding previously emitted aliases.
    out = out.replace(REPO_RE, (match, owner: string) => {
      if (ALIAS_PREFIX_RE.test(owner)) return match;
      return this.allocate('Repo', match);
    });

    // 6. Table / schema identifiers (tbl_* or *_table / *_tbl).
    out = out.replace(TABLE_RE, (match) => this.allocate('Table', match));

    return out;
  }

  restore(text: string): string {
    if (!text || this.aliasToOriginal.size === 0) return text;
    const aliases = [...this.aliasToOriginal.keys()].sort((a, b) => b.length - a.length);
    const pattern = new RegExp(`(?<![A-Za-z0-9_])(?:${aliases.map(escapeRegex).join('|')})(?![A-Za-z0-9_])`, 'g');
    return text.replace(pattern, (match) => this.aliasToOriginal.get(match) ?? match);
  }

  auditSummary(): PseudonymAuditSummary {
    return {
      sessionId: this.sessionId,
      totalAliases: this.aliasToOriginal.size,
      byCategory: { ...this.byCategory },
      irreversibleRedactions: this.irreversibleRedactions,
    };
  }
}

const sessions = new Map<string, PseudonymSession>();

export function getOrCreateSession(id?: string): PseudonymSession {
  const key = id && id.trim() ? id.trim() : '';
  if (key) {
    const existing = sessions.get(key);
    if (existing) return existing;
  }
  const created = new PseudonymSession(key || undefined);
  sessions.set(created.sessionId, created);
  return created;
}
