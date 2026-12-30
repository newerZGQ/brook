import type { TaskPackage } from '@brook/agent-runtime';

/** Common prompt preamble shared by every agent adapter. */
export function taskHeaderLines(task: TaskPackage): string[] {
  if (task.role === 'coordinator') {
    return [
      'You are the workflow coordinator for Brook.',
      '',
      `Project: ${task.projectName} (${task.projectId})`,
      `Triggering agent: ${task.agentTitle} (${task.agentId}), round ${task.round}`,
      '',
      'You diagnose a workflow failure and may request one agent retry. The workflow engine owns all state; use only the coordinator decision tool to submit your decision.',
      '',
    ];
  }
  return [
    'You are executing one workflow agent attempt for Brook.',
    '',
    `Project: ${task.projectName} (${task.projectId})`,
    `Agent: ${task.agentTitle} (${task.agentId})`,
    `Round: ${task.round} · Attempt: ${task.attempt} · Pass method: ${task.passMethod}`,
    ...(task.loop
      ? [
          `Workflow iteration: ${task.loop.iteration} of ${task.loop.count} · Segment: ${task.loop.segment}`,
        ]
      : []),
    '',
    'The workflow engine owns all agent state. Do not attempt to approve, reject, retry, or change workflow state.',
    '',
  ];
}

/** Reusable instruction skills selected by the agent definition. */
export function skillLines(task: TaskPackage): string[] {
  if (!task.skills || task.skills.length === 0) return [];
  const lines: string[] = [
    '## Skills',
    '',
    'The project owner selected these reusable instruction skills for this agent. Follow them together with the stage task.',
    '',
  ];
  for (const skill of task.skills) {
    lines.push(
      `### ${skill.name} (${skill.id}, revision ${skill.revision}, SHA-256 ${skill.sha256})`,
    );
    lines.push('');
    lines.push(skill.instructions);
    lines.push('');
  }
  return lines;
}

/**
 * Owner-question policy section. `toolReference` is adapter-specific text such
 * as `workflow_ask_user(question)`; the budget and behavior policy stay shared.
 */
export function questionPolicyLines(
  task: TaskPackage,
  toolReference: string,
): string[] {
  if (task.askUserLevel === 'off') {
    return [
      '## Owner questions',
      '',
      'Questions to the owner are disabled for this agent; do not ask questions.',
      '',
    ];
  }
  return [
    '## Owner questions',
    '',
    `Question policy: ${task.askUserLevel}. You may ask the project owner at most ${task.questionLimit} question(s) in this agent round (${task.questionsUsed} already used) using ${toolReference}. Ask only when required information is missing and cannot be inferred from the declared inputs or current artifacts; prefer reasonable assumptions otherwise. Ask one question at a time and wait for the answer. Do not ask for progress updates or approval. If the budget is exhausted or a question is closed, continue with the best available information or let the attempt fail if truly blocked.`,
    '',
  ];
}

/** Previously answered questions from this agent, shared across attempts. */
export function answeredQuestionsLines(task: TaskPackage): string[] {
  if (task.answeredQuestions.length === 0) return [];
  return [
    '## Previously answered owner questions',
    '',
    ...task.answeredQuestions.flatMap((qa) => [
      `- Round ${qa.round}, attempt ${qa.attempt}: ${qa.question}`,
      `  Answer: ${qa.answer}`,
    ]),
    '',
  ];
}

/** Shared Brook instance context: the owner prompt and application data path. */
export function instanceContextLines(input: {
  contextPrompt?: string;
  appDataDir?: string;
}): string[] {
  const prompt = input.contextPrompt?.trim();
  const appDataDir = input.appDataDir?.trim();
  if (!prompt && !appDataDir) return [];
  const lines: string[] = ['## Brook instance context', ''];
  if (prompt) {
    lines.push(prompt, '');
  }
  if (appDataDir) {
    lines.push(`Application data directory: ${appDataDir}`, '');
  }
  return lines;
}
