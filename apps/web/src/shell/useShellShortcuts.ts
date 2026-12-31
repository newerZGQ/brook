import { useEffect, useRef } from 'react';

export type ShellShortcut = 'focusSearch' | 'toggleLeft' | 'toggleRight';

export interface EditableTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
}

export interface ShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
  target: EventTarget | EditableTargetLike | null;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** input / textarea / select / contenteditable -> true (never intercept typing). */
export function isEditableTarget(target: EventTarget | EditableTargetLike | null): boolean {
  if (!target) return false;
  const element = target as EditableTargetLike;
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (EDITABLE_TAGS.has(tag)) return true;
  return element.isContentEditable === true;
}

/**
 * Pure decision: Cmd/Ctrl+K -> focusSearch, Cmd/Ctrl+B -> toggleLeft,
 * Cmd/Ctrl+\ -> toggleRight. Editable targets, defaultPrevented, Alt and
 * modifier-less key presses resolve to null.
 */
export function resolveShellShortcut(event: ShortcutEventLike): ShellShortcut | null {
  if (event.defaultPrevented) return null;
  if (!(event.metaKey || event.ctrlKey)) return null;
  if (event.altKey) return null;
  if (isEditableTarget(event.target)) return null;
  const key = event.key.toLowerCase();
  if (key === 'k') return 'focusSearch';
  if (key === 'b') return 'toggleLeft';
  if (key === '\\') return 'toggleRight';
  return null;
}

export function useShellShortcuts(handlers: {
  focusSearch(): void;
  toggleLeft(): void;
  toggleRight(): void;
}): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = resolveShellShortcut(event);
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === 'focusSearch') handlersRef.current.focusSearch();
      else if (shortcut === 'toggleLeft') handlersRef.current.toggleLeft();
      else handlersRef.current.toggleRight();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
