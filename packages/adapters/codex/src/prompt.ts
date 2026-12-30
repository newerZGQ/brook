import {
  answeredQuestionsLines,
  questionPolicyLines,
  skillLines,
  taskHeaderLines,
  instanceContextLines,
} from '@brook/agent-adapter-kit';
import type { AttemptRequest } from '@brook/agent-runtime';

export function renderPrompt(request: AttemptRequest): string {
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
      'Call the workflow_coordinator_decide tool exactly once with your decision, then finish with a short plain-text summary.',
    );
    return lines.join('\n');
  }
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
    'Any workspace file may be read or written; records/ is system-managed and read-only. Declared input paths are listed below. The stage task names the files to create or modify.',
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
  if (task.openComments.length > 0) {
    lines.push('## Open comments for this agent');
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
  lines.push(
    request.contextPaths && request.contextPaths.length > 0
      ? '- Work inside the project workspace or the additional writable directories listed above.'
      : '- Work only inside this workspace.',
  );
  lines.push('- Workspace files may be read and written; follow the stage task for whether to modify an input.');
  lines.push('- A final chat summary does not replace the workspace changes requested by the stage task.');
  lines.push('- Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.');
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the workspace changes.');
  return lines.join('\n');
}
