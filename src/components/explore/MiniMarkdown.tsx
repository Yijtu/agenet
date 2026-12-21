/**
 * Explore market — small safe Markdown renderer.
 *
 * Renders the verified-artifact deliverables as React elements (never
 * `dangerouslySetInnerHTML`). Supports headings, paragraphs, fenced code,
 * pipe tables, bullet/numbered/check lists, blockquotes, horizontal rules,
 * and inline **bold** / `code` — which is exactly the dialect used by the
 * seed artifacts.
 */

import { useMemo, type ReactNode } from 'react';
import { useI18n } from '../../core/i18n.ts';
import { Check } from '../Icons.tsx';

interface MiniMarkdownProps {
  source: string;
  className?: string;
}

type TableAlign = 'left' | 'center' | 'right';

interface MarkdownListItem {
  text: string;
  checked?: boolean;
}

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; lines: string[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'table'; header: string[]; align: TableAlign[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; items: MarkdownListItem[] }
  | { type: 'quote'; lines: string[] }
  | { type: 'rule' };

const FENCE_RE = /^\s*```\s*([\w+-]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const RULE_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const UNORDERED_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_RE = /^\s*\d+[.)]\s+(.*)$/;
const CHECKLIST_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEPARATOR_RE = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/;
const INLINE_RE = /\*\*([^*]+)\*\*|`([^`]+)`/g;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return TABLE_SEPARATOR_RE.test(line.trim());
}

function parseTableAlign(line: string): TableAlign[] {
  return splitTableRow(line).map((cell) => {
    const starts = cell.startsWith(':');
    const ends = cell.endsWith(':');
    if (starts && ends) return 'center';
    if (ends) return 'right';
    return 'left';
  });
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  const next = lines[index + 1] ?? '';
  return line.includes('|') && isTableSeparator(next);
}

function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.trim()) return true;
  if (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    RULE_RE.test(line) ||
    QUOTE_RE.test(line) ||
    UNORDERED_RE.test(line) ||
    ORDERED_RE.test(line)
  ) {
    return true;
  }
  return isTableStart(lines, index);
}

