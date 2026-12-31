import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@brook/contracts';
import {
  conversationMatchesQuery,
  filterConversations,
  groupConversationsByRecency,
  normalizeQuery,
} from '../src/pages/conversations/conversationSearch';

function summary(
  id: string,
  title: string,
  updatedAt: string,
  target: ConversationSummary['target'] = null,
): ConversationSummary {
  return {
    id,
    title,
    runtime: 'fake',
    target,
    projects: [],
    created_at: updatedAt,
    updated_at: updatedAt,
    message_count: 0,
    running: false,
  };
}

describe('normalizeQuery', () => {
  it('trims and lowercases', () => {
    expect(normalizeQuery('  Layout  ')).toBe('layout');
    expect(normalizeQuery('   ')).toBe('');
  });
});

describe('conversationMatchesQuery', () => {
  const conversation = summary('conv-aaaaaaaa', 'Refactor the layout', '2026-12-31T10:00:00.000Z', {
    kind: 'workflow',
    id: 'wf_1',
    name: 'Release Flow',
    revision: 1,
  });

  it('matches the title case-insensitively', () => {
    expect(conversationMatchesQuery(conversation, 'layout')).toBe(true);
    expect(conversationMatchesQuery(conversation, 'LAYOUT')).toBe(true);
  });

  it('matches the target name', () => {
    expect(conversationMatchesQuery(conversation, 'release')).toBe(true);
  });

  it('returns false when nothing matches', () => {
    expect(conversationMatchesQuery(conversation, 'nope')).toBe(false);
  });

  it('matches everything for an empty query', () => {
    expect(conversationMatchesQuery(conversation, '')).toBe(true);
  });
});

describe('filterConversations', () => {
  const conversations = [
    summary('conv-aaaaaaaa', 'Refactor the layout', '2026-12-31T10:00:00.000Z', {
      kind: 'workflow',
      id: 'wf_1',
      name: 'Release Flow',
      revision: 1,
    }),
    summary('conv-bbbbbbbb', 'E2E Project One', '2026-12-30T10:00:00.000Z', null),
    summary('conv-cccccccc', 'Another chat', '2026-12-29T10:00:00.000Z', {
      kind: 'blueprint',
      id: 'bp_1',
      name: 'Layout Blueprint',
      revision: 2,
    }),
  ];

  it('filters by title or target name while keeping the incoming order', () => {
    expect(filterConversations(conversations, 'layout').map((c) => c.id)).toEqual([
      'conv-aaaaaaaa',
      'conv-cccccccc',
    ]);
  });

  it('matches target names case-insensitively', () => {
    expect(filterConversations(conversations, 'RELEASE').map((c) => c.id)).toEqual([
      'conv-aaaaaaaa',
    ]);
  });

  it('returns every conversation in order for an empty or whitespace query', () => {
    expect(filterConversations(conversations, '').map((c) => c.id)).toEqual([
      'conv-aaaaaaaa',
      'conv-bbbbbbbb',
      'conv-cccccccc',
    ]);
    expect(filterConversations(conversations, '   ').map((c) => c.id)).toEqual([
      'conv-aaaaaaaa',
      'conv-bbbbbbbb',
      'conv-cccccccc',
    ]);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterConversations(conversations, 'zzz')).toEqual([]);
  });

  it('does not mutate the input array', () => {
    const copy = [...conversations];
    filterConversations(conversations, 'layout');
    expect(conversations).toEqual(copy);
  });
});

describe('groupConversationsByRecency', () => {
  const now = new Date(2026, 11, 31, 12, 0, 0).getTime(); // 31 Dec 2026, 12:00 local time
  const date = (daysAgo: number) =>
    new Date(2026, 11, 31 - daysAgo, 9, 0, 0).toISOString();

  it('groups into Today, Previous 7 days and Older while keeping item order', () => {
    const conversations = [
      summary('conv-old1', 'Old one', date(30)),
      summary('conv-today1', 'Today one', date(0)),
      summary('conv-week1', 'Week one', date(3)),
      summary('conv-today2', 'Today two', date(0)),
      summary('conv-week2', 'Week two', date(6)),
      summary('conv-old2', 'Old two', date(60)),
    ];
    const groups = groupConversationsByRecency(conversations, now);
    expect(groups.map((group) => group.label)).toEqual(['Today', 'Previous 7 days', 'Older']);
    expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
      ['conv-today1', 'conv-today2'],
      ['conv-week1', 'conv-week2'],
      ['conv-old1', 'conv-old2'],
    ]);
  });

  it('drops empty groups', () => {
    const groups = groupConversationsByRecency(
      [summary('conv-today1', 'Today one', date(0)), summary('conv-week1', 'Week one', date(4))],
      now,
    );
    expect(groups.map((group) => group.label)).toEqual(['Today', 'Previous 7 days']);
  });

  it('returns no groups for an empty list', () => {
    expect(groupConversationsByRecency([], now)).toEqual([]);
  });
});
