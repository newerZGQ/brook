import { workflowDefaultsSchema, type WorkflowLibraryEntry } from '@brook/contracts';

export const REQUIREMENTS_DEVELOPMENT_WORKFLOW: WorkflowLibraryEntry = {
  schema: 'workflow-definition/v2',
  id: 'requirements-development',
  name: 'Requirements Development',
  revision: 4,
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
    'requirement-intake',
    'prd-draft',
    'prd-review',
    'technical-design',
    'technical-review',
    'final-approval',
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
