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
  lines.push('## Declared inputs (read-only snapshots)');
  lines.push('');
  if (task.inputs.length === 0) {
    lines.push('No inputs are declared.');
  } else {
    for (const input of task.inputs) {
      lines.push(
        `- ${input.path} — ${input.required ? 'required' : 'optional'}${
          input.description ? ` — ${input.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push('Use workflow_list_inputs to check availability and workflow_read_input(path) to read text.');
  }
  lines.push('');
  lines.push('## Declared outputs');
  lines.push('');
  if (task.outputs.length === 0) {
    lines.push('No outputs are declared.');
  } else {
    for (const output of task.outputs) {
      lines.push(
        `- ${output.path} — ${output.required ? 'required' : 'optional'}${
          output.description ? ` — ${output.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push(
      'Write each output with workflow_write_artifact(path, content). Every required output must be written during this attempt. workflow_read_artifact(path) returns the current pre-attempt content of a declared output.',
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
