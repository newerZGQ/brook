import { useCallback, useState } from 'react';
import { useMediaQuery } from '../hooks';
import {
  LAYOUT_KEYS,
  clearLayoutKeys,
  readStoredFlag,
  serializeFlag,
  writeStoredFlag,
  type StoredFlag,
} from './layoutStorage';

export type ShellBreakpoint = 'wide' | 'compact' | 'narrow';

/**
 * single JS source of the shell breakpoints. Keep in sync with the shell
 * media queries in styles.css (see the "--shell-*" block at the end of the file).
 * <=760 narrow (matches the existing useMediaQuery('(max-width: 760px)')),
 * 761-1179 compact, >=1180 wide.
 */
export function useShellBreakpoint(): ShellBreakpoint {
  const narrow = useMediaQuery('(max-width: 760px)');
  const compact = useMediaQuery('(max-width: 1179px)');
  return narrow ? 'narrow' : compact ? 'compact' : 'wide';
}

export interface LayoutPreferences {
  breakpoint: ShellBreakpoint;
  /** Right sidebar collapsed: stored record wins over the breakpoint default. */
  rightCollapsed: boolean;
  setRightCollapsed(next: boolean): void;
  /** Left rail collapsed to the icon rail (FR-10). */
  leftCollapsed: boolean;
  setLeftCollapsed(next: boolean): void;
  /** Removes every layout key and returns to the breakpoint defaults. */
  resetLayout(): void;
}

export function useLayoutPreferences(breakpoint: ShellBreakpoint): LayoutPreferences {
  const [storedRight, setStoredRight] = useState<StoredFlag | null>(() =>
    readStoredFlag(LAYOUT_KEYS.rightSidebarCollapsed),
  );
  const [storedLeft, setStoredLeft] = useState<StoredFlag | null>(() =>
    readStoredFlag(LAYOUT_KEYS.leftRailCollapsed),
  );

  const rightCollapsed =
    storedRight !== null ? storedRight === '1' : breakpoint === 'compact';
  const leftCollapsed = storedLeft === '1';

  const setRightCollapsed = useCallback((next: boolean) => {
    const value = serializeFlag(next);
    writeStoredFlag(LAYOUT_KEYS.rightSidebarCollapsed, value);
    setStoredRight(value);
  }, []);

  const setLeftCollapsed = useCallback((next: boolean) => {
    const value = serializeFlag(next);
    writeStoredFlag(LAYOUT_KEYS.leftRailCollapsed, value);
    setStoredLeft(value);
  }, []);

  const resetLayout = useCallback(() => {
    clearLayoutKeys();
    setStoredRight(null);
    setStoredLeft(null);
  }, []);

  return {
    breakpoint,
    rightCollapsed,
    setRightCollapsed,
    leftCollapsed,
    setLeftCollapsed,
    resetLayout,
  };
}
