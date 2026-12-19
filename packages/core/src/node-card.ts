import {
  nodeCardSchema,
  type NodeCardSummary,
  type NodeCardTemplate,
  type TemplateValidationIssue,
  type TemplateValidationResult,
} from '@brook/contracts';
import { checkIoPath } from './template.js';

export interface ValidateNodeCardOptions {
  runtimeIds?: string[];
  /** Legacy logical agent profile ids. */
  profileIds?: string[];
}

export interface NodeCardValidationOutcome {
  card?: NodeCardTemplate;
  result: TemplateValidationResult;
}

/**
 * Validate one reusable node card. Card validation is intentionally local to
 * the node: workflow-level rules such as DAG reachability, unique output
 * ownership across nodes, and review rework ancestors only apply once the card
 * is instantiated into a workflow template.
 */
export function validateNodeCard(
  input: unknown,
  options: ValidateNodeCardOptions = {},
): NodeCardValidationOutcome {
  const errors: TemplateValidationIssue[] = [];
  const warnings: TemplateValidationIssue[] = [];
  const parsed = nodeCardSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: 'schema',
        message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
        path: issue.path.join('.'),
        severity: 'error',
      });
    }
    return { result: { valid: false, errors, warnings } };
  }
  const card = parsed.data;

  for (const [i, io] of card.outputs.entries()) {
    const problem = checkIoPath(io.path, 'output');
    if (problem) {
      errors.push({
        code: 'invalid_output_path',
        message: `card "${card.id}" output #${i + 1} (${io.path}): ${problem}`,
        path: `outputs.${i}.path`,
        severity: 'error',
      });
    }
  }
  for (const [i, io] of card.inputs.entries()) {
    const problem = checkIoPath(io.path, 'input');
    if (problem) {
      errors.push({
        code: 'invalid_input_path',
        message: `card "${card.id}" input #${i + 1} (${io.path}): ${problem}`,
        path: `inputs.${i}.path`,
        severity: 'error',
      });
    }
    if (io.rework_carry) {
      errors.push({
        code: 'rework_carry_on_input',
        message: `card "${card.id}" input "${io.path}" cannot be marked rework_carry; only outputs can be carried on rework`,
        path: `inputs.${i}.rework_carry`,
        severity: 'error',
      });
    }
  }

  if (card.ai && card.script) {
    errors.push({
      code: 'multiple_workers',
      message: `card "${card.id}" cannot have both an AI worker and a script worker`,
      path: 'ai',
      severity: 'error',
    });
  }
  if (card.script) {
    if (!card.script.source.trim()) {
      errors.push({
        code: 'script_source_missing',
        message: `card "${card.id}" script source must not be empty`,
        path: 'script.source',
        severity: 'error',
      });
    }
    if (card.outputs.length === 0) {
      errors.push({
        code: 'script_without_output',
        message: `card "${card.id}" has a script worker but declares no outputs`,
        path: 'outputs',
        severity: 'error',
      });
    }
  }
  if (card.ai) {
    if (!card.ai.prompt.trim()) {
      errors.push({
        code: 'ai_prompt_missing',
        message: `card "${card.id}" AI prompt must not be empty`,
        path: 'ai.prompt',
        severity: 'error',
      });
    }
    if (!card.ai.agent.trim()) {
      errors.push({
        code: 'ai_agent_missing',
        message: `card "${card.id}" AI agent profile must not be empty`,
        path: 'ai.agent',
        severity: 'error',
      });
    }
    if (card.outputs.length === 0) {
      errors.push({
        code: 'ai_without_output',
        message: `card "${card.id}" has an AI worker but declares no outputs`,
        path: 'outputs',
        severity: 'error',
      });
    }
    const knownAgents = new Set([
      ...(options.runtimeIds ?? []),
      ...(options.profileIds ?? []),
    ]);
    if (knownAgents.size > 0 && !knownAgents.has(card.ai.agent)) {
      warnings.push({
        code: 'unknown_agent',
        message: `card "${card.id}" references unknown agent runtime "${card.ai.agent}"`,
        path: 'ai.agent',
        severity: 'warning',
      });
    }
  }
  if (card.pass_method === 'ai_ready') {
    if (!card.ai && !card.script) {
      errors.push({
        code: 'ai_ready_without_ai',
        message: `card "${card.id}" uses ai_ready but has no AI or script worker`,
        path: 'pass_method',
        severity: 'error',
      });
    }
    if (!card.outputs.some((o) => o.required)) {
      errors.push({
        code: 'ai_ready_without_required_output',
        message: `card "${card.id}" uses ai_ready but has no required output`,
        path: 'outputs',
        severity: 'error',
      });
    }
  }

  return {
    card,
    result: { valid: errors.length === 0, errors, warnings },
  };
}

export function nodeCardToSummary(
  card: NodeCardTemplate,
  validation: TemplateValidationResult,
): NodeCardSummary {
  return {
    id: card.id,
    name: card.name,
    revision: card.revision,
    ...(card.description ? { description: card.description } : {}),
    pass_method: card.pass_method,
    inputs: card.inputs,
    outputs: card.outputs,
    ...(card.ai ? { ai: card.ai } : {}),
    ...(card.script ? { script: card.script } : {}),
    ...(card.max_rounds !== undefined ? { max_rounds: card.max_rounds } : {}),
    hasAi: Boolean(card.ai),
    hasScript: Boolean(card.script),
    ...(card.ai ? { defaultAgent: card.ai.agent } : {}),
    validation,
  };
}
