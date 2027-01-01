/**
 * Page-level reduce-motion preference for /board.
 *
 * The stored key is NOT part of LAYOUT_KEYS (layout-storage.test.ts keeps two
 * keys); reads/writes reuse the try/catch wrapped helpers so a blocked
 * localStorage never breaks the page. The system `prefers-reduced-motion`
 * setting always wins and disables the toggle.
 */
import { useState } from 'react';
import { useMediaQuery } from '../../hooks';
import { readStoredFlag, serializeFlag, writeStoredFlag } from '../../shell/layoutStorage';

export const BOARD_MOTION_KEY = 'brook.board.reduceMotion';

export interface BoardMotion {
  /** Effective value = system preference OR page toggle. */
  reduced: boolean;
  /** System asks for reduced motion (toggle is disabled + shows the system title). */
  systemReduced: boolean;
  /** Current value of the page switch (aria-pressed). */
  pressed: boolean;
  toggle(): void;
}

export function useBoardMotion(): BoardMotion {
  const systemReduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [storedReduced, setStoredReduced] = useState<boolean>(
    () => readStoredFlag(BOARD_MOTION_KEY) === '1',
  );
  const reduced = systemReduced || storedReduced;
  const toggle = () => {
    if (systemReduced) return;
    // Persist outside the state updater so the updater stays a pure function
    // (React may call it twice under StrictMode).
    const next = !storedReduced;
    writeStoredFlag(BOARD_MOTION_KEY, serializeFlag(next));
    setStoredReduced(next);
  };
  return { reduced, systemReduced, pressed: reduced, toggle };
}
