import {
  DEFAULT_AI_TIMEOUT_SECONDS,
  workflowLibraryEntrySchema,
  workflowDefinitionSchema,
  type EdgeDefinition,
  type WorkflowNode,
  type NodeDefinition,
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
import { workflowNodeFromNode } from './node-definition.js';

export interface ValidateWorkflowOptions {
  runtimeIds?: string[];
  /** Legacy logical agent profile ids. */
  profileIds?: string[];
  /** Known application-level skill ids. */
  skillIds?: string[];
}

export interface WorkflowValidationOutcome {
  workflow?: WorkflowDefinition;
  result: ValidationResult;
  graph?: WorkflowGraphInfo;
}

export interface WorkflowGraphInfo {
  nodeIds: string[];
  entryIds: string[];
  terminalIds: string[];
  preds: Map<string, string[]>;
  succs: Map<string, string[]>;
  /** Nodes reachable downstream from each node (including itself). */
  downstream: Map<string, string[]>;
  /** Nodes that can reach each node (including itself). */
  ancestors: Map<string, string[]>;
  /** Topological order. */
  topo: string[];
}

/** A workflow segment key for a node. A single-workflow project uses `main`. */
export function segmentOfNode(def: Pick<WorkflowNode, 'source_segment'>): string {
  return def.source_segment ?? 'main';
}

export function normalizeWorkflowDefinition(workflow: WorkflowDefinition): ProjectWorkflow {
  const nodes: WorkflowNode[] = workflow.nodes.map((node) => ({
    ...node,
    inputs: node.inputs.map((io) => ({ ...io, required: io.required ?? false })),
    outputs: (node.outputs ?? []).map((output) => ({ ...output })),
    worker: node.worker ?? workflow.worker ?? 'local',
    ...(node.ai
      ? {
          ai: {
            agent: node.ai.agent,
            ...(node.ai.model ? { model: node.ai.model } : {}),
            ...(node.ai.provider ? { provider: node.ai.provider } : {}),
            ...(node.ai.reasoningEffort
              ? { reasoningEffort: node.ai.reasoningEffort }
              : {}),
            ...(node.ai.maxTokens ? { maxTokens: node.ai.maxTokens } : {}),
            prompt: node.ai.prompt,
            timeout_seconds: node.ai.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
            ...(node.ai.ask_user_level
              ? { ask_user_level: node.ai.ask_user_level }
              : {}),
            skills: [...(node.ai.skills ?? [])],
          },
        }
      : {}),
    ...(node.script
      ? {
          script: {
            language: 'typescript' as const,
            source: node.script.source,
            timeout_seconds: node.script.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
    ...(node.push
      ? {
          push: {
            source: node.push.source,
            target: node.push.target,
            timeout_seconds: node.push.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
    ...(node.pull
      ? {
          pull: {
            source: node.pull.source,
            target: node.pull.target,
            timeout_seconds: node.pull.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS,
          },
        }
      : {}),
  }));
  return {
    schema: 'workflow/v1',
    name: workflow.name,
    ...(workflow.description ? { description: workflow.description } : {}),
    nodes,
    edges: workflow.edges,
    coordinators: workflow.coordinator
      ? [
          {
            segment: 'main',
            ...(workflow.description ? { goal: workflow.description } : {}),
            ...workflow.coordinator,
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
 * Expand a workflow-library entry by resolving its node references. This is
 * the only place where the authoring workflow shape becomes a full workflow
 * definition; project creation and validation use this resolved result.
 */
export function resolveWorkflowEntry(
  input: unknown,
  nodes: Map<string, NodeDefinition>,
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
  const resolvedNodes: WorkflowNode[] = [];
  for (const id of entry.nodes) {
    if (seen.has(id)) {
      errors.push({
        code: 'duplicate_node_ref',
        message: `node "${id}" is referenced more than once`,
        nodeId: id,
        severity: 'error',
      });
      continue;
    }
    seen.add(id);
    const node = nodes.get(id);
    if (!node) {
      errors.push({
        code: 'node_ref_missing',
        message: `node "${id}" does not exist in the node library`,
        nodeId: id,
        severity: 'error',
      });
      continue;
    }
    resolvedNodes.push(workflowNodeFromNode(node));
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
    nodes: resolvedNodes,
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
  nodeIds: string[],
  edges: EdgeDefinition[],
): WorkflowGraphInfo | undefined {
  const idSet = new Set(nodeIds);
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of nodeIds) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const edge of edges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to)) return undefined;
    preds.get(edge.to)!.push(edge.from);
    succs.get(edge.from)!.push(edge.to);
  }
  // Kahn topological sort, tie-broken by definition order for determinism.
  const orderIndex = new Map(nodeIds.map((id, i) => [id, i]));
  const indegree = new Map(nodeIds.map((id) => [id, preds.get(id)!.length]));
  const ready = nodeIds.filter((id) => indegree.get(id) === 0);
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
  if (topo.length !== nodeIds.length) return undefined;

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
  for (const id of nodeIds) {
    downstream.set(id, collect(id, succs));
    ancestors.set(id, collect(id, preds));
  }
  return {
    nodeIds,
    entryIds: nodeIds.filter((id) => preds.get(id)!.length === 0),
    terminalIds: nodeIds.filter((id) => succs.get(id)!.length === 0),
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
  nodeId: string,
  outputs: Array<{ path: string }>,
  hasAutomation: boolean,
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const [i, output] of outputs.entries()) {
    const problem = checkIoPath(output.path, 'output');
    if (problem) {
      errors.push({
        code: 'invalid_output_path',
        message: `node "${nodeId}" output #${i + 1} (${output.path}): ${problem}`,
        nodeId,
        path: `outputs.${i}.path`,
        severity: 'error',
      });
    }
  }
  if (outputs.length > 0 && !hasAutomation) {
    errors.push({
      code: 'outputs_without_automation',
      message: `node "${nodeId}" declares outputs but has no ai or script automation`,
      nodeId,
      path: 'outputs',
      severity: 'error',
    });
  }
  return errors;
}

export function validateStringParams(
  nodeId: string,
  params: StringParameters,
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  const pathProblem = checkIoPath(params.path, 'input');
  if (pathProblem) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `node "${nodeId}" string parameters file (${params.path}): ${pathProblem}`,
      nodeId,
      path: 'string_params.path',
      severity: 'error',
    });
  } else if (params.path.endsWith('/')) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `node "${nodeId}" string parameters path must be a file: ${params.path}`,
      nodeId,
      path: 'string_params.path',
      severity: 'error',
    });
  } else if (isReservedWorkspacePath(params.path)) {
    errors.push({
      code: 'invalid_string_params_path',
      message: `node "${nodeId}" string parameters file cannot be under records/`,
      nodeId,
      path: 'string_params.path',
      severity: 'error',
    });
  }
  const seen = new Set<string>();
  for (const [i, entry] of params.entries.entries()) {
    if (/[\s{}]/.test(entry.name)) {
      errors.push({
        code: 'invalid_string_params_name',
        message: `node "${nodeId}" string parameter name must not contain spaces or braces: ${entry.name}`,
        nodeId,
        path: `string_params.entries.${i}.name`,
        severity: 'error',
      });
    }
    if (seen.has(entry.name)) {
      errors.push({
        code: 'duplicate_string_params_name',
        message: `node "${nodeId}" declares string parameter "${entry.name}" more than once`,
        nodeId,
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
  const nodeIds = workflow.nodes.map((n) => n.id);
  const nodeMap = new Map<string, WorkflowNode>();

  if (new Set(nodeIds).size !== nodeIds.length) {
    errors.push({ code: 'duplicate_node_id', message: 'node ids must be unique', severity: 'error' });
  }
  for (const node of workflow.nodes) {
    if (nodeMap.has(node.id)) continue;
    nodeMap.set(node.id, node);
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
  if (workflow.nodes.length === 0) {
    errors.push({ code: 'no_nodes', message: 'workflow must define at least one node', severity: 'error' });
  }

  const seenEdges = new Set<string>();
  for (const [i, edge] of workflow.edges.entries()) {
    if (!nodeMap.has(edge.from)) {
      errors.push({
        code: 'edge_source_missing',
        message: `edge #${i + 1} references missing source node "${edge.from}"`,
        severity: 'error',
      });
    }
    if (!nodeMap.has(edge.to)) {
      errors.push({
        code: 'edge_target_missing',
        message: `edge #${i + 1} references missing target node "${edge.to}"`,
        severity: 'error',
      });
    }
    if (edge.from === edge.to) {
      errors.push({
        code: 'self_edge',
        message: `node "${edge.from}" cannot be its own successor`,
        nodeId: edge.from,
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

  const graph = analyzeGraph(nodeIds, workflow.edges);
  if (!graph) {
    errors.push({
      code: 'cycle_or_invalid_graph',
      message: 'workflow edges must form a DAG with valid targets',
      severity: 'error',
    });
  }

  if (graph) {
    if (graph.entryIds.length === 0) {
      errors.push({ code: 'no_entry', message: 'workflow must have at least one entry node', severity: 'error' });
    }
    if (graph.terminalIds.length === 0) {
      errors.push({ code: 'no_terminal', message: 'workflow must have at least one terminal node', severity: 'error' });
    }
    const reachable = new Set<string>();
    const stack = [...graph.entryIds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const next of graph.succs.get(id) ?? []) stack.push(next);
    }
    for (const node of workflow.nodes) {
      if (!reachable.has(node.id)) {
        errors.push({
          code: 'unreachable_node',
          message: `node "${node.id}" is not reachable from any entry node`,
          nodeId: node.id,
          severity: 'error',
        });
      }
    }
  }

  const stringParamsByPath = new Map<string, string>();
  for (const node of workflow.nodes) {
    errors.push(
      ...validateOutputSpecs(node.id, node.outputs, Boolean(node.ai || node.script)),
    );
    for (const [i, io] of node.inputs.entries()) {
      const problem = checkIoPath(io.path, 'input');
      if (problem) {
        errors.push({
          code: 'invalid_input_path',
          message: `node "${node.id}" input #${i + 1} (${io.path}): ${problem}`,
          nodeId: node.id,
          severity: 'error',
        });
        continue;
      }
    }
    if (node.string_params) {
      errors.push(...validateStringParams(node.id, node.string_params));
      const signature = JSON.stringify(node.string_params.entries);
      const other = stringParamsByPath.get(node.string_params.path);
      if (other !== undefined && other !== signature) {
        errors.push({
          code: 'string_params_conflict',
          message: `string parameters file "${node.string_params.path}" is declared with different parameters by another node`,
          nodeId: node.id,
          severity: 'error',
        });
      } else {
        stringParamsByPath.set(node.string_params.path, signature);
      }
    }
  }

  // Worker and pass-method rules.
  for (const node of workflow.nodes) {
    const automationCount = [node.ai, node.script, node.push, node.pull].filter(Boolean).length;
    if (automationCount > 1) {
      errors.push({
        code: 'multiple_workers',
        message: `node "${node.id}" cannot combine AI, script, push, and pull automation`,
        nodeId: node.id,
        severity: 'error',
      });
    }
    if (node.script) {
      if (!node.script.source.trim()) {
        errors.push({
          code: 'script_source_missing',
          message: `node "${node.id}" script source must not be empty`,
          nodeId: node.id,
          severity: 'error',
        });
      }
    }
    if (node.ai) {
      if (!node.ai.prompt.trim()) {
        errors.push({ code: 'ai_prompt_missing', message: `node "${node.id}" AI prompt must not be empty`, nodeId: node.id, severity: 'error' });
      }
      if (!node.ai.agent.trim()) {
        errors.push({ code: 'ai_agent_missing', message: `node "${node.id}" AI agent runtime must not be empty`, nodeId: node.id, severity: 'error' });
      }
      const knownAgents = new Set([
        ...(options.runtimeIds ?? []),
        ...(options.profileIds ?? []),
      ]);
      if (knownAgents.size > 0 && !knownAgents.has(node.ai.agent)) {
        warnings.push({
          code: 'unknown_agent',
          message: `node "${node.id}" references unknown agent runtime "${node.ai.agent}"`,
          nodeId: node.id,
          severity: 'warning',
        });
      }
      const skillIds = node.ai.skills;
      const seenSkills = new Set<string>();
      for (const skillId of skillIds) {
        if (seenSkills.has(skillId)) {
          errors.push({
            code: 'duplicate_skill',
            message: `node "${node.id}" selects skill "${skillId}" more than once`,
            nodeId: node.id,
            severity: 'error',
          });
        }
        seenSkills.add(skillId);
        if (options.skillIds && !options.skillIds.includes(skillId)) {
          errors.push({
            code: 'unknown_skill',
            message: `node "${node.id}" references unknown skill "${skillId}"`,
            nodeId: node.id,
            severity: 'error',
          });
        }
      }
    }
    for (const [field, spec, side] of [
      ['push', node.push, 'source'],
      ['push', node.push, 'target'],
      ['pull', node.pull, 'source'],
      ['pull', node.pull, 'target'],
    ] as const) {
      if (!spec) continue;
      const value = spec[side];
      const problem = checkIoPath(value, side === 'target' ? 'output' : 'input');
      if (problem || isReservedWorkspacePath(value)) {
        errors.push({
          code: `invalid_${field}_path`,
          message:
            `node "${node.id}" ${field} ${side} (${value}): ` +
            (problem ?? 'paths cannot use the system-managed records/ folder'),
          nodeId: node.id,
          severity: 'error',
        });
      }
    }
    for (const [field, spec] of [
      ['push', node.push],
      ['pull', node.pull],
    ] as const) {
      if (!spec) continue;
      if (spec.source.endsWith('/') !== spec.target.endsWith('/')) {
        errors.push({
          code: 'transfer_kind_mismatch',
          message: `node "${node.id}" ${field} source and target must both be files or both be directories (use a trailing slash for directories)`,
          nodeId: node.id,
          severity: 'error',
        });
      }
      if (node.pass_method !== 'ai_ready') {
        errors.push({
          code: 'transfer_pass_method',
          message: `node "${node.id}" ${field} automation must use pass method "Automation ready"`,
          nodeId: node.id,
          severity: 'error',
        });
      }
    }
    if (node.pass_method === 'ai_ready') {
      if (!node.ai && !node.script && !node.push && !node.pull) {
        errors.push({ code: 'ai_ready_without_ai', message: `node "${node.id}" uses ai_ready but has no automation`, nodeId: node.id, severity: 'error' });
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
