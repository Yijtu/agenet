/**
 * agenet.si — syntax-highlighted code well for /docs.
 *
 * Lightweight zero-dependency React tokenizer for JSON, Markdown/YAML, Shell,
 * and TypeScript snippets using Swiss editorial ink tones.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../core/i18n.ts';
import { Check, Copy } from '../Icons.tsx';

const UI = {
  zh: {
    copy: '复制',
    copied: '已复制',
    failed: '复制失败',
    copyAria: '复制代码：{label}',
    copiedLive: '已复制 {label}',
    failedLive: '复制 {label} 失败',
    codeAria: '代码示例：{label}',
  },
  en: {
    copy: 'Copy',
    copied: 'Copied',
    failed: 'Copy failed',
    copyAria: 'Copy code: {label}',
    copiedLive: 'Copied {label}',
    failedLive: 'Could not copy {label}',
    codeAria: 'Code sample: {label}',
  },
} as const;

type CopyState = 'idle' | 'copied' | 'failed';
const COPY_FEEDBACK_MS = 2000;

function withLabel(template: string, label: string): string {
  return template.replace('{label}', label);
}

async function copyPlainText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      /* fallback */
    }
  }
  return copyWithTextarea(text);
}

function copyWithTextarea(text: string): boolean {
  if (typeof document === 'undefined') return false;
  let textarea: HTMLTextAreaElement | null = null;
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.readOnly = true;
    textarea.setAttribute('aria-hidden', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
    textarea.remove();
    textarea = null;
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    return copied;
  } catch {
    if (textarea?.parentNode) textarea.parentNode.removeChild(textarea);
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    return false;
  }
}

const TOKEN_RE =
  /(#[^\n]*$|(?<!:)\/\/[^\n]*$)|("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b(?:interface|type|export|const|let|true|false|null|string|number|boolean|npx|curl|POST|GET)\b)|(--[a-zA-Z0-9-]+|\b\d+(?:\.\d+)?\b)/gm;

function highlightLine(line: string, lineIndex: number): ReactNode {
  if (line === '---' || line.startsWith('# ') || line.startsWith('## ')) {
    return (
      <span key={lineIndex} className="tok-heading">
        {line}
      </span>
    );
  }
  const yamlMatch = line.match(/^([a-zA-Z0-9_-]+)(:)(.*)$/);
  if (yamlMatch && !line.trimStart().startsWith('"') && !line.includes('http')) {
    return (
      <span key={lineIndex}>
        <span className="tok-key">{yamlMatch[1]}</span>
        <span className="tok-punct">{yamlMatch[2]}</span>
        <span className="tok-str">{yamlMatch[3]}</span>
      </span>
    );
  }

  const nodes: ReactNode[] = [];
  let last = 0;
  let part = 0;
  for (const match of line.matchAll(TOKEN_RE)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(line.slice(last, start));
    const [full, comment, key, str, kw, flagOrNum] = match;
    const cls = comment
      ? 'tok-comment'
      : key
        ? 'tok-key'
        : str
          ? 'tok-str'
          : kw
            ? 'tok-kw'
            : flagOrNum
              ? 'tok-num'
              : '';
    nodes.push(
      cls ? (
        <span key={`${lineIndex}-${part++}`} className={cls}>
          {full}
        </span>
      ) : (
        full
      ),
    );
    last = start + full.length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return <span key={lineIndex}>{nodes}</span>;
}

interface DocsCodeBlockProps {
  label: string;
  code: string;
  copyTestId: string;
}

export default function DocsCodeBlock({ label, code, copyTestId }: DocsCodeBlockProps) {
  const { lang } = useI18n();
  const ui = UI[lang];
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const highlighted = useMemo(() => {
    const lines = code.split('\n');
    return lines.map((line, index) => (
      <span key={index}>
        {highlightLine(line, index)}
        {index < lines.length - 1 ? '\n' : ''}
      </span>
    ));
  }, [code]);

  async function handleCopy(): Promise<void> {
    const ok = await copyPlainText(code);
    setState(ok ? 'copied' : 'failed');
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), COPY_FEEDBACK_MS);
  }

  const buttonLabel =
    state === 'copied' ? ui.copied : state === 'failed' ? ui.failed : ui.copy;
  const liveMessage =
    state === 'copied'
      ? withLabel(ui.copiedLive, label)
      : state === 'failed'
        ? withLabel(ui.failedLive, label)
        : '';

  return (
    <div className="docs-code" data-code-label={label}>
      <div className="docs-code-head">
        <span className="docs-code-label">{label}</span>
        <button
          type="button"
          className={`btn btn-sm docs-copy-btn${state === 'copied' ? ' is-copied' : ''}${
            state === 'failed' ? ' is-failed' : ''
          }`}
          data-testid={copyTestId}
          aria-label={withLabel(ui.copyAria, label)}
          onClick={() => {
            void handleCopy();
          }}
        >
          {state === 'copied' ? <Check size={13} /> : <Copy size={13} />}
          <span>{buttonLabel}</span>
        </button>
      </div>
      <pre className="docs-code-pre" tabIndex={0} aria-label={withLabel(ui.codeAria, label)}>
        <code>{highlighted}</code>
      </pre>
      <span className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </span>
    </div>
  );
}
