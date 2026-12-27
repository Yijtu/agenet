/**
 * agenet.si — History API router for the four-view SPA.
 *
 * Routes: `/`, `/explore`, `/console`, `/docs`. Uses pushState/replaceState
 * plus a popstate fallback; unknown paths normalise to `/`. No hash routing.
 * Cloudflare SPA fallback (`not_found_handling: "single-page-application"`)
 * makes direct loads of `/explore`, `/console`, and `/docs` work in production.
 *
 * Browser APIs are reached through guarded `globalThis` casts so this file
 * also type-checks under the Worker tsconfig (no DOM lib).
 */

import { useSyncExternalStore } from 'react';

export type RoutePath = '/' | '/explore' | '/console' | '/docs' | `/stories/${string}`;

export const ROUTES: readonly RoutePath[] = ['/', '/explore', '/console', '/docs'];

/** Extract the decoded story id from a `/stories/:id` route, or null. */
export function getStoryIdFromPath(path: string): string | null {
  if (!path.startsWith('/stories/')) return null;
  const raw = path.slice('/stories/'.length).trim();
  if (!raw || raw.includes('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export interface RouteState {
  path: RoutePath;
  navigate(path: string): void;
}

/* -------------------------------------------------------------------------- */
/* Guarded browser bridge                                                     */
/* -------------------------------------------------------------------------- */

interface HistoryLike {
  pushState(data: unknown, unused: string, url?: string | null): void;
  replaceState(data: unknown, unused: string, url?: string | null): void;
}

interface LocationLike {
  pathname: string;
}

interface WindowLike {
  history: HistoryLike;
  location: LocationLike;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  scrollTo(x: number, y: number): void;
}

function getWindow(): WindowLike | null {
  const win = (globalThis as unknown as { window?: WindowLike }).window;
  return win && typeof win === 'object' ? win : null;
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

/** Normalise any path-like string into one of the known routes. */
function normalizePath(raw: string): RoutePath {
  if (typeof raw !== 'string') return '/';
  const pathPart = raw.split(/[?#]/, 1)[0] ?? '/';
  const withSlash = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const trimmed = withSlash.replace(/\/+$/, '') || '/';
  const lowered = trimmed.toLowerCase();
  for (const route of ROUTES) {
    if (route === lowered) return route;
  }
  if (lowered.startsWith('/stories/')) {
    const id = trimmed.slice('/stories/'.length);
    if (id.length > 0 && !id.includes('/')) return `/stories/${id}`;
  }
  return '/';
}

function readWindowPath(): RoutePath {
  const win = getWindow();
  return win ? normalizePath(win.location.pathname) : '/';
}

const routeListeners = new Set<() => void>();
let currentPath: RoutePath = readWindowPath();

function notifyRoute(): void {
  for (const listener of [...routeListeners]) listener();
}

function scrollToTop(): void {
  const win = getWindow();
  if (!win) return;
  try {
    win.scrollTo(0, 0);
  } catch {
    /* ignore environments without a scrollable viewport */
  }
}

function handlePopState(): void {
  const next = readWindowPath();
  if (next === currentPath) return;
  currentPath = next;
  scrollToTop();
  notifyRoute();
}

function bindBrowserHistory(): void {
  const win = getWindow();
  if (!win) return;
  try {
    if (win.location.pathname !== currentPath) {
      win.history.replaceState({ path: currentPath }, '', currentPath);
    }
  } catch {
    /* file:// or sandboxed contexts may forbid history rewrites */
  }
  win.addEventListener('popstate', handlePopState);
}

bindBrowserHistory();

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export function getRoute(): RoutePath {
  return currentPath;
}

export function subscribeRoute(listener: () => void): () => void {
  routeListeners.add(listener);
  return () => {
    routeListeners.delete(listener);
  };
}

/** Navigate with History API pushState and scroll to the top. */
export function navigate(path: string): void {
  const next = normalizePath(path);
  const win = getWindow();
  if (win && next !== currentPath) {
    try {
      win.history.pushState({ path: next }, '', next);
    } catch {
      /* keep in-memory route even if the URL cannot be rewritten */
    }
  }
  if (next !== currentPath) {
    currentPath = next;
    notifyRoute();
  }
  scrollToTop();
}

export function useRoute(): RouteState {
  const path = useSyncExternalStore(subscribeRoute, getRoute, () => '/' as RoutePath);
  return { path, navigate };
}
