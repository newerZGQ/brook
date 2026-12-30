/**
 * One-way migration helper for human-readable library text written before
 * workflow nodes were renamed to agents. It intentionally protects runtime and
 * Node.js references so prompts and descriptions keep working.
 */
export function migrateAgentVocabularyText(input: string): string {
  const protects: Array<[string, string]> = [
    ['Node.js', '@@NODEJS_DOT@@'],
    ['Node/TypeScript', '@@NODE_TS@@'],
    ['node_modules', '@@NODE_MODULES@@'],
    ["'node:", "'@@NODE_COLON@@"],
    ['"node:', '"@@NODE_COLON@@'],
    ['#!/usr/bin/env node', '@@SHEBANG@@'],
  ];
  let text = input;
  for (const [from, to] of protects) text = text.split(from).join(to);
  text = text
    .replace(/\bNodes(?=[A-Z])/g, 'Agents')
    .replace(/\bNodes\b/g, 'Agents')
    .replace(/\bnodes(?=[A-Z])/g, 'agents')
    .replace(/\bnodes\b/g, 'agents')
    .replace(/\bNode(?=[A-Z])/g, 'Agent')
    .replace(/\bNode\b/g, 'Agent')
    .replace(/\bnode(?=[A-Z])/g, 'agent')
    .replace(/\bnode\b/g, 'agent')
    .replace(/(?<=[a-z0-9])Nodes/g, 'Agents')
    .replace(/(?<=[a-z0-9])nodes/g, 'agents')
    .replace(/(?<=[a-z0-9])Node/g, 'Agent')
    .replace(/(?<=[a-z0-9])node/g, 'agent');
  for (const [from, to] of protects) text = text.split(to).join(from);
  return text.replace(/\ba Agent\b/g, 'an Agent').replace(/\ba agent\b/g, 'an agent');
}

export function migrateAgentVocabulary(record: Record<string, unknown>): void {
  const textField = (key: string) => {
    if (typeof record[key] === 'string') {
      record[key] = migrateAgentVocabularyText(record[key] as string);
    }
  };
  textField('name');
  textField('title');
  textField('description');
  textField('prompt');
  textField('goal');
  if (record.ai && typeof record.ai === 'object' && !Array.isArray(record.ai)) {
    const ai = record.ai as Record<string, unknown>;
    if (typeof ai.prompt === 'string') ai.prompt = migrateAgentVocabularyText(ai.prompt);
  }
  if (Array.isArray(record.inputs)) {
    for (const input of record.inputs) {
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        const entry = input as Record<string, unknown>;
        if (typeof entry.description === 'string') {
          entry.description = migrateAgentVocabularyText(entry.description);
        }
      }
    }
  }
  if (Array.isArray(record.outputs)) {
    for (const output of record.outputs) {
      if (output && typeof output === 'object' && !Array.isArray(output)) {
        const entry = output as Record<string, unknown>;
        if (typeof entry.description === 'string') {
          entry.description = migrateAgentVocabularyText(entry.description);
        }
      }
    }
  }
  if (
    record.string_params &&
    typeof record.string_params === 'object' &&
    !Array.isArray(record.string_params)
  ) {
    const params = record.string_params as Record<string, unknown>;
    if (Array.isArray(params.entries)) {
      for (const param of params.entries) {
        if (param && typeof param === 'object' && !Array.isArray(param)) {
          const entry = param as Record<string, unknown>;
          if (typeof entry.description === 'string') {
            entry.description = migrateAgentVocabularyText(entry.description);
          }
        }
      }
    }
  }
  if (record.coordinator && typeof record.coordinator === 'object' && !Array.isArray(record.coordinator)) {
    migrateAgentVocabulary(record.coordinator as Record<string, unknown>);
  }
  if (Array.isArray(record.coordinators)) {
    for (const coordinator of record.coordinators) {
      if (coordinator && typeof coordinator === 'object' && !Array.isArray(coordinator)) {
        migrateAgentVocabulary(coordinator as Record<string, unknown>);
      }
    }
  }
  if (Array.isArray(record.agents)) {
    for (const agent of record.agents) {
      if (agent && typeof agent === 'object' && !Array.isArray(agent)) {
        migrateAgentVocabulary(agent as Record<string, unknown>);
      }
    }
  }
}