function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const language = fence[1] ?? '';
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE_CLOSE_RE.test(lines[index] ?? '')) {
        codeLines.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1; // consume the closing fence
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const rawLevel = (heading[1] ?? '#').length;
      const level = (rawLevel >= 3 ? 3 : rawLevel) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: (heading[2] ?? '').trim() });
      index += 1;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push({ type: 'rule' });
      index += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const match = QUOTE_RE.exec(lines[index] ?? '');
        if (!match) break;
        quoteLines.push((match[1] ?? '').trim());
        index += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    if (UNORDERED_RE.test(line) || ORDERED_RE.test(line)) {
      const ordered = ORDERED_RE.test(line);
      const items: MarkdownListItem[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const match = ordered ? ORDERED_RE.exec(current) : UNORDERED_RE.exec(current);
        if (!match) break;
        let text = (match[1] ?? '').trim();
        let checked: boolean | undefined;
        if (!ordered) {
          const checklist = CHECKLIST_RE.exec(text);
          if (checklist) {
            checked = (checklist[1] ?? '').toLowerCase() === 'x';
            text = (checklist[2] ?? '').trim();
          }
        }
        items.push(checked === undefined ? { text } : { text, checked });
        index += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line);
      const align = parseTableAlign(lines[index + 1] ?? '');
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (!current.trim() || !current.includes('|')) break;
        rows.push(splitTableRow(current));
        index += 1;
      }
      blocks.push({ type: 'table', header, align, rows });
      continue;
    }

    const paragraphLines: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? '';
      if (!next.trim() || startsBlock(lines, index)) break;
      paragraphLines.push(next);
      index += 1;
    }
    blocks.push({ type: 'paragraph', lines: paragraphLines });
  }

  return blocks;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = new RegExp(INLINE_RE.source, 'g');
  let cursor = 0;
  let keyIndex = 0;
  let match = pattern.exec(text);

  while (match !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    if (match[1] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b${keyIndex}`}>{match[1]}</strong>);
    } else if (match[2] !== undefined) {
      nodes.push(
        <code key={`${keyPrefix}-c${keyIndex}`} className="explore-md-inline-code">
          {match[2]}
        </code>,
      );
    }
    keyIndex += 1;
    cursor = match.index + match[0].length;
    match = pattern.exec(text);
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

interface CheckLabels {
  done: string;
  open: string;
}

function renderBlock(block: MarkdownBlock, index: number, labels: CheckLabels): ReactNode {
  const key = `explore-md-block-${index}`;

  switch (block.type) {
    case 'heading': {
      const content = renderInline(block.text, `${key}-h`);
      if (block.level === 1) {
        return (
          <h1 key={key} className="explore-md-h1">
            {content}
          </h1>
        );
      }
      if (block.level === 2) {
        return (
          <h2 key={key} className="explore-md-h2">
            {content}
          </h2>
        );
      }
      return (
        <h3 key={key} className="explore-md-h3">
          {content}
        </h3>
      );
    }

    case 'paragraph': {
      const children: ReactNode[] = [];
      block.lines.forEach((line, lineIndex) => {
        if (lineIndex > 0) children.push(<br key={`${key}-br-${lineIndex}`} />);
        children.push(...renderInline(line, `${key}-l${lineIndex}`));
      });
      return (
        <p key={key} className="explore-md-p">
          {children}
        </p>
      );
    }

    case 'code':
      return (
        <div key={key} className="explore-md-codeblock">
          {block.language ? (
            <div className="explore-md-codebar">
              <span>{block.language}</span>
            </div>
          ) : null}
          <pre className="explore-md-pre">
            <code>{block.code}</code>
          </pre>
        </div>
      );

    case 'table':
      return (
        <div key={key} className="explore-md-tablewrap">
          <table className="explore-md-table">
            <thead>
              <tr>
                {block.header.map((cell, cellIndex) => (
                  <th
                    key={`${key}-th-${cellIndex}`}
                    scope="col"
                    className={`is-${block.align[cellIndex] ?? 'left'}`}
                  >
                    {renderInline(cell, `${key}-th-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${key}-tr-${rowIndex}`}>
                  {block.header.map((_, cellIndex) => {
                    const align = block.align[cellIndex] ?? 'left';
                    return (
                      <td
                        key={`${key}-td-${rowIndex}-${cellIndex}`}
                        className={`is-${align}`}
                      >
                        {renderInline(row[cellIndex] ?? '', `${key}-td-${rowIndex}-${cellIndex}`)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case 'list': {
      const items = block.items.map((item, itemIndex) => {
        const itemKey = `${key}-li-${itemIndex}`;
        const isCheck = item.checked !== undefined;
        return (
          <li key={itemKey} className={isCheck ? 'explore-md-check-item' : undefined}>
            {isCheck ? (
              <span
                className={`explore-md-checkbox${item.checked ? ' is-checked' : ''}`}
                role="img"
                aria-label={item.checked ? labels.done : labels.open}
              >
                {item.checked ? (
                  <Check size={10} strokeWidth={2} aria-hidden="true" />
                ) : null}
              </span>
            ) : null}
            <span>{renderInline(item.text, itemKey)}</span>
          </li>
        );
      });
      return block.ordered ? (
        <ol key={key} className="explore-md-list is-ordered">
          {items}
        </ol>
      ) : (
        <ul key={key} className="explore-md-list">
          {items}
        </ul>
      );
    }

    case 'quote': {
      const children: ReactNode[] = [];
      block.lines.forEach((line, lineIndex) => {
        if (lineIndex > 0) children.push(<br key={`${key}-qbr-${lineIndex}`} />);
        children.push(...renderInline(line, `${key}-ql${lineIndex}`));
      });
      return (
        <blockquote key={key} className="explore-md-quote">
          {children}
        </blockquote>
      );
    }

    case 'rule':
      return <hr key={key} className="explore-md-rule" />;

    default:
      return null;
  }
}

/** Render a Markdown string as safe, structured React content. */
export default function MiniMarkdown({ source, className }: MiniMarkdownProps) {
  const { lang } = useI18n();
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  const labels: CheckLabels =
    lang === 'zh' ? { done: '已完成', open: '未完成' } : { done: 'Done', open: 'Not done' };

  return (
    <div className={className ? `explore-md ${className}` : 'explore-md'}>
      {blocks.map((block, index) => renderBlock(block, index, labels))}
    </div>
  );
}
