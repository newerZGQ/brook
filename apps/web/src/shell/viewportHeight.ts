/**
 * The shell is glued to the area the owner can actually see. On phones that
 * area shrinks while the soft keyboard is open without changing the layout
 * viewport: iOS Safari ignores `interactive-widget`, Chrome defaults to
 * `resizes-visual`. The browser then pans the page to reveal the focused
 * composer, which drags the top toolbar (`position: relative` on the
 * conversation route) out of sight. Mirroring `window.visualViewport` into a
 * CSS variable lets `.app-shell` shrink instead — see styles.css.
 */
export const VIEWPORT_HEIGHT_VAR = '--shell-viewport-h';

export interface VisualViewportLike {
  height: number;
  scale?: number;
}

export interface ViewportHeightTarget {
  innerHeight: number;
  visualViewport?: VisualViewportLike | null;
}

export interface ViewportHeightDocument {
  documentElement: {
    style: {
      setProperty(name: string, value: string): void;
      removeProperty(name: string): void;
    };
  };
}

export interface ViewportHeightWindow extends ViewportHeightTarget {
  document: ViewportHeightDocument;
}

export interface ViewportHeightHost extends ViewportHeightWindow {
  visualViewport?: (VisualViewportLike & {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  }) | null;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/**
 * Pure: height (CSS px) of the visible viewport, or null when the visual
 * viewport must not drive the layout (pinch-zoom, missing API, bogus values).
 * The layout viewport is the upper bound, so the shell can never be taller
 * than the page it is laid out in.
 */
export function visibleViewportHeight(
  layoutHeight: number,
  viewport: VisualViewportLike | null | undefined,
): number | null {
  if (!viewport) return null;
  if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return null;
  if (!Number.isFinite(viewport.height) || viewport.height <= 0) return null;
  // Pinch-zoom shrinks the visual viewport on purpose: keep the layout viewport then.
  const scale = viewport.scale ?? 1;
  if (!Number.isFinite(scale) || Math.abs(scale - 1) > 0.01) return null;
  return Math.min(viewport.height, layoutHeight);
}

/** Mirror the visible viewport height into `--shell-viewport-h`; drop it when it must not drive. */
export function syncViewportHeight(win: ViewportHeightWindow): void {
  const style = win.document.documentElement.style;
  const height = visibleViewportHeight(win.innerHeight, win.visualViewport);
  if (height === null) {
    style.removeProperty(VIEWPORT_HEIGHT_VAR);
    return;
  }
  // Round down so a sub-pixel viewport never leaves the shell overflowing it.
  style.setProperty(VIEWPORT_HEIGHT_VAR, `${Math.floor(height)}px`);
}

/**
 * Keep the shell glued to the visible area across rotations and keyboard
 * changes. Returns the teardown function; the app installs it once for the
 * lifetime of the page.
 */
export function installViewportHeightSync(win: ViewportHeightHost = window): () => void {
  const update = () => syncViewportHeight(win);
  const viewport = win.visualViewport;
  update();
  win.addEventListener('resize', update);
  win.addEventListener('orientationchange', update);
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);
  return () => {
    win.removeEventListener('resize', update);
    win.removeEventListener('orientationchange', update);
    viewport?.removeEventListener('resize', update);
    viewport?.removeEventListener('scroll', update);
  };
}
