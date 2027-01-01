import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Theme preference is a device-local UI preference (localStorage only, like
 * the shell layout flags). `system` follows the OS setting live through
 * `prefers-color-scheme`; `light` / `dark` pin the palette.
 */
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'brook.ui.theme';
export const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ThemeDocument {
  documentElement: {
    dataset: Record<string, string | undefined>;
    style: { colorScheme: string };
  };
}

export interface ThemeMediaQueryList {
  matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

export interface ThemeMediaWindow {
  matchMedia(query: string): ThemeMediaQueryList;
}

export interface ThemeStorageEvent {
  key: string | null;
}

export interface ThemeEventWindow {
  localStorage?: ThemeStorage | null;
  addEventListener(type: 'storage', listener: (event: ThemeStorageEvent) => void): void;
  removeEventListener(type: 'storage', listener: (event: ThemeStorageEvent) => void): void;
}

/** Host needed by `initTheme()`; injectable so the pre-mount path is testable. */
export interface ThemeHost {
  document: ThemeDocument;
  localStorage: ThemeStorage | null;
  matchMedia?(query: string): { matches: boolean };
}

/** Pure: unknown / missing records fall back to following the system. */
export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

/** Pure: explicit preferences win; `system` defers to the OS signal. */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') return systemPrefersDark ? 'dark' : 'light';
  return preference;
}

function browserStorage(): ThemeStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function mediaWindow(): ThemeMediaWindow | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return {
    matchMedia: (query: string) => window.matchMedia(query),
  };
}

function eventWindow(): ThemeEventWindow | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as ThemeEventWindow;
}

function storageOf(win: ThemeEventWindow | null): ThemeStorage | null {
  if (!win) return null;
  try {
    return win.localStorage ?? null;
  } catch {
    return null;
  }
}

function defaultThemeHost(): ThemeHost | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  return {
    document: document as ThemeDocument,
    localStorage: browserStorage(),
    matchMedia:
      typeof window.matchMedia === 'function'
        ? (query: string) => window.matchMedia(query)
        : undefined,
  };
}

/** try/catch wrapped read; unavailable or corrupt storage follows the system. */
export function readThemePreference(storage: ThemeStorage | null = browserStorage()): ThemePreference {
  try {
    return parseThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

/** try/catch wrapped write; storage failures leave the in-memory state working. */
export function writeThemePreference(
  preference: ThemePreference,
  storage: ThemeStorage | null = browserStorage(),
): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // ignore storage failures: the theme still applies for the current session.
  }
}

/**
 * Preference the current page is showing. Seeded from storage on first read
 * so a blocked or full localStorage (Safari private mode, disabled cookies)
 * still lets the owner switch the theme for this session.
 */
let currentPreference: ThemePreference | null = null;

/** The live preference (memory first); seeds from storage on first read. */
export function readCurrentPreference(
  storage: ThemeStorage | null = browserStorage(),
): ThemePreference {
  if (currentPreference === null) currentPreference = readThemePreference(storage);
  return currentPreference;
}

/**
 * Write the resolved theme onto <html>. CSS keys its palette off
 * `data-theme`; `color-scheme` also styles native controls and scrollbars.
 */
export function applyResolvedTheme(
  theme: ResolvedTheme,
  doc: ThemeDocument | null = typeof document === 'undefined' ? null : (document as ThemeDocument),
): void {
  if (!doc) return;
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.style.colorScheme = theme;
}

const listeners = new Set<() => void>();

/** Same-tab listeners plus the cross-tab `storage` event. */
export function subscribeTheme(
  listener: () => void,
  win: ThemeEventWindow | null = eventWindow(),
): () => void {
  listeners.add(listener);
  const onStorage = (event: ThemeStorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    // Another tab changed the stored preference: the stored value wins. If
    // storage cannot be read, keep the in-memory preference for this session.
    const storage = storageOf(win);
    if (storage) {
      try {
        currentPreference = parseThemePreference(storage.getItem(THEME_STORAGE_KEY));
      } catch {
        // keep the in-memory preference
      }
    }
    listener();
  };
  win?.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    win?.removeEventListener('storage', onStorage);
  };
}

