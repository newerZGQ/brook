import { describe, expect, it } from 'vitest';
import {
  LAYOUT_KEYS,
  parseRecentRoutes,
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

describe('parseRecentRoutes', () => {
  it('reads at most three distinct routes starting with a slash', () => {
    expect(parseRecentRoutes(JSON.stringify(['/mcp', '/settings', '/projects', '/inbox']))).toEqual(
      ['/mcp', '/settings', '/projects'],
    );
    expect(parseRecentRoutes(JSON.stringify(['/mcp', '/mcp', '/settings']))).toEqual([
      '/mcp',
      '/settings',
    ]);
  });

  it('rejects anything that is not a valid JSON array of routes', () => {
    expect(parseRecentRoutes(null)).toEqual([]);
    expect(parseRecentRoutes('not-json')).toEqual([]);
    expect(parseRecentRoutes(JSON.stringify({ routes: ['/mcp'] }))).toEqual([]);
    expect(parseRecentRoutes(JSON.stringify(['https://example.com', 42, '/mcp']))).toEqual([
      '/mcp',
    ]);
  });
});

describe('LAYOUT_KEYS', () => {
  it('keeps the historical right sidebar key name', () => {
    expect(LAYOUT_KEYS.rightSidebarCollapsed).toBe('brook.conversations.sidebar.collapsed');
    expect(LAYOUT_KEYS.leftRailCollapsed).toBe('brook.shell.leftRail.collapsed');
    expect(LAYOUT_KEYS.moreRecent).toBe('brook.shell.more.recent');
  });
});
