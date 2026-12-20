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
  lines.push('## Working directory and declared inputs');
  lines.push('');
  lines.push(
    'You are working inside an isolated per-attempt workspace. Declared inputs are copied at their workspace-relative paths and are read-only snapshots for reference.',
  );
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
    lines.push('Read each declared input from the same relative path inside this workspace.');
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
      'Previous versions of declared outputs, when they exist, are present at the same relative path; modify them in place. Write each output to its exact declared relative path. Only files written or modified during this attempt are committed. Every required output must be written or modified during this attempt. Do not create undeclared output files.',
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
  lines.push('- Only write files inside this working directory.');
  lines.push('- A final chat summary does not replace the required output files.');
  lines.push('- Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.');
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the written output artifacts.');
  return lines.join('\n');
}
