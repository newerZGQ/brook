import {
  nodeSchema,
  type NodeSummary,
  type NodeDefinition,
  type ValidationIssue,
  type ValidationResult,
  type WorkflowNode,
} from '@brook/contracts';
import { checkIoPath } from './workflow.js';

export interface ValidateNodeOptions {
  runtimeIds?: string[];
  /** Legacy logical agent profile ids. */
  profileIds?: string[];
  /** Known application-level skill ids. */
  skillIds?: string[];
}

export interface NodeValidationOutcome {
  node?: NodeDefinition;
  result: ValidationResult;
}

/**
 * Validate one reusable node. Node validation is intentionally local to
 * the node: workflow-level rules such as DAG reachability, unique output
 * ownership across nodes, and review rework ancestors only apply once the node
 * is instantiated into a workflow.
 */
export function validateNode(
  input: unknown,
  options: ValidateNodeOptions = {},
): NodeValidationOutcome {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const parsed = nodeSchema.safeParse(input);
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
  const node = parsed.data;

  for (const [i, io] of node.outputs.entries()) {
    const problem = checkIoPath(io.path, 'output');
    if (problem) {
      errors.push({
        code: 'invalid_output_path',
        message: `node "${node.id}" output #${i + 1} (${io.path}): ${problem}`,
        path: `outputs.${i}.path`,
        severity: 'error',
      });
    }
  }
  for (const [i, io] of node.inputs.entries()) {
    const problem = checkIoPath(io.path, 'input');
    if (problem) {
      errors.push({
        code: 'invalid_input_path',
        message: `node "${node.id}" input #${i + 1} (${io.path}): ${problem}`,
        path: `inputs.${i}.path`,
        severity: 'error',
      });
    }
    if (io.rework_carry) {
      errors.push({
        code: 'rework_carry_on_input',
        message: `node "${node.id}" input "${io.path}" cannot be marked rework_carry; only outputs can be carried on rework`,
        path: `inputs.${i}.rework_carry`,
        severity: 'error',
      });
    }
  }

  if (node.ai && node.script) {
    errors.push({
      code: 'multiple_workers',
      message: `node "${node.id}" cannot have both an AI worker and a script worker`,
      path: 'ai',
      severity: 'error',
    });
  }
  if (node.ai) {
    const skills = node.ai.skills;
    const seen = new Set<string>();
    for (const skillId of skills) {
      if (seen.has(skillId)) {
        errors.push({
          code: 'duplicate_skill',
          message: `node "${node.id}" selects skill "${skillId}" more than once`,
          path: 'ai.skills',
          severity: 'error',
        });
      }
      seen.add(skillId);
      if (options.skillIds && !options.skillIds.includes(skillId)) {
        errors.push({
          code: 'unknown_skill',
          message: `node "${node.id}" references unknown skill "${skillId}"`,
          path: 'ai.skills',
          severity: 'error',
        });
      }
    }
  }
  if (node.script) {
    if (!node.script.source.trim()) {
      errors.push({
        code: 'script_source_missing',
        message: `node "${node.id}" script source must not be empty`,
        path: 'script.source',
        severity: 'error',
      });
    }
  }
  if (node.ai) {
    if (!node.ai.prompt.trim()) {
      errors.push({
        code: 'ai_prompt_missing',
        message: `node "${node.id}" AI prompt must not be empty`,
        path: 'ai.prompt',
        severity: 'error',
      });
    }
    if (!node.ai.agent.trim()) {
      errors.push({
        code: 'ai_agent_missing',
        message: `node "${node.id}" AI agent profile must not be empty`,
        path: 'ai.agent',
        severity: 'error',
      });
    }
    const knownAgents = new Set([
      ...(options.runtimeIds ?? []),
      ...(options.profileIds ?? []),
    ]);
    if (knownAgents.size > 0 && !knownAgents.has(node.ai.agent)) {
      warnings.push({
        code: 'unknown_agent',
        message: `node "${node.id}" references unknown agent runtime "${node.ai.agent}"`,
        path: 'ai.agent',
        severity: 'warning',
      });
    }
  }
  if (node.pass_method === 'ai_ready') {
    if (!node.ai && !node.script) {
      errors.push({
        code: 'ai_ready_without_ai',
        message: `node "${node.id}" uses ai_ready but has no AI or script worker`,
        path: 'pass_method',
        severity: 'error',
      });
    }
  }

  return {
    node,
    result: { valid: errors.length === 0, errors, warnings },
  };
}

export function nodeToSummary(
  node: NodeDefinition,
  validation: ValidationResult,
): NodeSummary {
  return {
    id: node.id,
    name: node.name,
    revision: node.revision,
    ...(node.description ? { description: node.description } : {}),
    pass_method: node.pass_method,
    inputs: node.inputs,
    outputs: node.outputs,
    ...(node.ai ? { ai: node.ai } : {}),
    ...(node.script ? { script: node.script } : {}),
    ...(node.max_rounds !== undefined ? { max_rounds: node.max_rounds } : {}),
    ...(node.worker ? { worker: node.worker } : {}),
    hasAi: Boolean(node.ai),
    hasScript: Boolean(node.script),
    ...(node.ai ? { defaultAgent: node.ai.agent } : {}),
    validation,
  };
}

/** Convert a reusable node into the full node shape used by project workflows. */
export function workflowNodeFromNode(node: NodeDefinition): WorkflowNode {
  return {
    id: node.id,
    title: node.name,
    pass_method: node.pass_method,
    inputs: node.inputs.map((io) => ({ ...io })),
    outputs: node.outputs.map((io) => ({ ...io })),
    ...(node.ai ? { ai: structuredClone(node.ai) } : {}),
    ...(node.script ? { script: structuredClone(node.script) } : {}),
    ...(node.max_rounds !== undefined ? { max_rounds: node.max_rounds } : {}),
    ...(node.worker ? { worker: node.worker } : {}),
    node_ref: { id: node.id, name: node.name, revision: node.revision },
  };
}
