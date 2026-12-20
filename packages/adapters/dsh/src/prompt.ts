import {
  answeredQuestionsLines,
  questionPolicyLines,
  reworkDocumentLines,
  skillLines,
  taskHeaderLines,
} from '@brook/agent-adapter-kit';
import type { AttemptRequest } from '@brook/agent-runtime';

export function renderTaskPrompt(request: AttemptRequest): string {
  const task = request.task;
  const lines: string[] = [];
  lines.push(...taskHeaderLines(task));
  lines.push('## Stage task');
  lines.push('');
  lines.push(task.prompt);
  lines.push('');
  lines.push(...skillLines(task));
  lines.push('## Workspace');
  lines.push('');
  lines.push(`Your working directory is the project workspace: ${request.materials.workspaceDir}`);
  lines.push(
    'Declared input and output paths are workspace-relative and may be files or directories. You may read and write them with your file and command tools; the stage task says whether an input should be modified. The workflow_* tools are also available for declared paths.',
  );
  lines.push('');
  lines.push('## Declared inputs');
  lines.push('');
  if (task.inputs.length === 0) {
    lines.push('No inputs are declared.');
  } else {
    for (const input of task.inputs) {
      lines.push(
        `- ${input.path} — ${input.path.endsWith('/') ? 'directory — ' : ''}${
          input.required ? 'required' : 'optional'
        }${
          input.description ? ` — ${input.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push(
      'Use workflow_list_inputs to inspect declared input availability, workflow_read_input(path) to read a declared input file, or your workspace file tools. Directory inputs are read in place and are not enumerated by the workflow tools.',
    );
  }
  lines.push('');
  lines.push('## Declared outputs');
  lines.push('');
  if (task.outputs.length === 0) {
    lines.push('No outputs are declared.');
  } else {
    for (const output of task.outputs) {
      lines.push(
        `- ${output.path} — ${output.path.endsWith('/') ? 'directory — ' : ''}${
          output.required ? 'required' : 'optional'
        }${
          output.description ? ` — ${output.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push(
      'Write each required output to its declared path. File outputs may be written with workflow_write_artifact(path, content) or your file tools; directory outputs are directories under their declared path. Every required output must exist and be non-empty when the attempt finishes.',
    );
  }
  lines.push('');
  if (task.openChangeRequests.length > 0) {
    lines.push('## Open change requests for this node');
    lines.push('');
    for (const cr of task.openChangeRequests) {
      lines.push(`- From ${cr.sourceNode} (${cr.id}): ${cr.comment}`);
    }
    lines.push('');
  }
  lines.push(...reworkDocumentLines(task));
  if (task.openComments.length > 0) {
    lines.push('## Open comments for this node');
    lines.push('');
    for (const comment of task.openComments) {
      lines.push(`- (${comment.id}) ${comment.body}`);
    }
    lines.push('');
  }
  lines.push(...questionPolicyLines(task, 'workflow_ask_user(question)'));
  lines.push(...answeredQuestionsLines(task));
  lines.push('## Execution rules');
  lines.push('');
  for (const rule of task.rules) {
    lines.push(`- ${rule}`);
  }
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the written output artifacts.');
  return lines.join('\n');
}
