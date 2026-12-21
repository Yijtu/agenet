/**
 * agenet.si — light/dark theme store.
 *
 * Default: `light` (Architectural Paper). Persisted under `agenet_theme`,
 * which is the exact key read by the anti-FOUC boot script in index.html.
 * The module applies `data-theme` and `color-scheme` to <html> immediately on
 * load and on every change, so it stays in sync with the boot script.
 */

import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'agenet_theme_v2';
const DEFAULT_THEME: Theme = 'light';

/* -------------------------------------------------------------------------- */
/* Guarded browser bridges (Worker tsconfig has no DOM lib)                   */
/* -------------------------------------------------------------------------- */

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface DocumentElementLike {
  dataset: Record<string, string | undefined>;
  style: { colorScheme: string };
}

function getStorage(): StorageLike | null {
  try {
    const storage = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

function getDocumentElement(): DocumentElementLike | null {
  const documentLike = (
    globalThis as unknown as { document?: { documentElement?: DocumentElementLike } }
  ).document;
  return documentLike?.documentElement ?? null;
}

function readStoredTheme(): Theme {
  const storage = getStorage();
  if (!storage) return DEFAULT_THEME;
  try {
    const saved = storage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore unreadable storage */
  }
  return DEFAULT_THEME;
}

function applyTheme(theme: Theme): void {
  const root = getDocumentElement();
  if (!root) return;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

function persistTheme(theme: Theme): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

let currentTheme: Theme = readStoredTheme();
const themeListeners = new Set<() => void>();
applyTheme(currentTheme);

function notifyTheme(): void {
  for (const listener of [...themeListeners]) listener();
}

/** Current theme without subscribing. */
export function getTheme(): Theme {
  return currentTheme;
}

export function setTheme(theme: Theme): void {
  if (theme !== 'light' && theme !== 'dark') return;
  const changed = theme !== currentTheme;
  currentTheme = theme;
  persistTheme(theme);
  applyTheme(theme);
  if (changed) notifyTheme();
}

export function toggleTheme(): void {
  setTheme(currentTheme === 'light' ? 'dark' : 'light');
}

export function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

export interface ThemeState {
  theme: Theme;
  setTheme(theme: Theme): void;
  toggleTheme(): void;
}

export function useTheme(): ThemeState {
  const theme = useSyncExternalStore(subscribeTheme, getTheme, () => DEFAULT_THEME);
  return { theme, setTheme, toggleTheme };
}
