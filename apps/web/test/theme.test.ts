import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  SYSTEM_DARK_QUERY,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  applyResolvedTheme,
  flowGraphColors,
  initTheme,
  parseThemePreference,
  readCurrentPreference,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  subscribeSystemTheme,
  subscribeTheme,
  systemPrefersDark,
  writeThemePreference,
  type ResolvedTheme,
  type ThemeDocument,
  type ThemeEventWindow,
  type ThemeHost,
  type ThemeMediaQueryList,
  type ThemeMediaWindow,
  type ThemeStorage,
} from '../src/shell/theme';

function storageStub(initial: Record<string, string> = {}, throws = false) {
  const values = new Map(Object.entries(initial));
  const storage: ThemeStorage = {
    getItem(key) {
      if (throws) throw new Error('storage unavailable');
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      if (throws) throw new Error('storage unavailable');
      values.set(key, value);
    },
  };
  return { storage, values };
}

function documentStub(): ThemeDocument {
  return {
    documentElement: {
      dataset: {},
      style: { colorScheme: '' },
    },
  };
}

function eventWindowStub(initial: Record<string, string> = {}, throws = false) {
  const { storage, values } = storageStub(initial, throws);
  const listeners = new Set<(event: { key: string | null }) => void>();
  const win: ThemeEventWindow = {
    localStorage: storage,
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  const emit = (event: { key: string | null }) => {
    for (const listener of [...listeners]) listener(event);
  };
  return { win, storage, values, emit, listeners };
}

function hostStub(options: {
  stored?: string | null;
  storageThrows?: boolean;
  systemDark?: boolean;
  matchMediaThrows?: boolean;
}) {
  const doc = documentStub();
  const values = new Map<string, string>();
  if (options.stored !== undefined && options.stored !== null) {
    values.set(THEME_STORAGE_KEY, options.stored);
  }
  const host: ThemeHost = {
    document: doc,
    localStorage: {
      getItem(key) {
        if (options.storageThrows) throw new Error('storage blocked');
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        if (options.storageThrows) throw new Error('storage blocked');
        values.set(key, value);
      },
    },
    matchMedia: options.matchMediaThrows
      ? () => {
          throw new Error('matchMedia unavailable');
        }
      : (query) => ({ matches: query === SYSTEM_DARK_QUERY && !!options.systemDark }),
  };
  return { host, doc, values };
}

function mediaWindowStub(initialMatches: boolean) {
  const listeners = new Set<() => void>();
  const media: ThemeMediaQueryList = {
    matches: initialMatches,
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  const win: ThemeMediaWindow = {
    matchMedia(query) {
      expect(query).toBe(SYSTEM_DARK_QUERY);
      return media;
    },
  };
  const change = (matches: boolean) => {
    media.matches = matches;
    for (const listener of [...listeners]) listener();
  };
  return { win, media, change, listeners };
}

describe('parseThemePreference', () => {
  it('accepts system, light and dark', () => {
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
  });

  it('falls back to system for missing, invalid and differently-cased records', () => {
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference(undefined)).toBe('system');
    expect(parseThemePreference('')).toBe('system');
    expect(parseThemePreference('DARK')).toBe('system');
    expect(parseThemePreference('auto')).toBe('system');
    expect(parseThemePreference('1')).toBe('system');
  });

  it('lists every accepted preference once', () => {
    expect([...THEME_PREFERENCES]).toEqual(['system', 'light', 'dark']);
    expect(new Set(THEME_PREFERENCES).size).toBe(THEME_PREFERENCES.length);
  });
});

describe('resolveTheme', () => {
  it('follows the system signal when the preference is system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('lets explicit light / dark preferences override the system signal', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });
});

describe('readThemePreference / writeThemePreference', () => {
  it('reads a stored preference and falls back to system on invalid values', () => {
    expect(readThemePreference(storageStub({ [THEME_STORAGE_KEY]: 'dark' }).storage)).toBe('dark');
    expect(readThemePreference(storageStub({ [THEME_STORAGE_KEY]: 'light' }).storage)).toBe('light');
    expect(readThemePreference(storageStub({ [THEME_STORAGE_KEY]: 'blue' }).storage)).toBe(
      'system',
    );
    expect(readThemePreference(storageStub().storage)).toBe('system');
    expect(readThemePreference(null)).toBe('system');
  });

  it('falls back to system when storage throws', () => {
    expect(readThemePreference(storageStub({}, true).storage)).toBe('system');
  });

  it('writes the explicit preference under the stable key', () => {
    const { storage, values } = storageStub();
    writeThemePreference('dark', storage);
    expect(values.get(THEME_STORAGE_KEY)).toBe('dark');
    writeThemePreference('system', storage);
    expect(values.get(THEME_STORAGE_KEY)).toBe('system');
  });

  it('ignores storage write failures so the session still switches', () => {
    const blocked = storageStub({}, true);
    setThemePreference('system', blocked.storage);
    expect(readCurrentPreference(blocked.storage)).toBe('system');

    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    expect(() => setThemePreference('dark', blocked.storage)).not.toThrow();
    // Nothing could be persisted, yet the in-memory preference and the
    // resolved <html data-theme> both switch for this session.
    expect(blocked.values.size).toBe(0);
    expect(readCurrentPreference(blocked.storage)).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();

    const doc = documentStub();
    applyResolvedTheme(resolveTheme(readCurrentPreference(blocked.storage), false), doc);
    expect(doc.documentElement.dataset.theme).toBe('dark');
    expect(doc.documentElement.style.colorScheme).toBe('dark');
  });

  it('seeds the in-memory preference from storage on first read', async () => {
    vi.resetModules();
    const stored = await import('../src/shell/theme');
    expect(
      stored.readCurrentPreference(storageStub({ [THEME_STORAGE_KEY]: 'light' }).storage),
    ).toBe('light');

    vi.resetModules();
    const blocked = await import('../src/shell/theme');
    expect(blocked.readCurrentPreference(storageStub({}, true).storage)).toBe('system');
  });
});

describe('subscribeTheme storage events', () => {
  it('syncs only on the theme key (or a clear) and keeps other keys silent', () => {
    const { win, storage, emit } = eventWindowStub({ [THEME_STORAGE_KEY]: 'system' });
    setThemePreference('system', storage);
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener, win);

    storage.setItem(THEME_STORAGE_KEY, 'dark');
    emit({ key: 'brook.shell.rail' });
    expect(listener).not.toHaveBeenCalled();
    expect(readCurrentPreference(storage)).toBe('system');

    emit({ key: THEME_STORAGE_KEY });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readCurrentPreference(storage)).toBe('dark');

    storage.setItem(THEME_STORAGE_KEY, 'light');
    emit({ key: null });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(readCurrentPreference(storage)).toBe('light');

    unsubscribe();
    emit({ key: THEME_STORAGE_KEY });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps the in-memory preference when the storage event cannot be read', () => {
    const blocked = eventWindowStub({}, true);
    setThemePreference('system', blocked.storage);
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener, blocked.win);

    blocked.emit({ key: THEME_STORAGE_KEY });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readCurrentPreference(blocked.storage)).toBe('system');
    unsubscribe();
  });
});

