import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.closest('[hidden]') && element.getAttribute('aria-hidden') !== 'true',
  );
}

/**
 * Moves focus into a panel when it opens, traps Tab while it is modal and
 * restores focus to the trigger when it closes (as long as focus did not move
 * to another focusable element outside the panel).
 */
export function usePanelFocus(args: {
  open: boolean;
  modal: boolean;
  panelRef: RefObject<HTMLElement>;
  triggerRef: RefObject<HTMLElement>;
  /**
   * Initial focus target. `autofocus` prefers the `[data-panel-autofocus]`
   * element and otherwise the first focusable element; `panel` focuses the
   * panel container itself, so a panel that contains a text field does not put
   * the caret in it (and does not raise the on-screen keyboard on touch
   * devices) just because it was opened.
   */
  initialFocus?: 'autofocus' | 'panel';
}): void {
  const { open, modal, panelRef, triggerRef, initialFocus = 'autofocus' } = args;
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const panel = panelRef.current;
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      if (!panel) return;
      if (initialFocus === 'panel') {
        panel.focus();
        return;
      }
      const autofocus = panel.querySelector<HTMLElement>('[data-panel-autofocus]');
      const target = autofocus ?? getFocusableElements(panel)[0] ?? panel;
      target.focus();
      return;
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const active = document.activeElement;
      const insidePanel = panel ? Boolean(active && panel.contains(active)) : false;
      const onBody = !active || active === document.body || !document.contains(active);
      if (insidePanel || onBody) {
        triggerRef.current?.focus();
      }
    }
  }, [open, panelRef, triggerRef, initialFocus]);

  useEffect(() => {
    if (!open || !modal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = getFocusableElements(panel);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const outside = !active || !panel.contains(active);
      if (event.shiftKey) {
        if (outside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (outside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, modal, panelRef]);

  // Restore focus when the panel unmounts while open (e.g. breakpoint change).
  useEffect(
    () => () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        triggerRef.current?.focus();
      }
    },
    [triggerRef],
  );
}

/** Calls onOutside when a pointer press lands outside all insideRefs. */
export function useOutsidePointerClose(args: {
  open: boolean;
  insideRefs: ReadonlyArray<RefObject<HTMLElement>>;
  onOutside(): void;
}): void {
  const { open, insideRefs, onOutside } = args;
  const insideRefsRef = useRef(insideRefs);
  insideRefsRef.current = insideRefs;
  const onOutsideRef = useRef(onOutside);
  onOutsideRef.current = onOutside;

  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      const inside = insideRefsRef.current.some(
        (ref) => ref.current !== null && ref.current.contains(target),
      );
      if (!inside) onOutsideRef.current();
    };
    // Close after the pointer sequence settles so focus restoration is not undone by
    // the browser's default focus handling for the clicked element.
    document.addEventListener('click', handler, true);
    return () => document.removeEventListener('click', handler, true);
  }, [open]);
}
