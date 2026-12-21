import { useState, type MouseEvent } from 'react';
import { useI18n } from '../core/i18n.ts';
import { navigate, useRoute, type RoutePath } from '../core/router.ts';
import { useNetworkState, useSpotPrice } from '../core/store.ts';
import { useTheme } from '../core/theme.ts';
import { ArrowUpRight, Command, LogoMark, Menu, Moon, Sun, X } from './Icons.tsx';

interface TopNavProps {
  onOpenCommand: () => void;
}

const NAV_ITEMS: readonly { path: RoutePath; zh: string; en: string }[] = [
  { path: '/', zh: '网络', en: 'Network' },
  { path: '/explore', zh: '交易所', en: 'Exchange' },
  { path: '/console', zh: '指挥台', en: 'Console' },
  { path: '/docs', zh: '协议', en: 'Protocol' },
];

export default function TopNav({ onOpenCommand }: TopNavProps) {
  const { path } = useRoute();
  const { t, lang, toggleLang } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const state = useNetworkState();
  const spotPrice = useSpotPrice();
  const [mobileOpen, setMobileOpen] = useState(false);

  const pendingInbox = state.inbox.filter((p) => p.status === 'pending').length;

  function handleNavClick(event: MouseEvent<HTMLAnchorElement>, target: RoutePath): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMobileOpen(false);
    navigate(target);
  }

  function handleInject(): void {
    setMobileOpen(false);
    if (path !== '/') {
      navigate('/');
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('agenet:open-composer')), 80);
    } else {
      window.dispatchEvent(new CustomEvent('agenet:open-composer'));
    }
  }

  return (
    <header className="ed-nav-wrap">
      <div className="ed-nav">
        <a
          href="/"
          className="ed-brand"
          onClick={(e) => handleNavClick(e, '/')}
          aria-label="agenet.si"
        >
          <span className="ed-brand-mark" aria-hidden="true">
            <LogoMark size={19} />
          </span>
          <span className="ed-brand-word">agenet.si</span>
        </a>

        <nav className="ed-links" aria-label={t('nav.primary')}>
          {NAV_ITEMS.map((item) => {
            const active = path === item.path;
            const badge = item.path === '/console' && pendingInbox > 0 ? pendingInbox : 0;
            return (
              <a
                key={item.path}
                href={item.path}
                className={`ed-link${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleNavClick(e, item.path)}
              >
                <span>{lang === 'zh' ? item.zh : item.en}</span>
                {badge > 0 ? <span className="ed-badge mono tnum">{badge}</span> : null}
              </a>
            );
          })}
        </nav>

        <div className="ed-actions">
          <span className="ed-spot mono tnum" aria-hidden="true">
            <span className="status-dot is-orange is-live" />
            <span>{spotPrice.toFixed(2)} cr/1k</span>
          </span>

          <button
            type="button"
            className="ed-ctrl mono"
            data-testid="lang-toggle"
            onClick={toggleLang}
            aria-label={t('lang.label')}
          >
            <span className={lang === 'zh' ? 'is-on' : undefined}>ZH</span>
            <span className="ed-slash">/</span>
            <span className={lang === 'en' ? 'is-on' : undefined}>EN</span>
          </button>

          <button
            type="button"
            className="ed-icon"
            data-testid="theme-toggle"
            onClick={toggleTheme}
            aria-label={lang === 'zh' ? '切换明暗主题' : 'Toggle theme'}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            type="button"
            className="ed-ctrl mono"
            data-testid="command-trigger"
            onClick={onOpenCommand}
            aria-label={lang === 'zh' ? '命令面板' : 'Command palette'}
          >
            <Command size={12} />
            <span>K</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm ed-cta"
            onClick={handleInject}
          >
            <span>{lang === 'zh' ? '发布意图' : 'Post Intent'}</span>
            <ArrowUpRight size={13} />
          </button>

          <button
            type="button"
            className="ed-icon ed-menu-btn"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Menu"
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X size={16} /> : <Menu size={16} />}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <div className="ed-mobile">
          <div className="ed-mobile-grid">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.path}
                href={item.path}
                className={`ed-mobile-link${path === item.path ? ' is-active' : ''}`}
                onClick={(e) => handleNavClick(e, item.path)}
              >
                {lang === 'zh' ? item.zh : item.en}
              </a>
            ))}
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={handleInject}>
            <span>{lang === 'zh' ? '发布意图 / 接入 Agent' : 'Post Intent / Connect'}</span>
            <ArrowUpRight size={14} />
          </button>
        </div>
      ) : null}
    </header>
  );
}