describe('applyResolvedTheme', () => {
  it('writes data-theme and color-scheme on the document root', () => {
    const doc = documentStub();
    applyResolvedTheme('dark', doc);
    expect(doc.documentElement.dataset.theme).toBe('dark');
    expect(doc.documentElement.style.colorScheme).toBe('dark');

    applyResolvedTheme('light', doc);
    expect(doc.documentElement.dataset.theme).toBe('light');
    expect(doc.documentElement.style.colorScheme).toBe('light');
  });

  it('is a no-op without a document (SSR / unit tests)', () => {
    expect(() => applyResolvedTheme('dark', null)).not.toThrow();
  });
});

describe('theme preference store', () => {
  it('notifies subscribers when the preference changes and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    const { storage, values } = storageStub();

    setThemePreference('dark', storage);
    expect(values.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setThemePreference('light', storage);
    expect(values.get(THEME_STORAGE_KEY)).toBe('light');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('initTheme', () => {
  it.each([
    { label: 'stored dark, light OS', stored: 'dark', systemDark: false, expected: 'dark' },
    { label: 'stored dark, dark OS', stored: 'dark', systemDark: true, expected: 'dark' },
    { label: 'stored light, dark OS', stored: 'light', systemDark: true, expected: 'light' },
    { label: 'stored light, light OS', stored: 'light', systemDark: false, expected: 'light' },
    { label: 'stored system, dark OS', stored: 'system', systemDark: true, expected: 'dark' },
    { label: 'stored system, light OS', stored: 'system', systemDark: false, expected: 'light' },
    { label: 'invalid stored value, dark OS', stored: 'blue', systemDark: true, expected: 'dark' },
    { label: 'invalid stored value, light OS', stored: 'blue', systemDark: false, expected: 'light' },
    { label: 'no stored value, dark OS', stored: null, systemDark: true, expected: 'dark' },
    { label: 'no stored value, light OS', stored: null, systemDark: false, expected: 'light' },
  ])(
    'writes $expected onto <html> for $label',
    ({ stored, systemDark, expected }: { stored: string | null; systemDark: boolean; expected: ResolvedTheme }) => {
      const { host, doc } = hostStub({ stored, systemDark });
      initTheme(host);
      expect(doc.documentElement.dataset.theme).toBe(expected);
      expect(doc.documentElement.style.colorScheme).toBe(expected);
    },
  );

  it('falls back to system (and still honors a dark OS) when storage throws', () => {
    const darkHost = hostStub({ stored: 'dark', storageThrows: true, systemDark: true });
    initTheme(darkHost.host);
    expect(darkHost.doc.documentElement.dataset.theme).toBe('dark');
    expect(darkHost.doc.documentElement.style.colorScheme).toBe('dark');

    const lightHost = hostStub({ storageThrows: true, systemDark: false });
    initTheme(lightHost.host);
    expect(lightHost.doc.documentElement.dataset.theme).toBe('light');
    expect(lightHost.doc.documentElement.style.colorScheme).toBe('light');
  });

  it('still honors stored light / dark when matchMedia throws', () => {
    const dark = hostStub({ stored: 'dark', matchMediaThrows: true });
    initTheme(dark.host);
    expect(dark.doc.documentElement.dataset.theme).toBe('dark');

    const light = hostStub({ matchMediaThrows: true });
    initTheme(light.host);
    expect(light.doc.documentElement.dataset.theme).toBe('light');
  });

  it('is a no-op without a host (SSR / unit tests)', () => {
    expect(() => initTheme(null)).not.toThrow();
  });
});

describe('system prefers-color-scheme tracking', () => {
  it('resolves system to the OS palette and follows live change events', () => {
    const { win, change } = mediaWindowStub(false);
    expect(systemPrefersDark(win)).toBe(false);
    expect(resolveTheme('system', systemPrefersDark(win))).toBe('light');

    let resolved: ResolvedTheme = resolveTheme('system', systemPrefersDark(win));
    const listener = vi.fn(() => {
      resolved = resolveTheme('system', systemPrefersDark(win));
    });
    const unsubscribe = subscribeSystemTheme(listener, win);

    change(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(resolved).toBe('dark');

    change(false);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(resolved).toBe('light');

    unsubscribe();
    change(true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(resolved).toBe('light');
  });

  it('treats missing matchMedia as a light OS and lets explicit preferences win', () => {
    expect(systemPrefersDark(null)).toBe(false);
    expect(resolveTheme('system', systemPrefersDark(null))).toBe('light');
    expect(resolveTheme('dark', systemPrefersDark(null))).toBe('dark');
    const teardown = subscribeSystemTheme(() => {}, null);
    expect(() => teardown()).not.toThrow();
  });
});

describe('index.html pre-paint theme script', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  const inlineScript = scriptMatch?.[1] ?? '';
  const inlineIndex = scriptMatch?.index ?? -1;

  function runPrePaintScript(options: {
    stored?: string | null;
    storageThrows?: boolean;
    systemDark?: boolean;
    matchMediaThrows?: boolean;
  }) {
    const dataset: Record<string, string | undefined> = {};
    const style = { colorScheme: '' };
    runInNewContext(inlineScript, {
      window: {
        localStorage: {
          getItem(key: string) {
            if (options.storageThrows) throw new Error('storage blocked');
            return key === THEME_STORAGE_KEY ? (options.stored ?? null) : null;
          },
        },
        matchMedia(query: string) {
          if (options.matchMediaThrows) throw new Error('matchMedia unavailable');
          return { matches: query === SYSTEM_DARK_QUERY && !!options.systemDark };
        },
      },
      document: { documentElement: { dataset, style } },
    });
    return { theme: dataset.theme, colorScheme: style.colorScheme };
  }

  it('inlines a first-paint script before the module script and any stylesheet', () => {
    expect(inlineScript).not.toBe('');
    const moduleIndex = html.indexOf('<script type="module"');
    expect(moduleIndex).toBeGreaterThan(inlineIndex);
    // Vite appends the emitted stylesheet link to the existing head content, so
    // keeping the inline script ahead of every <link> keeps it ahead of the CSS.
    const firstLinkIndex = html.indexOf('<link');
    if (firstLinkIndex !== -1) expect(firstLinkIndex).toBeGreaterThan(inlineIndex);
    const stylesheetIndex = html.indexOf('<link rel="stylesheet"');
    if (stylesheetIndex !== -1) expect(stylesheetIndex).toBeGreaterThan(inlineIndex);
  });

  it('uses the same storage key and media query as shell/theme.ts', () => {
    expect(THEME_STORAGE_KEY).toBe('brook.ui.theme');
    expect(inlineScript).toContain(`'${THEME_STORAGE_KEY}'`);
    expect(SYSTEM_DARK_QUERY).toBe('(prefers-color-scheme: dark)');
    expect(inlineScript).toContain(`'${SYSTEM_DARK_QUERY}'`);
    for (const value of THEME_PREFERENCES) {
      expect(inlineScript).toContain(`'${value}'`);
    }
  });

  it('resolves every stored value and OS setting like parseThemePreference + resolveTheme', () => {
    for (const stored of ['dark', 'light', 'system', 'blue', '', null] as const) {
      for (const systemDark of [false, true]) {
        const result = runPrePaintScript({ stored, systemDark });
        const expected = resolveTheme(parseThemePreference(stored), systemDark);
        expect(result.theme).toBe(expected);
        expect(result.colorScheme).toBe(expected);
      }
    }
  });

  it('still follows a dark OS when storage is blocked (no first-paint flash)', () => {
    expect(runPrePaintScript({ stored: 'dark', storageThrows: true, systemDark: true }).theme).toBe(
      'dark',
    );
    expect(runPrePaintScript({ storageThrows: true, systemDark: true }).theme).toBe('dark');
    expect(runPrePaintScript({ storageThrows: true, systemDark: false }).theme).toBe('light');
  });

  it('keeps an explicit dark preference when matchMedia is unavailable', () => {
    expect(runPrePaintScript({ stored: 'dark', matchMediaThrows: true }).theme).toBe('dark');
    expect(runPrePaintScript({ matchMediaThrows: true }).theme).toBe('light');
  });
});

describe('flowGraphColors', () => {
  it('returns separate light and dark palettes for the React Flow canvas', () => {
    const light = flowGraphColors('light');
    const dark = flowGraphColors('dark');

    expect(light.background).toBe('#e2e8f0');
    expect(dark.background).toBe('#22304d');
    expect(dark.background).not.toBe(light.background);
    expect(dark.edge).not.toBe(light.edge);
    expect(dark.edgeSelected).not.toBe(light.edgeSelected);
    expect(dark.edgeMuted).not.toBe(light.edgeMuted);
    expect(dark.handoff).not.toBe(light.handoff);
    expect(dark.edgeLabel).not.toBe(light.edgeLabel);
    expect(dark.edgeLabelBackground).not.toBe(light.edgeLabelBackground);
  });

  it('stays in sync with the light / dark tokens in styles.css', () => {
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const tokenBlock = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start).toBeGreaterThan(-1);
      const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
      return Object.fromEntries(
        [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]),
      );
    };
    const root = tokenBlock(':root');
    const dark = tokenBlock("[data-theme='dark']");

    const light = flowGraphColors('light');
    expect(light.background).toBe(root['--border']);
    expect(light.edge).toBe(root['--muted']);
    expect(light.edgeMuted).toBe(root['--border-strong']);
    expect(light.edgeSelected).toBe(root['--primary']);
    expect(light.edgeLabel).toBe(root['--primary']);
    expect(light.handoff).toBe(root['--edge-primary']);
    expect(light.edgeLabelBackground).toBe(root['--primary-wash']);

    const graphDark = flowGraphColors('dark');
    expect(graphDark.background).toBe(dark['--border']);
    expect(graphDark.edge).toBe(dark['--muted']);
    expect(graphDark.edgeMuted).toBe(dark['--border-strong']);
    expect(graphDark.edgeSelected).toBe(dark['--primary']);
    expect(graphDark.edgeLabel).toBe(dark['--primary-ink-strong']);
    expect(graphDark.handoff).toBe(dark['--primary']);
    expect(graphDark.edgeLabelBackground).toBe(dark['--primary-wash']);
  });
});
