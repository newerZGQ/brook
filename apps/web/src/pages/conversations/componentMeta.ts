import type { ComponentType, ConversationTargetKind } from '@brook/contracts';

/** Secondary tab order inside the Component tab (fixed). */
export const COMPONENT_TAB_ORDER: ComponentType[] = [
  'blueprint',
  'workflow',
  'agent',
  'skill',
  'mcp',
  'context',
  'worker',
];

export const COMPONENT_TAB_LABELS: Record<ComponentType, string> = {
  blueprint: 'Blueprint',
  workflow: 'Workflow',
  agent: 'Agent',
  skill: 'Skill',
  mcp: 'MCP',
  context: 'Context',
  worker: 'Worker',
};

export function componentTabLabel(type: ComponentType): string {
  return COMPONENT_TAB_LABELS[type];
}

export function componentEntityLabel(type: ComponentType): string {
  switch (type) {
    case 'blueprint':
      return 'Blueprint';
    case 'workflow':
      return 'Workflow';
    case 'agent':
      return 'Agent';
    case 'skill':
      return 'Skill';
    case 'mcp':
      return 'MCP server';
    case 'context':
      return 'Context';
    case 'worker':
      return 'Worker';
  }
}

export function targetKindLabel(kind: ConversationTargetKind): string {
  return kind === 'blueprint' ? 'Blueprint' : 'Workflow';
}

/** Existing editor page for each component type. */
export function componentEditorPath(type: ComponentType, id: string): string {
  switch (type) {
    case 'blueprint':
      return `/blueprints/${encodeURIComponent(id)}`;
    case 'workflow':
      return `/workflows/${encodeURIComponent(id)}`;
    case 'agent':
      return `/agents/${encodeURIComponent(id)}`;
    case 'skill':
      return '/skills';
    case 'mcp':
      return '/mcp';
    case 'context':
      return '/context';
    case 'worker':
      return '/workers';
  }
}
