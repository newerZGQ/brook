import {
  agentSchema,
  type AgentSummary,
  type AgentDefinition,
  type ValidationIssue,
  type ValidationResult,
  type WorkflowAgent,
} from '@brook/contracts';
import {
  checkIoPath,
  isReservedWorkspacePath,
  validateOutputSpecs,
  validateStringParams,
} from './workflow.js';

export interface ValidateAgentOptions {
  runtimeIds?: string[];
  /** Legacy logical agent profile ids. */
  profileIds?: string[];
  /** Known application-level skill ids. */
  skillIds?: string[];
  /** Known application-level MCP server ids. */
  mcpServerIds?: string[];
  /** Whether a runtime/profile id can enforce MCP tool grants. */
  mcpSupport?: (runtimeId: string) => boolean | undefined;
}

export interface AgentValidationOutcome {
  agent?: AgentDefinition;
  result: ValidationResult;
}

/**
 * Validate one reusable agent. Agent validation is intentionally local to
 * the agent: workflow-level rules such as DAG reachability, shared string
 * parameter files only apply once the agent is instantiated into a workflow.
 */
export function validateAgent(
  input: unknown,
  options: ValidateAgentOptions = {},
): AgentValidationOutcome {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const parsed = agentSchema.safeParse(input);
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
  const agent = parsed.data;

  for (const [i, io] of agent.inputs.entries()) {
    const problem = checkIoPath(io.path, 'input');
    if (problem) {
      errors.push({
        code: 'invalid_input_path',
        message: `agent "${agent.id}" input #${i + 1} (${io.path}): ${problem}`,
        path: `inputs.${i}.path`,
        severity: 'error',
      });
    }
  }
  errors.push(
    ...validateOutputSpecs(agent.id, agent.outputs, Boolean(agent.ai || agent.script)),
  );
  if (agent.string_params) {
    errors.push(...validateStringParams(agent.id, agent.string_params));
  }

  const automationCount = [agent.ai, agent.script, agent.push, agent.pull].filter(Boolean).length;
  if (automationCount > 1) {
    errors.push({
      code: 'multiple_workers',
      message: `agent "${agent.id}" cannot combine AI, script, push, and pull automation`,
      path: 'ai',
      severity: 'error',
    });
  }
  if (agent.ai) {
    const skills = agent.ai.skills;
    const seen = new Set<string>();
    for (const skillId of skills) {
      if (seen.has(skillId)) {
        errors.push({
          code: 'duplicate_skill',
          message: `agent "${agent.id}" selects skill "${skillId}" more than once`,
          path: 'ai.skills',
          severity: 'error',
        });
      }
      seen.add(skillId);
      if (options.skillIds && !options.skillIds.includes(skillId)) {
        errors.push({
          code: 'unknown_skill',
          message: `agent "${agent.id}" references unknown skill "${skillId}"`,
          path: 'ai.skills',
          severity: 'error',
        });
      }
    }
    const seenMcpServers = new Set<string>();
    for (const binding of agent.ai.mcp) {
      if (seenMcpServers.has(binding.server)) {
        errors.push({
          code: 'duplicate_mcp_server',
          message: `agent "${agent.id}" binds MCP server "${binding.server}" more than once`,
          path: 'ai.mcp',
          severity: 'error',
        });
      }
      seenMcpServers.add(binding.server);
      if (options.mcpServerIds && !options.mcpServerIds.includes(binding.server)) {
        errors.push({
          code: 'unknown_mcp_server',
          message: `agent "${agent.id}" references unknown MCP server "${binding.server}"`,
          path: 'ai.mcp',
          severity: 'error',
        });
      }
      if (Array.isArray(binding.tools)) {
        const seenTools = new Set<string>();
        for (const tool of binding.tools) {
          if (seenTools.has(tool)) {
            errors.push({
              code: 'duplicate_mcp_tool',
              message: `agent "${agent.id}" grants MCP tool "${tool}" more than once`,
              path: 'ai.mcp',
              severity: 'error',
            });
          }
          seenTools.add(tool);
        }
      }
    }
    if (agent.ai.mcp.length > 0 && options.mcpSupport) {
      const supported = options.mcpSupport(agent.ai.agent);
      if (supported === false) {
        errors.push({
          code: 'mcp_unsupported_runtime',
          message: `agent "${agent.id}" binds MCP servers but runtime "${agent.ai.agent}" cannot enforce MCP tool grants`,
          path: 'ai.mcp',
          severity: 'error',
        });
      }
    }
  }
  if (agent.script) {
    if (!agent.script.source.trim()) {
      errors.push({
        code: 'script_source_missing',
        message: `agent "${agent.id}" script source must not be empty`,
        path: 'script.source',
        severity: 'error',
      });
    }
  }
  for (const [field, spec, kind] of [
    ['push', agent.push, 'source'],
    ['push', agent.push, 'target'],
    ['pull', agent.pull, 'source'],
    ['pull', agent.pull, 'target'],
  ] as const) {
    if (!spec) continue;
    const value = spec[kind];
    const problem = checkIoPath(value, kind === 'target' ? 'output' : 'input');
    if (problem || isReservedWorkspacePath(value)) {
      errors.push({
        code: `invalid_${field}_path`,
        message:
          `agent "${agent.id}" ${field} ${kind} (${value}): ` +
          (problem ?? 'paths cannot use the system-managed records/ folder'),
        path: `${field}.${kind}`,
        severity: 'error',
      });
    }
  }
  for (const [field, spec] of [
    ['push', agent.push],
    ['pull', agent.pull],
  ] as const) {
    if (!spec) continue;
    if (spec.source.endsWith('/') !== spec.target.endsWith('/')) {
      errors.push({
        code: `transfer_kind_mismatch`,
        message: `agent "${agent.id}" ${field} source and target must both be files or both be directories (use a trailing slash for directories)`,
        path: `${field}`,
        severity: 'error',
      });
    }
    if (agent.pass_method !== 'ai_ready') {
      errors.push({
        code: 'transfer_pass_method',
        message: `agent "${agent.id}" ${field} automation must use pass method "Automation ready"`,
        path: 'pass_method',
        severity: 'error',
      });
    }
  }
  if (agent.ai) {
    if (!agent.ai.prompt.trim()) {
      errors.push({
        code: 'ai_prompt_missing',
        message: `agent "${agent.id}" AI prompt must not be empty`,
        path: 'ai.prompt',
        severity: 'error',
      });
    }
    if (!agent.ai.agent.trim()) {
      errors.push({
        code: 'ai_agent_missing',
        message: `agent "${agent.id}" AI agent profile must not be empty`,
        path: 'ai.agent',
        severity: 'error',
      });
    }
    const knownAgents = new Set([
      ...(options.runtimeIds ?? []),
      ...(options.profileIds ?? []),
    ]);
    if (knownAgents.size > 0 && !knownAgents.has(agent.ai.agent)) {
      warnings.push({
        code: 'unknown_agent',
        message: `agent "${agent.id}" references unknown agent runtime "${agent.ai.agent}"`,
        path: 'ai.agent',
        severity: 'warning',
      });
    }
  }
  if (agent.pass_method === 'ai_ready') {
    if (!agent.ai && !agent.script && !agent.push && !agent.pull) {
      errors.push({
        code: 'ai_ready_without_ai',
        message: `agent "${agent.id}" uses ai_ready but has no automation`,
        path: 'pass_method',
        severity: 'error',
      });
    }
  }

  return {
    agent,
    result: { valid: errors.length === 0, errors, warnings },
  };
}

