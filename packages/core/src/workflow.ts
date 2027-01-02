import {
  DEFAULT_AI_TIMEOUT_SECONDS,
  DEFAULT_GATE_MAX_RETURNS,
  DEFAULT_MAX_LOOP_COUNT,
  MAX_GATE_RETURNS,
  workflowLibraryEntrySchema,
  workflowDefinitionSchema,
  type EdgeDefinition,
  type WorkflowAgent,
  type AgentDefinition,
  type IoSpec,
  type StringParameters,
  type ValidationIssue,
  type ValidationResult,
  type ProjectWorkflow,
  type ProjectCoordinator,
  type ProjectLoop,
  type WorkflowLibraryEntry,
  type WorkflowDefinition,
} from '@brook/contracts';
import path from 'node:path';
import { workflowAgentFromAgent } from './agent-definition.js';

export interface ValidateWorkflowOptions {
  runtimeIds?: string[];
  /** Legacy logical agent profile ids. */
  profileIds?: string[];
  /** Known application-level skill ids. */
  skillIds?: string[];
  /** Known application-level MCP server ids. */
  mcpServerIds?: string[];
  /** Whether a runtime/profile id can enforce MCP tool grants. */
  mcpSupport?: (runtimeId: string) => boolean | undefined;
  /** Workspace-configured loop limit (`workflow.maxLoopCount`); defaults to `DEFAULT_MAX_LOOP_COUNT`. */
  maxLoopCount?: number;
}

export interface WorkflowValidationOutcome {
  workflow?: WorkflowDefinition;
  result: ValidationResult;
  graph?: WorkflowGraphInfo;
}

export interface WorkflowGraphInfo {
  agentIds: string[];
  entryIds: string[];
  terminalIds: string[];
  preds: Map<string, string[]>;
  succs: Map<string, string[]>;
  /** Agents reachable downstream from each agent (including itself). */
  downstream: Map<string, string[]>;
  /** Agents that can reach each agent (including itself). */
  ancestors: Map<string, string[]>;
  /** Topological order. */
  topo: string[];
}

/** A workflow segment key for an agent. A single-workflow project uses `main`. */
export function segmentOfAgent(def: Pick<WorkflowAgent, 'source_segment'>): string {
  return def.source_segment ?? 'main';
}

