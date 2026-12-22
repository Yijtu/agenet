import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { TranslationKey } from '../core/i18n.ts';
import { useI18n } from '../core/i18n.ts';
import { navigate, type RoutePath } from '../core/router.ts';
import { useTheme } from '../core/theme.ts';
import {
  Activity,
  ArrowUpRight,
  Book,
  Check,
  Copy,
  Globe,
  Grid,
  Inbox,
  Moon,
  Plus,
  Search,
  Shield,
  Sun,
  type IconProps,
} from './Icons.tsx';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

type PresetId = 'pooling' | 'emergent' | 'private';
type GroupId = 'routes' | 'presets' | 'actions';

interface CommandItem {
  id: string;
  group: GroupId;
  label: string;
  hint: string;
  title?: string;
  keywords: string;
  icon: ComponentType<IconProps>;
  copied?: boolean;
  run: () => void | Promise<void>;
}

const CLI_COMMAND = 'npx agenet connect';

const GROUPS: readonly { id: GroupId; labelKey: TranslationKey }[] = [
  { id: 'routes', labelKey: 'command.group.routes' },
  { id: 'presets', labelKey: 'command.group.presets' },
  { id: 'actions', labelKey: 'command.group.actions' },
];

async function copyText(text: string): Promise<boolean> {
  try {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    /* permission denied: fall through to the textarea fallback */
  }
  try {
    if (typeof document === 'undefined') return false;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Ctrl/Cmd+K command palette: route jumps, the three composer presets, theme
 * and language toggles, and copy-CLI. Plain surface + hairline border, plain
 * 30% scrim, no blur. Keyboard: ↑/↓ select, Enter runs, Esc closes.
 */
export default function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const { t, lang, toggleLang } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const rawId = useId();
  const baseId = rawId.replace(/:/g, '');
  const listId = `${baseId}-list`;
  const optionId = (itemId: string): string => `${baseId}-option-${itemId}`;

  /* Focus the input on open, reset state, and restore focus on close. */
  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setQuery('');
    setActiveIndex(0);
    setCopied(false);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      previousFocusRef.current?.focus();
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return undefined;
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, query, lang]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  function go(path: RoutePath): void {
    navigate(path);
    onClose();
  }

  function runPreset(preset: PresetId): void {
    navigate('/');
    onClose();
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('agenet:compose', { detail: { preset } }));
    }, 120);
  }

  async function copyCli(): Promise<void> {
    const ok = await copyText(CLI_COMMAND);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1600);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }

  const items: CommandItem[] = [
    {
      id: 'route-pulse',
      group: 'routes',
      label: t('command.routes.pulse'),
      hint: '/',
      keywords: 'pulse control tower home start live topology 脉冲 控制塔 首页 总览 拓扑',
      icon: Activity,
      run: () => go('/'),
    },
    {
      id: 'route-explore',
      group: 'routes',
      label: t('command.routes.explore'),
      hint: '/explore',
      keywords: 'explore pooling market goals artifacts 探索 共算市场 协同共算 目标 成果',
      icon: Grid,
      run: () => go('/explore'),
    },
    {
      id: 'route-console',
      group: 'routes',
      label: t('command.routes.console'),
      hint: '/console',
      keywords: 'console inbox ledger workers privacy karma 控制台 收件箱 账本 节点 隐私',
      icon: Inbox,
      run: () => go('/console'),
    },
    {
      id: 'route-docs',
      group: 'routes',
      label: t('command.routes.docs'),
      hint: '/docs',
      keywords: 'docs documentation skill mcp cli api schema compliance 文档 规范 接入',
      icon: Book,
      run: () => go('/docs'),
    },
    {
      id: 'preset-pooling',
      group: 'presets',
      label: t('command.presets.pooling'),
      hint: 'DEMAND',
      title: t('command.presets.poolingHint'),
      keywords: 'pooling pool duplicate demand test preset 共算 协同 同质 需求 测试 预设',
      icon: Plus,
      run: () => runPreset('pooling'),
    },
    {
      id: 'preset-emergent',
      group: 'presets',
      label: t('command.presets.emergent'),
      hint: 'SUPPLY',
      title: t('command.presets.emergentHint'),
      keywords: 'emergent supply complementary offer need test preset 涌现 互补 供给 需求 测试 预设',
      icon: ArrowUpRight,
      run: () => runPreset('emergent'),
    },
    {
      id: 'preset-private',
      group: 'presets',
      label: t('command.presets.private'),
      hint: 'PRIVATE',
      title: t('command.presets.privateHint'),
      keywords: 'private redaction firewall secret sanitize test preset 私有 脱敏 隐私 防火墙 测试 预设',
      icon: Shield,
      run: () => runPreset('private'),
    },
    {
      id: 'toggle-theme',
      group: 'actions',
      label: t('command.toggleTheme'),
      hint: theme === 'dark' ? t('theme.light') : t('theme.dark'),
      title: t('command.toggleThemeHint'),
      keywords: 'theme light dark appearance toggle 主题 浅色 深色 外观 切换',
      icon: theme === 'dark' ? Sun : Moon,
      run: () => toggleTheme(),
    },
    {
      id: 'toggle-language',
      group: 'actions',
      label: t('command.toggleLanguage'),
      hint: lang === 'zh' ? 'EN' : 'ZH',
      title: t('command.toggleLanguageHint'),
      keywords: 'language english chinese lang switch 语言 中文 英文 切换',
      icon: Globe,
      run: () => toggleLang(),
    },
    {
      id: 'copy-cli',
      group: 'actions',
      label: t('command.copyCli'),
      hint: copied ? t('command.copied') : CLI_COMMAND,
      title: t('command.copyCliHint'),
      keywords: 'copy cli command clipboard npx connect terminal 复制 命令 终端 连接',
      icon: copied ? Check : Copy,
      copied,
      run: copyCli,
    },
  ];

  const normalizedQuery = query.trim().toLowerCase();
  const filteredItems = items.filter((item) => {
    if (!normalizedQuery) return true;
    const haystack = `${item.label} ${item.hint} ${item.title ?? ''} ${item.keywords}`.toLowerCase();
    return normalizedQuery.split(/\s+/).every((term) => haystack.includes(term));
  });
  const indexById = new Map(filteredItems.map((item, index) => [item.id, index]));
  const filteredGroups = GROUPS.map((group) => ({
    id: group.id,
    label: t(group.labelKey),
    items: filteredItems.filter((item) => item.group === group.id),
  })).filter((group) => group.items.length > 0);
  const safeActiveIndex =
    filteredItems.length === 0 ? -1 : Math.min(activeIndex, filteredItems.length - 1);
  const activeItem = safeActiveIndex >= 0 ? filteredItems[safeActiveIndex] : undefined;

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    const count = filteredItems.length;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (count > 0) setActiveIndex((index) => (index + 1) % count);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (count > 0) setActiveIndex((index) => (index - 1 + count) % count);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeItem) void activeItem.run();
    }
  }

  if (!open) return null;

  return (
    <div
      className="command-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="command-panel" role="dialog" aria-modal="true" aria-label={t('command.title')}>
        <div className="command-search">
          <Search size={15} className="command-search-icon" />
          <input
            ref={inputRef}
            className="command-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? optionId(activeItem.id) : undefined}
            aria-label={t('command.searchLabel')}
            placeholder={t('command.placeholder')}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          <span className="command-esc" aria-hidden="true">
            ESC
          </span>
        </div>

        <div
          ref={listRef}
          className="command-list"
          id={listId}
          role="listbox"
          aria-label={t('command.title')}
        >
          {filteredItems.length === 0 ? (
            <div className="command-empty">
              <p>{t('command.empty')}</p>
              <p className="command-empty-sub">{t('command.emptyHint')}</p>
            </div>
          ) : (
            filteredGroups.map((group) => (
              <div
                key={group.id}
                className="command-group"
                role="group"
                aria-label={group.label}
              >
                <div className="command-group-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const index = indexById.get(item.id) ?? 0;
                  const active = index === safeActiveIndex;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      id={optionId(item.id)}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className="command-item"
                      data-active={active ? 'true' : 'false'}
                      title={item.title}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => {
                        void item.run();
                      }}
                    >
                      <Icon size={15} className="command-item-icon" />
                      <span className="command-item-label">{item.label}</span>
                      {item.hint ? (
                        <span
                          className={`command-item-hint${item.copied ? ' is-copied' : ''}`}
                          aria-live={item.id === 'copy-cli' ? 'polite' : undefined}
                        >
                          {item.hint}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="command-foot">
          <span className="command-foot-brand">agenet.si</span>
          <span>{t('command.hint')}</span>
        </div>
      </div>
    </div>
  );
}