export function agentToSummary(
  agent: AgentDefinition,
  validation: ValidationResult,
): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    revision: agent.revision,
    ...(agent.description ? { description: agent.description } : {}),
    pass_method: agent.pass_method,
    inputs: agent.inputs,
    outputs: agent.outputs,
    ...(agent.string_params ? { string_params: agent.string_params } : {}),
    ...(agent.ai ? { ai: agent.ai } : {}),
    ...(agent.script ? { script: agent.script } : {}),
    ...(agent.push ? { push: agent.push } : {}),
    ...(agent.pull ? { pull: agent.pull } : {}),
    ...(agent.worker ? { worker: agent.worker } : {}),
    hasAi: Boolean(agent.ai),
    hasScript: Boolean(agent.script),
    hasPush: Boolean(agent.push),
    hasPull: Boolean(agent.pull),
    ...(agent.ai ? { defaultAgent: agent.ai.agent } : {}),
    validation,
  };
}

/** Convert a reusable agent into the full agent shape used by project workflows. */
export function workflowAgentFromAgent(agent: AgentDefinition): WorkflowAgent {
  return {
    id: agent.id,
    title: agent.name,
    pass_method: agent.pass_method,
    inputs: agent.inputs.map((io) => ({ ...io })),
    outputs: agent.outputs.map((output) => ({ ...output })),
    ...(agent.string_params ? { string_params: structuredClone(agent.string_params) } : {}),
    ...(agent.ai ? { ai: structuredClone(agent.ai) } : {}),
    ...(agent.script ? { script: structuredClone(agent.script) } : {}),
    ...(agent.push ? { push: structuredClone(agent.push) } : {}),
    ...(agent.pull ? { pull: structuredClone(agent.pull) } : {}),
    ...(agent.worker ? { worker: agent.worker } : {}),
    agent_ref: { id: agent.id, name: agent.name, revision: agent.revision },
  };
}
