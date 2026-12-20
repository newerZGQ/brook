import {
  answeredQuestionsLines,
  questionPolicyLines,
  reworkDocumentLines,
  skillLines,
  taskHeaderLines,
} from '@brook/agent-adapter-kit';
import type { AttemptRequest } from '@brook/agent-runtime';

export function renderPrompt(request: AttemptRequest): string {
  const task = request.task;
  const lines: string[] = [];
  lines.push(...taskHeaderLines(task));
  lines.push('## Stage task');
  lines.push('');
  lines.push(task.prompt);
  lines.push('');
  lines.push(...skillLines(task));
  lines.push('## Workspace and declared inputs');
  lines.push('');
  lines.push(
    `You are working in the project workspace: ${request.materials.workspaceDir}`,
  );
  lines.push(
    'Declared input and output paths are workspace-relative and may be files or directories. You may read and write them; the stage task says whether an input should be modified.',
  );
  lines.push('');
  if (task.inputs.length === 0) {
    lines.push('No inputs are declared.');
  } else {
    for (const input of task.inputs) {
      const details = `${input.path.endsWith('/') ? 'directory — ' : ''}${
        input.required ? 'required' : 'optional'
      }${
        input.description ? ` — ${input.description}` : ''
      }`;
      lines.push(`- ${input.path} — ${details}`);
    }
    lines.push('');
    lines.push(
      'Read inputs from these workspace-relative paths. Directory inputs are read in place and are never copied.',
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
      'Write each required output to its declared path. Directory outputs are directories under their declared path. Every required output must exist and be non-empty when the attempt finishes.',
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
  lines.push(
    ...questionPolicyLines(
      task,
      'the provided owner-question tool (MCP server brook_ask, tool workflow_ask_user)',
    ),
  );
  lines.push(...answeredQuestionsLines(task));
  lines.push('## Execution rules');
  lines.push('');
  lines.push('- Work only inside this workspace.');
  lines.push('- Declared inputs and outputs may be read and written; follow the stage task for whether to modify an input.');
  lines.push('- A final chat summary does not replace the required output files.');
  lines.push('- Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.');
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the written output artifacts.');
  return lines.join('\n');
}
