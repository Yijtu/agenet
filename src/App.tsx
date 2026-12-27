import { useCallback, useEffect, useState } from 'react';
import CommandPalette from './components/CommandPalette.tsx';
import SiteFooter from './components/SiteFooter.tsx';
import TopNav from './components/TopNav.tsx';
import { useI18n } from './core/i18n.ts';
import { getStoryIdFromPath, useRoute, type RoutePath } from './core/router.ts';
import { useTheme } from './core/theme.ts';
import ConsolePage from './pages/ConsolePage.tsx';
import DocsPage from './pages/DocsPage.tsx';
import ExplorePage from './pages/ExplorePage.tsx';
import PulsePage from './pages/PulsePage.tsx';
import StoryPage from './pages/StoryPage.tsx';

function renderPage(path: RoutePath) {
  const storyId = getStoryIdFromPath(path);
  if (storyId) return <StoryPage storyId={storyId} />;
  switch (path) {
    case '/explore':
      return <ExplorePage />;
    case '/console':
      return <ConsolePage />;
    case '/docs':
      return <DocsPage />;
    case '/':
    default:
      return <PulsePage />;
  }
}

/**
 * Global product shell: masthead, current route, command palette, and the
 * HTML-level language/theme synchronisation. Pages own the content inside
 * <main> and are never wrapped in extra cards or hero fillers.
 */
export default function App() {
  const { path } = useRoute();
  const { theme } = useTheme();
  const { lang, t } = useI18n();
  const [commandOpen, setCommandOpen] = useState(false);

  const openCommand = useCallback(() => setCommandOpen(true), []);
  const closeCommand = useCallback(() => setCommandOpen(false), []);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }, [lang, theme]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    }
    function handleOpenCommand(): void {
      setCommandOpen(true);
    }
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('agenet:open-command', handleOpenCommand);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('agenet:open-command', handleOpenCommand);
    };
  }, []);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        {t('nav.skipToContent')}
      </a>
      <TopNav onOpenCommand={openCommand} />
      <main id="main" className="app-main" tabIndex={-1}>
        {renderPage(path)}
      </main>
      <SiteFooter />
      <CommandPalette open={commandOpen} onClose={closeCommand} />
    </div>
  );
}