export function normalizeWorkflowDefinition(workflow: WorkflowDefinition): ProjectWorkflow {
  const agents: WorkflowAgent[] = workflow.agents.map((agent) => ({
    ...agent,
    inputs: agent.inputs.map((io) => ({ ...io, required: io.required ?? false })),
    outputs: (agent.outputs ?? []).map((output) => ({ ...output })),
    worker: agent.worker ?? workflow.worker ?? 'local',
    ...(agent.ai
      ? {
          ai: {
            agent: agent.ai.agent,
            ...(agent.ai.model ? { model: agent.ai.model } : {}),
            ...(agent.ai.provider ? { provider: agent.ai.provider } : {}),
            ...(agent.ai.reasoningEffort
              ? { reasoningEffort: agent.ai.reasoningEffort }
              : {}),
            ...(agent.ai.maxTokens ? { maxTokens: agent.ai.maxTokens } : {}),
            prompt: agent.ai.prompt,
            timeout_seconds: agent.ai.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
            ...(agent.ai.ask_user_level
              ? { ask_user_level: agent.ai.ask_user_level }
              : {}),
            skills: [...(agent.ai.skills ?? [])],
            mcp: (agent.ai.mcp ?? []).map((binding) => ({
              server: binding.server,
              tools: Array.isArray(binding.tools) ? [...binding.tools] : binding.tools,
            })),
          },
        }
      : {}),
    ...(agent.script
      ? {
          script: {
            language: 'typescript' as const,
            source: agent.script.source,
            timeout_seconds: agent.script.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
    ...(agent.push
      ? {
          push: {
            source: agent.push.source,
            target: agent.push.target,
            timeout_seconds: agent.push.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
    ...(agent.pull
      ? {
          pull: {
            source: agent.pull.source,
            target: agent.pull.target,
            timeout_seconds: agent.pull.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
  }));
  return {
    schema: 'workflow/v1',
    name: workflow.name,
    ...(workflow.description ? { description: workflow.description } : {}),
    agents,
    edges: workflow.edges,
    coordinators: workflow.coordinator
      ? [
          {
            segment: 'main',
            ...(workflow.description ? { goal: workflow.description } : {}),
            ...workflow.coordinator,
            ...(workflow.coordinator.gate
              ? {
                  gate: {
                    enabled: workflow.coordinator.gate.enabled ?? false,
                    max_returns:
                      workflow.coordinator.gate.max_returns ?? DEFAULT_GATE_MAX_RETURNS,
                  },
                }
              : {}),
          } satisfies ProjectCoordinator,
        ]
      : [],
    loops: [
      {
        segment: 'main',
        count: workflow.loop?.count ?? 1,
        ...(workflow.loop?.budget ? { budget: workflow.loop.budget } : {}),
      } satisfies ProjectLoop,
    ],
  };
}

export function projectWorkflowFromWorkflow(workflow: WorkflowDefinition): ProjectWorkflow {
  return normalizeWorkflowDefinition(workflow);
}

/**
 * Expand a workflow-library entry by resolving its agent references. This is
 * the only place where the authoring workflow shape becomes a full workflow
 * definition; project creation and validation use this resolved result.
 */
export function resolveWorkflowEntry(
  input: unknown,
  agents: Map<string, AgentDefinition>,
  options: ValidateWorkflowOptions = {},
): WorkflowValidationOutcome {
  const errors: ValidationIssue[] = [];
  const parsed = workflowLibraryEntrySchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: 'schema',
        message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
        path: issue.path.join('.'),
        severity: 'error',
      });
    }
    return { result: { valid: false, errors, warnings: [] } };
  }
  const entry: WorkflowLibraryEntry = parsed.data;
  const seen = new Set<string>();
  const resolvedAgents: WorkflowAgent[] = [];
  for (const id of entry.agents) {
    if (seen.has(id)) {
      errors.push({
        code: 'duplicate_agent_ref',
        message: `agent "${id}" is referenced more than once`,
        agentId: id,
        severity: 'error',
      });
      continue;
    }
    seen.add(id);
    const agent = agents.get(id);
    if (!agent) {
      errors.push({
        code: 'agent_ref_missing',
        message: `agent "${id}" does not exist in the agent library`,
        agentId: id,
        severity: 'error',
      });
      continue;
    }
    resolvedAgents.push(workflowAgentFromAgent(agent));
  }
  if (errors.length > 0) {
    return { result: { valid: false, errors, warnings: [] } };
  }
  const workflow: WorkflowDefinition = {
    schema: 'workflow-definition/v1',
    id: entry.id,
    name: entry.name,
    revision: entry.revision,
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.worker ? { worker: entry.worker } : {}),
    ...(entry.loop ? { loop: entry.loop } : {}),
    agents: resolvedAgents,
    edges: entry.edges,
    coordinator: entry.coordinator,
  };
  return validateWorkflowDefinition(workflow, options);
}

/**
 * Build graph information for a validated DAG. Returns undefined when the
 * graph has cycles or invalid edge targets (the caller already reported those).
 */
export function analyzeGraph(
  agentIds: string[],
  edges: EdgeDefinition[],
): WorkflowGraphInfo | undefined {
  const idSet = new Set(agentIds);
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of agentIds) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const edge of edges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to)) return undefined;
    preds.get(edge.to)!.push(edge.from);
    succs.get(edge.from)!.push(edge.to);
  }
  // Kahn topological sort, tie-broken by definition order for determinism.
  const orderIndex = new Map(agentIds.map((id, i) => [id, i]));
  const indegree = new Map(agentIds.map((id) => [id, preds.get(id)!.length]));
  const ready = agentIds.filter((id) => indegree.get(id) === 0);
  ready.sort((a, b) => orderIndex.get(a)! - orderIndex.get(b)!);
  const topo: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    topo.push(id);
    for (const next of succs.get(id)!) {
      const d = indegree.get(next)! - 1;
      indegree.set(next, d);
      if (d === 0) {
        ready.push(next);
        ready.sort((a, b) => orderIndex.get(a)! - orderIndex.get(b)!);
      }
    }
  }
  if (topo.length !== agentIds.length) return undefined;

  const downstream = new Map<string, string[]>();
  const ancestors = new Map<string, string[]>();
  const collect = (start: string, next: Map<string, string[]>): string[] => {
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const n of next.get(current)!) {
        if (!seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    // Return in topological order for deterministic processing.
    return topo.filter((id) => seen.has(id));
  };
  for (const id of agentIds) {
    downstream.set(id, collect(id, succs));
    ancestors.set(id, collect(id, preds));
  }
  return {
    agentIds,
    entryIds: agentIds.filter((id) => preds.get(id)!.length === 0),
    terminalIds: agentIds.filter((id) => succs.get(id)!.length === 0),
    preds,
    succs,
    downstream,
    ancestors,
    topo,
  };
}

