import type { WorkflowLibraryEntry } from '@brook/contracts';

export const REQUIREMENTS_DEVELOPMENT_WORKFLOW: WorkflowLibraryEntry = {
  schema: 'workflow-definition/v2',
  id: 'requirements-development',
  name: 'Requirements Development',
  revision: 5,
  description: 'Requirements intake to final approval.',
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
