import type { ConversationSummary } from '@brook/contracts';

export interface ConversationGroup {
  key: 'today' | 'week' | 'older';
  label: 'Today' | 'Previous 7 days' | 'Older';
  items: ConversationSummary[];
}

/** Lowercase + trim; an empty string means "do not filter". */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Case-insensitive substring match against title and target name. Pure, no network. */
export function conversationMatchesQuery(
  conversation: ConversationSummary,
  normalizedQuery: string,
): boolean {
  const needle = normalizedQuery.trim().toLowerCase();
  if (!needle) return true;
  if (conversation.title.toLowerCase().includes(needle)) return true;
  const targetName = conversation.target?.name;
  return targetName ? targetName.toLowerCase().includes(needle) : false;
}

/** Keeps the incoming order (the server already sorts by updated_at descending). */
export function filterConversations(
  conversations: readonly ConversationSummary[],
  query: string,
): ConversationSummary[] {
  const normalized = normalizeQuery(query);
  if (!normalized) return [...conversations];
  return conversations.filter((conversation) =>
    conversationMatchesQuery(conversation, normalized),
  );
}

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Groups by updated_at relative to `now`: Today (same local calendar day),
 * Previous 7 days (within the last 7 days, not today) and Older. Empty groups
 * are dropped and the incoming order is preserved inside each group.
 */
export function groupConversationsByRecency(
  conversations: readonly ConversationSummary[],
  now: number,
): ConversationGroup[] {
  const todayStart = startOfLocalDay(now);
  const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000;
  const buckets: Record<ConversationGroup['key'], ConversationSummary[]> = {
    today: [],
    week: [],
    older: [],
  };

  for (const conversation of conversations) {
    const updated = new Date(conversation.updated_at).getTime();
    if (Number.isNaN(updated)) {
      buckets.older.push(conversation);
    } else if (updated >= todayStart) {
      buckets.today.push(conversation);
    } else if (updated >= weekStart) {
      buckets.week.push(conversation);
    } else {
      buckets.older.push(conversation);
    }
  }

  const groups: ConversationGroup[] = [
    { key: 'today', label: 'Today', items: buckets.today },
    { key: 'week', label: 'Previous 7 days', items: buckets.week },
    { key: 'older', label: 'Older', items: buckets.older },
  ];
  return groups.filter((group) => group.items.length > 0);
}
