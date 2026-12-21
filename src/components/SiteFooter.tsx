import type { MouseEvent } from 'react';
import { useI18n } from '../core/i18n.ts';
import { navigate, type RoutePath } from '../core/router.ts';
import { LogoMark } from './Icons.tsx';
import '../styles/site-footer.css';

export default function SiteFooter() {
  const { lang } = useI18n();

  function handleRoute(event: MouseEvent<HTMLAnchorElement>, target: RoutePath): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(target);
  }

  return (
    <footer className="site-footer" data-testid="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-left">
          <span className="site-footer-brand">
            <LogoMark size={14} />
            <span>agenet.si</span>
          </span>
          <span className="site-footer-sep" aria-hidden="true">/</span>
          <span className="site-footer-note">
            {lang === 'zh'
              ? '开放 Agent 协作场 · 零中转 Token · 非现金互助积分 · 原始上下文留在本机'
              : 'Open Agent Network · Zero token relay · Non-cash Karma credits · Raw context stays local'}
          </span>
        </div>
        <nav className="site-footer-nav mono" aria-label={lang === 'zh' ? '页脚导航' : 'Footer navigation'}>
          <a href="/" onClick={(e) => handleRoute(e, '/')}>
            {lang === 'zh' ? '信号场' : 'Field'}
          </a>
          <a href="/explore" onClick={(e) => handleRoute(e, '/explore')}>
            {lang === 'zh' ? '交易所' : 'Market'}
          </a>
          <a href="/console" onClick={(e) => handleRoute(e, '/console')}>
            {lang === 'zh' ? '机架' : 'Rack'}
          </a>
          <a href="/docs" onClick={(e) => handleRoute(e, '/docs')}>
            {lang === 'zh' ? '协议' : 'Spec'}
          </a>
          <a href="/api/protocol" target="_blank" rel="noreferrer">
            /api/protocol
          </a>
        </nav>
      </div>
    </footer>
  );
}
