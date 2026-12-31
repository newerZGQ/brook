import { describe, expect, it } from 'vitest';
import {
  LAYOUT_KEYS,
  parseStoredFlag,
  serializeFlag,
} from '../src/shell/layoutStorage';

describe('parseStoredFlag', () => {
  it('accepts only 0 and 1', () => {
    expect(parseStoredFlag('1')).toBe('1');
    expect(parseStoredFlag('0')).toBe('0');
  });

  it('treats every other value as no record', () => {
    expect(parseStoredFlag('yes')).toBeNull();
    expect(parseStoredFlag('')).toBeNull();
    expect(parseStoredFlag(null)).toBeNull();
    expect(parseStoredFlag(undefined)).toBeNull();
  });
});

describe('serializeFlag', () => {
  it('maps booleans to 1 and 0', () => {
    expect(serializeFlag(true)).toBe('1');
    expect(serializeFlag(false)).toBe('0');
  });
});

describe('LAYOUT_KEYS', () => {
  it('keeps the historical right sidebar key name', () => {
    expect(LAYOUT_KEYS.rightSidebarCollapsed).toBe('brook.conversations.sidebar.collapsed');
    expect(LAYOUT_KEYS.leftRailCollapsed).toBe('brook.shell.leftRail.collapsed');
  });

  it('does not include the removed More recent key', () => {
    expect(Object.keys(LAYOUT_KEYS).sort()).toEqual([
      'leftRailCollapsed',
      'rightSidebarCollapsed',
    ]);
    expect(Object.values(LAYOUT_KEYS)).not.toContain('brook.shell.more.recent');
  });
});
