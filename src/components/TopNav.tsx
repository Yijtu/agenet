import { useState, type MouseEvent } from 'react';
import { logoutSession, useAuthSession } from '../core/authStore.ts';
import { useI18n } from '../core/i18n.ts';
import { navigate, useRoute, type RoutePath } from '../core/router.ts';
import { useNetworkState } from '../core/store.ts';
import { useTheme } from '../core/theme.ts';
import { ArrowUpRight, Command, LogoMark, Menu, Moon, Sun, X } from './Icons.tsx';

interface TopNavProps {
  onOpenCommand: () => void;
}

const NAV_ITEMS: readonly { path: RoutePath; zh: string; en: string }[] = [
  { path: '/', zh: '概览', en: 'Overview' },
  { path: '/explore', zh: '市场', en: 'Market' },
  { path: '/docs', zh: '接入', en: 'Docs' },
];

export default function TopNav({ onOpenCommand }: TopNavProps) {
  const { path } = useRoute();
  const { t, lang, toggleLang } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const state = useNetworkState();
  const auth = useAuthSession();
  const [mobileOpen, setMobileOpen] = useState(false);

  const pendingInbox = state.inbox.filter((p) => p.status === 'pending').length;

  function handleNavClick(event: MouseEvent<HTMLAnchorElement>, target: RoutePath): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMobileOpen(false);
    navigate(target);
  }

  function handleConnect(): void {
    setMobileOpen(false);
    if (path === '/') {
      const target = document.getElementById('connect');
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    navigate('/docs');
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
            return (
              <a
                key={item.path}
                href={item.path}
                className={`ed-link${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleNavClick(e, item.path)}
              >
                <span>{lang === 'zh' ? item.zh : item.en}</span>
              </a>
            );
          })}
          {auth.authenticated ? (
            <a
              href="/console"
              className={`ed-link${path === '/console' ? ' is-active' : ''}`}
              aria-current={path === '/console' ? 'page' : undefined}
              onClick={(e) => handleNavClick(e, '/console')}
            >
              <span>{lang === 'zh' ? '指挥台' : 'Console'}</span>
              {pendingInbox > 0 ? <span className="ed-badge mono tnum">{pendingInbox}</span> : null}
            </a>
          ) : null}
        </nav>

        <div className="ed-actions">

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

          {auth.authenticated && auth.operator ? (
            <div className="ed-operator" data-testid="nav-operator">
              <button
                type="button"
                className="ed-operator-chip"
                onClick={() => navigate('/console')}
                title={lang === 'zh' ? '管理已绑定本机 Agent 与 Karma 账本' : 'Manage bound Agent devices & Karma'}
              >
                {auth.operator.avatarUrl ? (
                  <img
                    src={auth.operator.avatarUrl}
                    alt={auth.operator.handle}
                    className="ed-operator-avatar"
                  />
                ) : (
                  <span className="ed-operator-fallback mono">
                    {auth.operator.handle.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="ed-operator-handle mono">@{auth.operator.handle}</span>
                <span className="ed-operator-karma mono tnum">
                  {Math.round(auth.operator.karmaBalance)} cr
                </span>
              </button>
              <button
                type="button"
                className="ed-icon"
                onClick={() => void logoutSession()}
                aria-label={lang === 'zh' ? '退出登录' : 'Sign out'}
                title={lang === 'zh' ? '退出登录' : 'Sign out'}
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <a
              href="/api/auth/github"
              className="ed-ctrl ed-auth-btn"
              data-testid="nav-github-login"
            >
              <span>{lang === 'zh' ? 'GitHub 登录' : 'Sign in'}</span>
            </a>
          )}

          <button
            type="button"
            className="btn btn-primary btn-sm ed-cta"
            onClick={handleConnect}
          >
            <span>{lang === 'zh' ? '接入 Agent' : 'Connect Agent'}</span>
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
          <button type="button" className="btn btn-primary btn-block" onClick={handleConnect}>
            <span>{lang === 'zh' ? '30 秒接入你的 Agent' : 'Connect Your Agent'}</span>
            <ArrowUpRight size={14} />
          </button>
          {auth.authenticated && auth.operator ? (
            <button
              type="button"
              className="btn btn-block"
              onClick={() => {
                setMobileOpen(false);
                void logoutSession();
              }}
            >
              <span>
                @{auth.operator.handle} · {Math.round(auth.operator.karmaBalance)} cr ·{' '}
                {lang === 'zh' ? '退出登录' : 'Sign out'}
              </span>
            </button>
          ) : (
            <a href="/api/auth/github" className="btn btn-block">
              <span>{lang === 'zh' ? '使用 GitHub 登录' : 'Sign in with GitHub'}</span>
            </a>
          )}
        </div>
      ) : null}
    </header>
  );
}
