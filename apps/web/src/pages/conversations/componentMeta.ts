import type { ConversationTargetKind } from '@brook/contracts';

export function targetKindLabel(kind: ConversationTargetKind): string {
  return kind === 'blueprint' ? 'Blueprint' : 'Workflow';
}
