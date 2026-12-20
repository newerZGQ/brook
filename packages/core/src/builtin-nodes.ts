import type { NodeDefinition } from '@brook/contracts';

/**
 * Built-in reusable nodes installed into a fresh application data
 * directory. They cover the three pass methods and can be edited or duplicated
 * like user-created nodes.
 */
export const BUILTIN_NODES: NodeDefinition[] = [
  {
    schema: 'node/v1',
    id: 'owner-submit',
    name: 'Owner Submit',
    revision: 1,
    description: 'A human step: the owner prepares the outputs and submits the node.',
    pass_method: 'owner_submit',
    inputs: [],
    outputs: [],
  },
  {
    schema: 'node/v1',
    id: 'ai-draft',
    name: 'AI Draft',
    revision: 2,
    description: 'An AI worker drafts the node output from the declared inputs.',
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [{ path: 'artifacts/draft.md', required: true }],
    ai: {
      agent: 'fake',
      prompt: 'Draft the deliverable for this stage from the declared inputs and write it to artifacts/draft.md.',
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'node/v1',
    id: 'review',
    name: 'Review',
    revision: 1,
    description: 'A human review gate. Configure the rework target on the workflow node.',
    pass_method: 'review',
    inputs: [],
    outputs: [],
  },
];
