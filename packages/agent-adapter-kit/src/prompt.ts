import type { TaskPackage } from '@brook/agent-runtime';

/** Common prompt preamble shared by every agent adapter. */
export function taskHeaderLines(task: TaskPackage): string[] {
  return [
    'You are executing one workflow node attempt for Brook.',
    '',
    `Project: ${task.projectName} (${task.projectId})`,
    `Node: ${task.nodeTitle} (${task.nodeId})`,
    `Round: ${task.round} · Attempt: ${task.attempt} · Pass method: ${task.passMethod}`,
    '',
    'The workflow engine owns all node state. Do not attempt to approve, reject, retry, or change workflow state.',
    '',
  ];
}

/** Reusable instruction skills selected by the node definition. */
export function skillLines(task: TaskPackage): string[] {
  if (!task.skills || task.skills.length === 0) return [];
  const lines: string[] = [
    '## Skills',
    '',
    'The project owner selected these reusable instruction skills for this node. Follow them together with the stage task.',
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
      'Questions to the owner are disabled for this node; do not ask questions.',
      '',
    ];
  }
  return [
    '## Owner questions',
    '',
    `Question policy: ${task.askUserLevel}. You may ask the project owner at most ${task.questionLimit} question(s) in this node round (${task.questionsUsed} already used) using ${toolReference}. Ask only when required information is missing and cannot be inferred from the declared inputs or current artifacts; prefer reasonable assumptions otherwise. Ask one question at a time and wait for the answer. Do not ask for progress updates or approval. If the budget is exhausted or a question is closed, continue with the best available information or let the attempt fail if truly blocked.`,
    '',
  ];
}

/** Previously answered questions from this node, shared across attempts. */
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

/** Snapshot documents marked rework_carry by the requesting node. */
export function reworkDocumentLines(task: TaskPackage): string[] {
  if (task.reworkDocuments.length === 0) return [];
  const lines: string[] = [
    '## Rework documents',
    '',
    'These documents are read-only snapshots created when another node requested this rework. Read them and revise the declared outputs accordingly. They are not declared inputs of this node.',
    '',
  ];
  for (const doc of task.reworkDocuments) {
    lines.push(
      `### ${doc.path} (from ${doc.sourceNode}, round ${doc.sourceRound}, request ${doc.requestId})`,
    );
    if (doc.description) lines.push(`Description: ${doc.description}`);
    lines.push(`Snapshot round: ${doc.round} · SHA-256: ${doc.sha256} · Bytes: ${doc.bytes}`);
    lines.push('');
    lines.push(doc.content);
    lines.push('');
  }
  return lines;
}
