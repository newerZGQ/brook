import { describe, expect, it } from 'vitest';
import {
  isEditableTarget,
  resolveShellShortcut,
  type ShortcutEventLike,
} from '../src/shell/useShellShortcuts';

function event(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
  return {
    key: 'k',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    defaultPrevented: false,
    target: { tagName: 'BODY' },
    ...overrides,
  };
}

describe('isEditableTarget', () => {
  it('is true for input, textarea, select and contenteditable targets', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('is false for ordinary elements and null', () => {
    expect(isEditableTarget({ tagName: 'BODY' })).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('resolveShellShortcut', () => {
  it('resolves Cmd/Ctrl+K to focusSearch', () => {
    expect(resolveShellShortcut(event({ key: 'k', ctrlKey: true }))).toBe('focusSearch');
    expect(resolveShellShortcut(event({ key: 'k', metaKey: true }))).toBe('focusSearch');
  });

  it('resolves Cmd/Ctrl+B to toggleLeft', () => {
    expect(resolveShellShortcut(event({ key: 'b', ctrlKey: true }))).toBe('toggleLeft');
    expect(resolveShellShortcut(event({ key: 'B', metaKey: true }))).toBe('toggleLeft');
  });

  it('resolves Cmd/Ctrl+\\ to toggleRight', () => {
    expect(resolveShellShortcut(event({ key: '\\', ctrlKey: true }))).toBe('toggleRight');
    expect(resolveShellShortcut(event({ key: '\\', metaKey: true }))).toBe('toggleRight');
  });

  it('ignores events without a command modifier, with Alt, or already handled', () => {
    expect(resolveShellShortcut(event({ key: 'k' }))).toBeNull();
    expect(resolveShellShortcut(event({ key: 'k', ctrlKey: true, altKey: true }))).toBeNull();
    expect(
      resolveShellShortcut(event({ key: 'k', ctrlKey: true, defaultPrevented: true })),
    ).toBeNull();
  });

  it('ignores shortcuts while typing in an editable element', () => {
    const textarea = { tagName: 'TEXTAREA' };
    expect(resolveShellShortcut(event({ key: 'b', ctrlKey: true, target: textarea }))).toBeNull();
    expect(resolveShellShortcut(event({ key: '\\', ctrlKey: true, target: textarea }))).toBeNull();
    expect(resolveShellShortcut(event({ key: 'k', ctrlKey: true, target: textarea }))).toBeNull();
    const editable = { tagName: 'DIV', isContentEditable: true };
    expect(resolveShellShortcut(event({ key: 'b', ctrlKey: true, target: editable }))).toBeNull();
  });

  it('returns null for unrelated keys', () => {
    expect(resolveShellShortcut(event({ key: 'x', ctrlKey: true }))).toBeNull();
  });
});