export function checkIoPath(p: string, kind: 'input' | 'output'): string | undefined {
  if (!p) return 'path is empty';
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p)) return 'path must be workspace-relative';
  if (p.includes('\\')) return 'path must use forward slashes';
  if (p.includes('\0')) return 'path contains an invalid character';
  if (p.split('/').some((seg) => seg === '..')) return 'path must not contain ".."';
  const normalized = path.posix.normalize(p);
  if (normalized === '.' || normalized === '') {
    return 'path must name a file or directory inside the workspace';
  }
  if (normalized.startsWith('..')) return 'path escapes workspace';
  if (normalized !== p && !p.endsWith('/')) return 'path must be normalized';
  const isDir = p.endsWith('/');
  if (kind === 'output') {
    if (normalized !== p) return 'path must be normalized';
    if (normalized === 'records' || normalized.startsWith('records/')) {
      return 'path cannot target records/';
    }
    return undefined;
  }
  if (isDir && normalized !== p) return 'path must be normalized';
  return undefined;
}

export function isReservedWorkspacePath(p: string): boolean {
  const normalized = path.posix.normalize(p);
  return normalized === 'records' || normalized.startsWith('records/');
}

export function validateOutputSpecs(
  agentId: string,
  outputs: Array<{ path: string }>,
  hasAutomation: boolean,
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const [i, output] of outputs.entries()) {
    const problem = checkIoPath(output.path, 'output');
    if (problem) {
      errors.push({
        code: 'invalid_output_path',
        message: `agent "${agentId}" output #${i + 1} (${output.path}): ${problem}`,
        agentId,
        path: `outputs.${i}.path`,
        severity: 'error',
      });
    }
  }
  if (outputs.length > 0 && !hasAutomation) {
    errors.push({
      code: 'outputs_without_automation',
      message: `agent "${agentId}" declares outputs but has no ai or script automation`,
      agentId,
      path: 'outputs',
      severity: 'error',
    });
  }
  return errors;
}

export function validateStringParams(
  agentId: string,
  params: StringParameters,
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  const pathProblem = checkIoPath(params.path, 'input');
  if (pathProblem) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `agent "${agentId}" string parameters file (${params.path}): ${pathProblem}`,
      agentId,
      path: 'string_params.path',
      severity: 'error',
    });
  } else if (params.path.endsWith('/')) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `agent "${agentId}" string parameters path must be a file: ${params.path}`,
      agentId,
      path: 'string_params.path',
      severity: 'error',
    });
  } else if (isReservedWorkspacePath(params.path)) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `agent "${agentId}" string parameters file cannot be under records/`,
      agentId,
      path: 'string_params.path',
      severity: 'error',
    });
  }
  const seen = new Set<string>();
  for (const [i, entry] of params.entries.entries()) {
    if (/[\s{}]/.test(entry.name)) {
      errors.push({
        code: 'invalid_string_params_name',
        message: `agent "${agentId}" string parameter name must not contain spaces or braces: ${entry.name}`,
        agentId,
        path: `string_params.entries.${i}.name`,
        severity: 'error',
      });
    }
    if (seen.has(entry.name)) {
      errors.push({
        code: 'duplicate_string_params_name',
        message: `agent "${agentId}" declares string parameter "${entry.name}" more than once`,
        agentId,
        path: `string_params.entries.${i}.name`,
        severity: 'error',
      });
    }
    seen.add(entry.name);
  }
  return errors;
}

