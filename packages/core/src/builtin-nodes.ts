import type { NodeDefinition } from '@brook/contracts';

/**
 * Built-in reusable nodes installed into a fresh application data
 * directory. They cover the three pass methods and the nodes used by the
 * built-in Requirements Development workflow.
 */
export const BUILTIN_NODES: NodeDefinition[] = [
  {
    schema: 'node/v1',
    id: 'owner-submit',
    name: 'Owner Submit',
    revision: 2,
    description: 'A human step: the owner prepares the workspace files and submits the node.',
    pass_method: 'owner_submit',
    inputs: [],
  },
  {
    schema: 'node/v1',
    id: 'ai-draft',
    name: 'AI Draft',
    revision: 3,
    description: 'An AI worker prepares workspace files from the declared inputs.',
    pass_method: 'ai_ready',
    inputs: [],
    ai: {
      agent: 'fake',
      prompt: 'Draft the deliverable for this stage from the declared inputs and write it to artifacts/draft.md.',
      skills: [],
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'node/v1',
    id: 'review',
    name: 'Review',
    revision: 2,
    description: 'A human review gate. Configure the rework target on the workflow node.',
    pass_method: 'review',
    inputs: [],
  },
  {
    schema: 'node/v1',
    id: 'requirement-intake',
    name: 'Requirement Intake',
    revision: 2,
    description: 'Owner intake of the requirement notes and supporting context.',
    pass_method: 'owner_submit',
    inputs: [
      {
        path: 'inputs/requirement-notes.md',
        required: true,
        description: 'Requirement notes describing users, goals, and constraints',
      },
      { path: 'inputs/', required: false, description: 'Additional context files' },
    ],
  },
  {
    schema: 'node/v1',
    id: 'prd-draft',
    name: 'PRD Draft',
    revision: 2,
    description: 'Draft the PRD from the requirement brief and declared context.',
    pass_method: 'ai_ready',
    inputs: [
      {
        path: 'artifacts/requirement-brief.md',
        required: true,
        description: 'Requirement brief prepared by Requirement Intake',
      },
      { path: 'inputs/', required: false, description: 'Additional context files' },
    ],
    ai: {
      agent: 'fake',
      model: 'fake-product-writer',
      prompt:
        'Draft the PRD from the Requirement Brief and declared context. Write the complete PRD to artifacts/prd.md.',
      skills: [],
      retries: 2,
      timeout_seconds: 1800,
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'node/v1',
    id: 'prd-review',
    name: 'PRD Review',
    revision: 2,
    description: 'Owner review of the PRD.',
    pass_method: 'review',
    inputs: [
      { path: 'artifacts/prd.md', required: true, description: 'PRD draft to review' },
    ],
  },
  {
    schema: 'node/v1',
    id: 'technical-design',
    name: 'Technical Design',
    revision: 2,
    description: 'Draft the technical design from the PRD.',
    pass_method: 'ai_ready',
    inputs: [
      { path: 'artifacts/prd.md', required: true, description: 'Approved PRD' },
    ],
    ai: {
      agent: 'fake',
      model: 'fake-engineering',
      prompt:
        'Draft the Technical Design from the PRD. Write it to artifacts/technical-design.md.',
      skills: [],
      retries: 2,
      timeout_seconds: 1800,
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'node/v1',
    id: 'technical-review',
    name: 'Technical Review',
    revision: 2,
    description: 'Owner review of the technical design.',
    pass_method: 'review',
    inputs: [
      {
        path: 'artifacts/technical-design.md',
        required: true,
        description: 'Technical design to review',
      },
    ],
  },
  {
    schema: 'node/v1',
    id: 'final-approval',
    name: 'Final Approval',
    revision: 2,
    description: 'Owner final approval of the PRD and technical design.',
    pass_method: 'review',
    inputs: [
      { path: 'artifacts/prd.md', required: true, description: 'Final PRD' },
      {
        path: 'artifacts/technical-design.md',
        required: true,
        description: 'Final technical design',
      },
    ],
  },
];
