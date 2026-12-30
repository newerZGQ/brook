import type { WorkflowLibraryEntry } from '@brook/contracts';

export const REQUIREMENTS_DEVELOPMENT_WORKFLOW: WorkflowLibraryEntry = {
  schema: 'workflow-definition/v2',
  id: 'requirements-development',
  name: 'Requirements Development',
  revision: 5,
  description: 'Requirements intake to final approval.',
  agents: [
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
  coordinator: {
    agent: 'fake',
    prompt:
      'You are the workflow coordinator. Diagnose the failed agent and decide either to retry one eligible agent (its downstream agents rerun too) or to take no action. Never edit workflow definitions, prompts, parameters, or workspace files.',
    timeout_seconds: 1800,
    budget: { max_calls: 3 },
  },
};
