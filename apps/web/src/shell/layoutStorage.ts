/**
 * Layout preferences live in localStorage only (never in app-data). The
 * right-sidebar key keeps its historical name so existing records still work.
 */
export const LAYOUT_KEYS = {
  rightSidebarCollapsed: 'brook.conversations.sidebar.collapsed',
  leftRailCollapsed: 'brook.shell.leftRail.collapsed',
  moreRecent: 'brook.shell.more.recent',
} as const;

export type LayoutKey = (typeof LAYOUT_KEYS)[keyof typeof LAYOUT_KEYS];

export type StoredFlag = '0' | '1';

/** Pure: any value other than '0' / '1' (including null / 'yes') is treated as "no record". */
export function parseStoredFlag(raw: string | null | undefined): StoredFlag | null {
  return raw === '0' || raw === '1' ? raw : null;
}

/** Pure: true -> '1', false -> '0'. */
export function serializeFlag(value: boolean): StoredFlag {
  return value ? '1' : '0';
}

/** Pure: validates a JSON string into at most 3 distinct route strings starting with '/'. */
export function parseRecentRoutes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const routes: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'string') continue;
    if (!entry.startsWith('/')) continue;
    if (routes.includes(entry)) continue;
    routes.push(entry);
    if (routes.length >= 3) break;
  }
  return routes;
}

/** try/catch wrapped read; unavailable storage -> null (caller applies the breakpoint default). */
export function readStoredFlag(key: string): StoredFlag | null {
  try {
    return parseStoredFlag(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

/** try/catch wrapped write; a storage failure is ignored so the in-memory state still works. */
export function writeStoredFlag(key: string, value: StoredFlag): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage failures: the layout still works for the current session.
  }
}

export function readRecentRoutes(): string[] {
  try {
    return parseRecentRoutes(window.localStorage.getItem(LAYOUT_KEYS.moreRecent));
  } catch {
    return [];
  }
}

export function writeRecentRoutes(routes: readonly string[]): void {
  try {
    window.localStorage.setItem(
      LAYOUT_KEYS.moreRecent,
      JSON.stringify(routes.filter((route) => route.startsWith('/')).slice(0, 3)),
    );
  } catch {
    // ignore storage failures.
  }
}

/** Removes only the layout keys defined here (never localStorage.clear()). */
export function clearLayoutKeys(): void {
  for (const key of Object.values(LAYOUT_KEYS)) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore storage failures.
    }
  }
}
