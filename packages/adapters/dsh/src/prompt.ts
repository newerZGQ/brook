import {
  answeredQuestionsLines,
  questionPolicyLines,
  skillLines,
  taskHeaderLines,
  instanceContextLines,
} from '@brook/agent-adapter-kit';
import type { AttemptRequest } from '@brook/agent-runtime';

export function renderTaskPrompt(request: AttemptRequest): string {
  const task = request.task;
  const lines: string[] = [];
  lines.push(...taskHeaderLines(task));
  lines.push(...instanceContextLines(request));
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
  if (request.contextPaths && request.contextPaths.length > 0) {
    lines.push('');
    lines.push('Additional paths available through the shared agent Context:');
    for (const root of request.contextPaths) {
      const access = root.access === 'write' ? 'read/write' : 'read-only';
      lines.push(
        root.desc
          ? `- ${root.path} (${access}) — ${root.desc}`
          : `- ${root.path} (${access})`,
      );
    }
    lines.push(
      'You may read files in every listed directory. Writes outside the project workspace are allowed only in paths marked read/write.',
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
    lines.push('## Open comments for this agent');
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
