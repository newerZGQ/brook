import {
  answeredQuestionsLines,
  questionPolicyLines,
  skillLines,
  taskHeaderLines,
} from '@brook/agent-adapter-kit';
import type { AttemptRequest } from '@brook/agent-runtime';

export function renderTaskPrompt(request: AttemptRequest): string {
  const task = request.task;
  const lines: string[] = [];
  lines.push(...taskHeaderLines(task));
  if (task.role === 'coordinator') {
    lines.push('## Coordinator task');
    lines.push('');
    lines.push(task.prompt);
    lines.push('');
    lines.push('## Workspace');
    lines.push('');
    lines.push(`The project workspace is: ${request.materials.workspaceDir}`);
    lines.push(
      'You may read workspace files to understand the current outputs. Do not create, modify, or delete workspace files, workflow definitions, prompts, or parameters.',
    );
    lines.push('');
    lines.push('## Execution rules');
    lines.push('');
    for (const rule of task.rules) lines.push(`- ${rule}`);
    lines.push('');
    lines.push(
      'Call workflow_coordinator_decide exactly once with your decision, then finish with a short plain-text summary.',
    );
    return lines.join('\n');
  }
  lines.push('## Stage task');
  lines.push('');
  lines.push(task.prompt);
  lines.push('');
  lines.push(...skillLines(task));
  lines.push('## Workspace');
  lines.push('');
  lines.push(`Your working directory is the project workspace: ${request.materials.workspaceDir}`);
  lines.push(
    'Any workspace file may be read or written with your file and command tools; records/ is system-managed and read-only. Declared input paths are listed below. The stage task names the files to create or modify.',
  );
  if (request.writableRoots && request.writableRoots.length > 0) {
    lines.push('');
    lines.push('Additional writable directories outside the project workspace:');
    for (const root of request.writableRoots) {
      lines.push(root.desc ? `- ${root.path} — ${root.desc}` : `- ${root.path}`);
    }
    lines.push(
      'You may read and write files in these directories in addition to the project workspace. Writes outside the workspace are allowed only in these directories.',
    );
  }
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
  lines.push('Finish with a short plain-text summary. The summary does not replace the workspace changes.');
  return lines.join('\n');
}
