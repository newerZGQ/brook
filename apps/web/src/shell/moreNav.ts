export type MoreGroupId = 'workspace' | 'library' | 'system';

export interface MoreNavItem {
  readonly to: string;
  readonly label: string;
}

export interface MoreNavGroup {
  readonly id: MoreGroupId;
  readonly label: 'Workspace' | 'Library' | 'System';
  readonly items: readonly MoreNavItem[];
}

/**
 * The twelve destinations that used to live in the top bar (everything except
 * Conversations). DOM order == group order == PRD §3.3 table.
 */
export const MORE_NAV_GROUPS: readonly MoreNavGroup[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { to: '/board', label: 'Board' },
      { to: '/projects', label: 'Projects' },
      { to: '/triggers', label: 'Triggers' },
      { to: '/inbox', label: 'Inbox' },
      { to: '/workers', label: 'Workers' },
    ],
  },
  {
    id: 'library',
    label: 'Library',
    items: [
      { to: '/blueprints', label: 'Blueprints' },
      { to: '/workflows', label: 'Workflows' },
      { to: '/agents', label: 'Agents' },
      { to: '/skills', label: 'Skills' },
      { to: '/mcp', label: 'MCP' },
      { to: '/context', label: 'Context' },
    ],
  },
  {
    id: 'system',
    label: 'System',
    items: [{ to: '/settings', label: 'Settings' }],
  },
];

export function findMoreNavItem(to: string): MoreNavItem | undefined {
  for (const group of MORE_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.to === to) return item;
    }
  }
  return undefined;
}

/** Longest prefix match: /projects/prj_abc -> /projects, /workflows/wf_x -> /workflows. */
export function matchMoreNavItem(pathname: string): MoreNavItem | undefined {
  let best: MoreNavItem | undefined;
  for (const group of MORE_NAV_GROUPS) {
    for (const item of group.items) {
      if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        if (!best || item.to.length > best.to.length) best = item;
      }
    }
  }
  return best;
}