export function setThemePreference(
  preference: ThemePreference,
  storage: ThemeStorage | null = browserStorage(),
): void {
  // Update memory first: switching must work even when storage rejects writes.
  currentPreference = preference;
  writeThemePreference(preference, storage);
  for (const listener of listeners) listener();
}

/** True when the OS asks for a dark palette; unavailable media queries are light. */
export function systemPrefersDark(win: ThemeMediaWindow | null = mediaWindow()): boolean {
  try {
    return win?.matchMedia(SYSTEM_DARK_QUERY)?.matches ?? false;
  } catch {
    return false;
  }
}

/** Listen for OS palette changes (`prefers-color-scheme`); returns the teardown. */
export function subscribeSystemTheme(
  listener: () => void,
  win: ThemeMediaWindow | null = mediaWindow(),
): () => void {
  if (!win) return () => {};
  let media: ThemeMediaQueryList;
  try {
    media = win.matchMedia(SYSTEM_DARK_QUERY);
    media.addEventListener('change', listener);
  } catch {
    return () => {};
  }
  return () => {
    try {
      media.removeEventListener('change', listener);
    } catch {
      // ignore teardown failures
    }
  };
}

/**
 * Apply the stored preference once before React mounts (mirrors index.html).
 * Storage failures fall back to `system`; the OS signal is read outside the
 * storage try/catch so a blocked localStorage still honors a dark system.
 */
export function initTheme(host: ThemeHost | null = defaultThemeHost()): void {
  if (!host) return;
  const preference = readThemePreference(host.localStorage);
  let systemDark = false;
  try {
    systemDark = host.matchMedia?.(SYSTEM_DARK_QUERY)?.matches ?? false;
  } catch {
    systemDark = false;
  }
  applyResolvedTheme(resolveTheme(preference, systemDark), host.document);
}

function useSystemPrefersDark(): boolean {
  return useSyncExternalStore(subscribeSystemTheme, systemPrefersDark, () => false);
}

function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribeTheme, readCurrentPreference, () => 'system' as const);
}

function useThemeState() {
  const preference = useThemePreference();
  const resolved = resolveTheme(preference, useSystemPrefersDark());

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
  }, []);

  return { preference, resolved, setPreference };
}

export interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference(next: ThemePreference): void;
}

/**
 * Subscribe to the theme preference. Components that only need the resolved
 * palette (e.g. React Flow canvas colors) can use `useResolvedTheme`.
 */
export function useTheme(): ThemeState {
  return useThemeState();
}

/** Read-only view of the resolved palette (no DOM writes, no setter). */
export function useResolvedTheme(): ResolvedTheme {
  const preference = useThemePreference();
  return resolveTheme(preference, useSystemPrefersDark());
}

export interface FlowGraphColors {
  background: string;
  edge: string;
  edgeSelected: string;
  edgeMuted: string;
  handoff: string;
  edgeLabel: string;
  edgeLabelBackground: string;
}

/**
 * Color props for React Flow's SVG (background grid, edges, markers, labels).
 * Kept in sync with the light / dark tokens in styles.css: `--border`,
 * `--muted`, `--border-strong`, `--primary-wash`, `--primary-ink-strong`
 * (and the React Flow canvas palette). Changing one side means changing the
 * other; the values are asserted in theme.test.ts.
 */
export function flowGraphColors(theme: ResolvedTheme): FlowGraphColors {
  if (theme === 'dark') {
    return {
      background: '#22304d',
      edge: '#9aa8bf',
      edgeSelected: '#60a5fa',
      edgeMuted: '#33466b',
      handoff: '#60a5fa',
      edgeLabel: '#bfdbfe',
      edgeLabelBackground: '#16294a',
    };
  }
  return {
    background: '#e2e8f0',
    edge: '#64748b',
    edgeSelected: '#1d4ed8',
    edgeMuted: '#cbd5e1',
    handoff: '#2563eb',
    edgeLabel: '#1d4ed8',
    edgeLabelBackground: '#eff6ff',
  };
}
