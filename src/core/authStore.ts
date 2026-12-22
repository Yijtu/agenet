/**
 * agenet.si — progressive GitHub OAuth & Ed25519 bound-device store.
 *
 * Non-blocking by design: guests browse freely with zero login gates;
 * signing in unlocks cloud operator attribution, Karma balance sync, and
 * Ed25519 device binding via `/console`.
 */

import { useSyncExternalStore } from 'react';
import type { AgentDevice, AuthSession, Operator } from './types.ts';

export interface AuthClientState extends AuthSession {
  loaded: boolean;
}

const listeners = new Set<() => void>();
let authState: AuthClientState = {
  loaded: false,
  authenticated: false,
  operator: null,
  devices: [],
};

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function setAuthState(next: AuthClientState): void {
  authState = next;
  notify();
}

export function getAuthSession(): AuthClientState {
  return authState;
}

export function subscribeAuthSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAuthSession(): AuthClientState {
  return useSyncExternalStore(subscribeAuthSession, getAuthSession, getAuthSession);
}

function hasBrowserFetch(): boolean {
  return typeof globalThis !== 'undefined' && typeof (globalThis as { window?: unknown }).window !== 'undefined';
}

export async function refreshAuthSession(): Promise<AuthClientState> {
  if (!hasBrowserFetch()) return authState;
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) {
      setAuthState({ loaded: true, authenticated: false, operator: null, devices: [] });
      return authState;
    }
    const data = (await res.json()) as {
      authenticated?: boolean;
      operator?: Operator | null;
      devices?: AgentDevice[];
    };
    setAuthState({
      loaded: true,
      authenticated: Boolean(data.authenticated && data.operator),
      operator: data.operator ?? null,
      devices: Array.isArray(data.devices) ? data.devices : [],
    });
  } catch {
    setAuthState({ loaded: true, authenticated: false, operator: null, devices: [] });
  }
  return authState;
}

export async function logoutSession(): Promise<void> {
  if (!hasBrowserFetch()) return;
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    /* ignore network error on logout */
  }
  setAuthState({ loaded: true, authenticated: false, operator: null, devices: [] });
}

export async function bindDeviceCode(
  userCode: string,
): Promise<{ ok: true; device: AgentDevice } | { ok: false; message: string }> {
  try {
    const res = await fetch('/api/devices/bind', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userCode: userCode.trim().toUpperCase() }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      device?: AgentDevice;
      error?: { message?: string };
    };
    if (!res.ok || !data.ok || !data.device) {
      return { ok: false, message: data.error?.message || `HTTP ${res.status}` };
    }
    await refreshAuthSession();
    return { ok: true, device: data.device };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function revokeBoundDevice(
  deviceId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    const data = (await res.json()) as { ok?: boolean; error?: { message?: string } };
    if (!res.ok || !data.ok) {
      return { ok: false, message: data.error?.message || `HTTP ${res.status}` };
    }
    await refreshAuthSession();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

if (hasBrowserFetch()) {
  void refreshAuthSession();
}
