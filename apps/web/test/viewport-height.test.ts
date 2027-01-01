import { describe, expect, it } from 'vitest';
import {
  installViewportHeightSync,
  syncViewportHeight,
  VIEWPORT_HEIGHT_VAR,
  visibleViewportHeight,
  type ViewportHeightHost,
  type ViewportHeightWindow,
} from '../src/shell/viewportHeight';

function styleStub() {
  const values = new Map<string, string>();
  return {
    values,
    setProperty(name: string, value: string) {
      values.set(name, value);
    },
    removeProperty(name: string) {
      values.delete(name);
    },
  };
}

function windowStub(innerHeight: number, visualViewport: { height: number; scale?: number } | null) {
  const style = styleStub();
  const win: ViewportHeightWindow = {
    innerHeight,
    visualViewport,
    document: { documentElement: { style } },
  };
  return { win, style };
}

describe('visibleViewportHeight', () => {
  it('follows the visual viewport while the soft keyboard is open', () => {
    expect(visibleViewportHeight(844, { height: 480, scale: 1 })).toBe(480);
  });

  it('never reports more than the layout viewport', () => {
    expect(visibleViewportHeight(844, { height: 1200, scale: 1 })).toBe(844);
  });

  it('ignores pinch-zoom, where the visual viewport shrinks on purpose', () => {
    expect(visibleViewportHeight(844, { height: 420, scale: 2 })).toBeNull();
  });

  it('falls back to the layout viewport when visualViewport is missing or unusable', () => {
    expect(visibleViewportHeight(844, null)).toBeNull();
    expect(visibleViewportHeight(844, undefined)).toBeNull();
    expect(visibleViewportHeight(844, { height: 0, scale: 1 })).toBeNull();
    expect(visibleViewportHeight(844, { height: Number.NaN, scale: 1 })).toBeNull();
    expect(visibleViewportHeight(0, { height: 480, scale: 1 })).toBeNull();
  });
});

describe('syncViewportHeight', () => {
  it('writes the visible height into the shell CSS variable', () => {
    const { win, style } = windowStub(844, { height: 480.7, scale: 1 });
    syncViewportHeight(win);
    // Rounded down so a sub-pixel viewport never leaves the shell overflowing.
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('480px');
  });

  it('keeps the full height while the keyboard is closed', () => {
    const { win, style } = windowStub(844, { height: 844, scale: 1 });
    syncViewportHeight(win);
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('844px');
  });

  it('drops the variable when the visual viewport must not drive the layout', () => {
    const { win, style } = windowStub(844, { height: 420, scale: 2 });
    style.values.set(VIEWPORT_HEIGHT_VAR, '844px');
    syncViewportHeight(win);
    expect(style.values.has(VIEWPORT_HEIGHT_VAR)).toBe(false);
  });
});

describe('installViewportHeightSync', () => {
  function hostStub() {
    const { win, style } = windowStub(844, { height: 844, scale: 1 });
    const windowListeners = new Map<string, Set<() => void>>();
    const viewportListeners = new Map<string, Set<() => void>>();
    const listen = (store: Map<string, Set<() => void>>) => (type: string, listener: () => void) => {
      const set = store.get(type) ?? new Set<() => void>();
      set.add(listener);
      store.set(type, set);
    };
    const unlisten = (store: Map<string, Set<() => void>>) => (type: string, listener: () => void) => {
      store.get(type)?.delete(listener);
    };
    const viewport = {
      height: 844,
      scale: 1,
      addEventListener: listen(viewportListeners),
      removeEventListener: unlisten(viewportListeners),
    };
    const host: ViewportHeightHost = {
      innerHeight: 844,
      visualViewport: viewport,
      document: win.document,
      addEventListener: listen(windowListeners),
      removeEventListener: unlisten(windowListeners),
    };
    const emit = (store: Map<string, Set<() => void>>, type: string) => {
      for (const listener of store.get(type) ?? []) listener();
    };
    return { host, style, viewport, windowListeners, viewportListeners, emit };
  }

  it('syncs on install and again whenever the keyboard opens or closes', () => {
    const { host, style, viewport, emit, viewportListeners } = hostStub();
    installViewportHeightSync(host);
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('844px');

    viewport.height = 480;
    emit(viewportListeners, 'resize');
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('480px');

    viewport.height = 844;
    emit(viewportListeners, 'resize');
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('844px');
  });

  it('stops listening once torn down', () => {
    const { host, style, viewport, emit, windowListeners, viewportListeners } = hostStub();
    const teardown = installViewportHeightSync(host);
    teardown();
    viewport.height = 480;
    emit(viewportListeners, 'resize');
    emit(windowListeners, 'resize');
    expect(style.values.get(VIEWPORT_HEIGHT_VAR)).toBe('844px');
  });
});
