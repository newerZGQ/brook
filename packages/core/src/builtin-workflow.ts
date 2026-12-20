import { workflowDefaultsSchema, type WorkflowDefinition } from '@brook/contracts';

export const REQUIREMENTS_DEVELOPMENT_WORKFLOW: WorkflowDefinition = {
  schema: 'workflow-definition/v1',
  id: 'requirements-development',
  name: 'Requirements Development',
  revision: 3,
  description: 'Requirements intake to final approval.',
  return_paths: [],
  initial_inputs: [
    {
      type: 'file',
      path: 'inputs/requirement-notes.md',
      description: 'Initial requirement notes for the owner to fill in before submitting Requirement Intake.',
      content:
        '# Requirement Notes\n\nDescribe the requirement: its users, goals, constraints, and links to related documents.\n',
      encoding: 'utf8',
    },
  ],
  defaults: workflowDefaultsSchema.parse({
    max_rounds: 3,
    ai_retries: 2,
    ai_timeout_seconds: 1800,
  }),
  nodes: [
    {
      id: 'requirement-intake',
      title: 'Requirement Intake',
      pass_method: 'owner_submit',
      inputs: [
        { path: 'inputs/requirement-notes.md', required: true },
        { path: 'inputs/', required: false, description: 'Additional context files' },
      ],
      outputs: [{ path: 'artifacts/requirement-brief.md', required: true }],
    },
    {
      id: 'prd-draft',
      title: 'PRD Draft',
      pass_method: 'ai_ready',
      inputs: [
        { path: 'artifacts/requirement-brief.md', required: true },
        { path: 'inputs/', required: false },
      ],
      outputs: [{ path: 'artifacts/prd.md', required: true }],
        ai: {
          agent: 'fake',
          model: 'fake-product-writer',
          prompt:
            'Draft the PRD from the Requirement Brief and declared context. Write the complete PRD to artifacts/prd.md.',
          retries: 2,
          timeout_seconds: 1800,
          ask_user_level: 'medium',
        },
    },
    {
      id: 'prd-review',
      title: 'PRD Review',
      pass_method: 'review',
      inputs: [{ path: 'artifacts/prd.md', required: true }],
      outputs: [],
    },
    {
      id: 'technical-design',
      title: 'Technical Design',
      pass_method: 'ai_ready',
      inputs: [{ path: 'artifacts/prd.md', required: true }],
      outputs: [{ path: 'artifacts/technical-design.md', required: true }],
        ai: {
          agent: 'fake',
          model: 'fake-engineering',
          prompt:
            'Draft the Technical Design from the PRD. Write it to artifacts/technical-design.md.',
          retries: 2,
          timeout_seconds: 1800,
          ask_user_level: 'medium',
        },
    },
    {
      id: 'technical-review',
      title: 'Technical Review',
      pass_method: 'review',
      inputs: [{ path: 'artifacts/technical-design.md', required: true }],
      outputs: [],
    },
    {
      id: 'final-approval',
      title: 'Final Approval',
      pass_method: 'review',
      inputs: [
        { path: 'artifacts/prd.md', required: true },
        { path: 'artifacts/technical-design.md', required: true },
      ],
      outputs: [],
    },
  ],
  edges: [
    { from: 'requirement-intake', to: 'prd-draft' },
    { from: 'prd-draft', to: 'prd-review' },
    { from: 'prd-review', to: 'technical-design' },
    { from: 'technical-design', to: 'technical-review' },
    { from: 'technical-review', to: 'final-approval' },
  ],
  rework: {
    'prd-review': 'prd-draft',
    'technical-review': 'technical-design',
    'final-approval': 'technical-design',
  },
};
