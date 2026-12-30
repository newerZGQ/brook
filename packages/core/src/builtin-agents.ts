import type { AgentDefinition } from '@brook/contracts';

/**
 * Built-in reusable agents installed into a fresh application data
 * directory. They cover the three pass methods and the agents used by the
 * built-in Requirements Development workflow.
 */
export const BUILTIN_AGENTS: AgentDefinition[] = [
  {
    schema: 'agent/v1',
    id: 'owner-submit',
    name: 'Owner Submit',
    revision: 2,
    description: 'A human step: the owner prepares the workspace files and submits the agent.',
    pass_method: 'owner_submit',
    inputs: [],
    outputs: [],
  },
  {
    schema: 'agent/v1',
    id: 'ai-draft',
    name: 'AI Draft',
    revision: 4,
    description: 'An AI worker prepares workspace files from the declared inputs.',
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [{ path: 'artifacts/draft.md', description: 'Draft deliverable' }],
    ai: {
      agent: 'fake',
      prompt: 'Draft the deliverable for this stage from the declared inputs and write it to artifacts/draft.md.',
      skills: [],
      mcp: [],
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'agent/v1',
    id: 'review',
    name: 'Review',
    revision: 2,
    description: 'A human review gate. The owner approves or rejects the work.',
    pass_method: 'review',
    inputs: [],
    outputs: [],
  },
  {
    schema: 'agent/v1',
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
    outputs: [],
  },
  {
    schema: 'agent/v1',
    id: 'prd-draft',
    name: 'PRD Draft',
    revision: 3,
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
    outputs: [{ path: 'artifacts/prd.md', description: 'PRD draft' }],
    ai: {
      agent: 'fake',
      model: 'fake-product-writer',
      prompt:
        'Draft the PRD from the Requirement Brief and declared context. Write the complete PRD to artifacts/prd.md.',
      skills: [],
      mcp: [],
      timeout_seconds: 1800,
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'agent/v1',
    id: 'prd-review',
    name: 'PRD Review',
    revision: 2,
    description: 'Owner review of the PRD.',
    pass_method: 'review',
    inputs: [
      { path: 'artifacts/prd.md', required: true, description: 'PRD draft to review' },
    ],
    outputs: [],
  },
  {
    schema: 'agent/v1',
    id: 'technical-design',
    name: 'Technical Design',
    revision: 3,
    description: 'Draft the technical design from the PRD.',
    pass_method: 'ai_ready',
    inputs: [
      { path: 'artifacts/prd.md', required: true, description: 'Approved PRD' },
    ],
    outputs: [{ path: 'artifacts/technical-design.md', description: 'Technical design' }],
    ai: {
      agent: 'fake',
      model: 'fake-engineering',
      prompt:
        'Draft the Technical Design from the PRD. Write it to artifacts/technical-design.md.',
      skills: [],
      mcp: [],
      timeout_seconds: 1800,
      ask_user_level: 'medium',
    },
  },
  {
    schema: 'agent/v1',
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
    outputs: [],
  },
  {
    schema: 'agent/v1',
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
    outputs: [],
  },
];