export function validateWorkflowDefinition(
  input: unknown,
  options: ValidateWorkflowOptions = {},
): WorkflowValidationOutcome {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const raw = input as Record<string, unknown>;
    const rawGate = raw.gate;
    if (
      raw.coordinator === undefined &&
      rawGate &&
      typeof rawGate === 'object' &&
      !Array.isArray(rawGate) &&
      (rawGate as Record<string, unknown>).enabled === true
    ) {
      errors.push({
        code: 'gate_without_coordinator',
        message: 'coordinator gate is enabled but the workflow has no coordinator',
        path: 'gate',
        severity: 'error',
      });
    }
  }
  const parsed = workflowDefinitionSchema.safeParse(input);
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
  const workflow = parsed.data;
  const maxLoopCount = options.maxLoopCount ?? DEFAULT_MAX_LOOP_COUNT;
  const loopCount = workflow.loop?.count;
  if (loopCount !== undefined && loopCount > maxLoopCount) {
    errors.push({
      code: 'loop_count_exceeded',
      message: `loop.count (${loopCount}) exceeds the effective limit of ${maxLoopCount}; raise workflow.maxLoopCount in the workspace config.yaml to allow a longer loop`,
      path: 'loop.count',
      severity: 'error',
    });
  }
  const agentIds = workflow.agents.map((n) => n.id);
  const agentMap = new Map<string, WorkflowAgent>();

  if (new Set(agentIds).size !== agentIds.length) {
    errors.push({ code: 'duplicate_agent_id', message: 'agent ids must be unique', severity: 'error' });
  }
  for (const agent of workflow.agents) {
    if (agentMap.has(agent.id)) continue;
    agentMap.set(agent.id, agent);
  }

  if (workflow.coordinator) {
    if (!workflow.coordinator.prompt.trim()) {
      errors.push({
        code: 'coordinator_prompt_missing',
        message: 'coordinator prompt must not be empty',
        path: 'coordinator.prompt',
        severity: 'error',
      });
    }
    if (!workflow.coordinator.agent.trim()) {
      errors.push({
        code: 'coordinator_agent_missing',
        message: 'coordinator agent runtime must not be empty',
        path: 'coordinator.agent',
        severity: 'error',
      });
    }
    const knownAgents = new Set([
      ...(options.runtimeIds ?? []),
      ...(options.profileIds ?? []),
    ]);
    if (knownAgents.size > 0 && !knownAgents.has(workflow.coordinator.agent)) {
      warnings.push({
        code: 'unknown_agent',
        message: `coordinator references unknown agent runtime "${workflow.coordinator.agent}"`,
        path: 'coordinator.agent',
        severity: 'warning',
      });
    }
  }
  if (workflow.agents.length === 0) {
    errors.push({ code: 'no_nodes', message: 'workflow must define at least one agent', severity: 'error' });
  }

  if (workflow.coordinator?.gate?.enabled) {
    const gate = workflow.coordinator.gate;
    if (
      !Number.isInteger(gate.max_returns) ||
      gate.max_returns < 1 ||
      gate.max_returns > MAX_GATE_RETURNS
    ) {
      errors.push({
        code: 'gate_max_returns_invalid',
        message: `coordinator.gate.max_returns must be an integer between 1 and ${MAX_GATE_RETURNS}`,
        path: 'coordinator.gate.max_returns',
        severity: 'error',
      });
    }
  }

  const seenEdges = new Set<string>();
  for (const [i, edge] of workflow.edges.entries()) {
    if (!agentMap.has(edge.from)) {
      errors.push({
        code: 'edge_source_missing',
        message: `edge #${i + 1} references missing source agent "${edge.from}"`,
        severity: 'error',
      });
    }
    if (!agentMap.has(edge.to)) {
      errors.push({
        code: 'edge_target_missing',
        message: `edge #${i + 1} references missing target agent "${edge.to}"`,
        severity: 'error',
      });
    }
    if (edge.from === edge.to) {
      errors.push({
        code: 'self_edge',
        message: `agent "${edge.from}" cannot be its own successor`,
        agentId: edge.from,
        severity: 'error',
      });
    }
    const key = `${edge.from}->${edge.to}`;
    if (seenEdges.has(key)) {
      errors.push({
        code: 'duplicate_edge',
        message: `duplicate edge ${key}`,
        severity: 'error',
      });
    }
    seenEdges.add(key);
  }

  const graph = analyzeGraph(agentIds, workflow.edges);
  if (!graph) {
    errors.push({
      code: 'cycle_or_invalid_graph',
      message: 'workflow edges must form a DAG with valid targets',
      severity: 'error',
    });
  }

  if (graph) {
    if (graph.entryIds.length === 0) {
      errors.push({ code: 'no_entry', message: 'workflow must have at least one entry agent', severity: 'error' });
    }
    if (graph.terminalIds.length === 0) {
      errors.push({ code: 'no_terminal', message: 'workflow must have at least one terminal agent', severity: 'error' });
    }
    const reachable = new Set<string>();
    const stack = [...graph.entryIds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const next of graph.succs.get(id) ?? []) stack.push(next);
    }
    for (const agent of workflow.agents) {
      if (!reachable.has(agent.id)) {
        errors.push({
          code: 'unreachable_node',
          message: `agent "${agent.id}" is not reachable from any entry agent`,
          agentId: agent.id,
          severity: 'error',
        });
      }
    }
    if (
      workflow.coordinator?.gate?.enabled &&
      workflow.agents.every((agent) => (graph.preds.get(agent.id) ?? []).length === 0)
    ) {
      warnings.push({
        code: 'gate_no_upstream',
        message:
          'gate is enabled but every agent in this workflow is an entry agent, so nothing can be returned to',
        path: 'coordinator.gate',
        severity: 'warning',
      });
    }
  }

  const stringParamsByPath = new Map<string, string>();
  for (const agent of workflow.agents) {
    errors.push(
      ...validateOutputSpecs(agent.id, agent.outputs, Boolean(agent.ai || agent.script)),
    );
    for (const [i, io] of agent.inputs.entries()) {
      const problem = checkIoPath(io.path, 'input');
      if (problem) {
        errors.push({
          code: 'invalid_input_path',
          message: `agent "${agent.id}" input #${i + 1} (${io.path}): ${problem}`,
          agentId: agent.id,
          severity: 'error',
        });
        continue;
      }
    }
    if (agent.string_params) {
      errors.push(...validateStringParams(agent.id, agent.string_params));
      const signature = JSON.stringify(agent.string_params.entries);
      const other = stringParamsByPath.get(agent.string_params.path);
      if (other !== undefined && other !== signature) {
        errors.push({
          code: 'string_params_conflict',
          message: `string parameters file "${agent.string_params.path}" is declared with different parameters by another agent`,
          agentId: agent.id,
          severity: 'error',
        });
      } else {
        stringParamsByPath.set(agent.string_params.path, signature);
      }
    }
  }

  // Worker and pass-method rules.
  for (const agent of workflow.agents) {
    const automationCount = [agent.ai, agent.script, agent.push, agent.pull].filter(Boolean).length;
    if (automationCount > 1) {
      errors.push({
        code: 'multiple_workers',
        message: `agent "${agent.id}" cannot combine AI, script, push, and pull automation`,
        agentId: agent.id,
        severity: 'error',
      });
    }
    if (agent.script) {
      if (!agent.script.source.trim()) {
        errors.push({
          code: 'script_source_missing',
          message: `agent "${agent.id}" script source must not be empty`,
          agentId: agent.id,
          severity: 'error',
        });
      }
    }
    if (agent.ai) {
      if (!agent.ai.prompt.trim()) {
        errors.push({ code: 'ai_prompt_missing', message: `agent "${agent.id}" AI prompt must not be empty`, agentId: agent.id, severity: 'error' });
      }
      if (!agent.ai.agent.trim()) {
        errors.push({ code: 'ai_agent_missing', message: `agent "${agent.id}" AI agent runtime must not be empty`, agentId: agent.id, severity: 'error' });
      }
      const knownAgents = new Set([
        ...(options.runtimeIds ?? []),
        ...(options.profileIds ?? []),
      ]);
      if (knownAgents.size > 0 && !knownAgents.has(agent.ai.agent)) {
        warnings.push({
          code: 'unknown_agent',
          message: `agent "${agent.id}" references unknown agent runtime "${agent.ai.agent}"`,
          agentId: agent.id,
          severity: 'warning',
        });
      }
      const skillIds = agent.ai.skills;
      const seenSkills = new Set<string>();
      for (const skillId of skillIds) {
        if (seenSkills.has(skillId)) {
          errors.push({
            code: 'duplicate_skill',
            message: `agent "${agent.id}" selects skill "${skillId}" more than once`,
            agentId: agent.id,
            severity: 'error',
          });
        }
        seenSkills.add(skillId);
        if (options.skillIds && !options.skillIds.includes(skillId)) {
          errors.push({
            code: 'unknown_skill',
            message: `agent "${agent.id}" references unknown skill "${skillId}"`,
            agentId: agent.id,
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
            agentId: agent.id,
            severity: 'error',
          });
        }
        seenMcpServers.add(binding.server);
        if (options.mcpServerIds && !options.mcpServerIds.includes(binding.server)) {
          errors.push({
            code: 'unknown_mcp_server',
            message: `agent "${agent.id}" references unknown MCP server "${binding.server}"`,
            agentId: agent.id,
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
                agentId: agent.id,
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
            agentId: agent.id,
            severity: 'error',
          });
        }
      }
    }
    for (const [field, spec, side] of [
      ['push', agent.push, 'source'],
      ['push', agent.push, 'target'],
      ['pull', agent.pull, 'source'],
      ['pull', agent.pull, 'target'],
    ] as const) {
      if (!spec) continue;
      const value = spec[side];
      const problem = checkIoPath(value, side === 'target' ? 'output' : 'input');
      if (problem || isReservedWorkspacePath(value)) {
        errors.push({
          code: `invalid_${field}_path`,
          message:
            `agent "${agent.id}" ${field} ${side} (${value}): ` +
            (problem ?? 'paths cannot use the system-managed records/ folder'),
          agentId: agent.id,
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
          code: 'transfer_kind_mismatch',
          message: `agent "${agent.id}" ${field} source and target must both be files or both be directories (use a trailing slash for directories)`,
          agentId: agent.id,
          severity: 'error',
        });
      }
      if (agent.pass_method !== 'ai_ready') {
        errors.push({
          code: 'transfer_pass_method',
          message: `agent "${agent.id}" ${field} automation must use pass method "Automation ready"`,
          agentId: agent.id,
          severity: 'error',
        });
      }
    }
    if (agent.pass_method === 'ai_ready') {
      if (!agent.ai && !agent.script && !agent.push && !agent.pull) {
        errors.push({ code: 'ai_ready_without_ai', message: `agent "${agent.id}" uses ai_ready but has no automation`, agentId: agent.id, severity: 'error' });
      }
    }
  }

  const valid = errors.length === 0;
  return {
    workflow,
    graph: graph && valid ? graph : graph,
    result: { valid, errors, warnings },
  };
}

export function ioStatusIsRequired(ios: IoSpec[]): IoSpec[] {
  return ios.filter((io) => io.required);
}
