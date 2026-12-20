import {
  workflowLibraryEntrySchema,
  workflowDefinitionSchema,
  workflowDefaultsSchema,
  type EdgeDefinition,
  type WorkflowNode,
  type NodeDefinition,
  type IoSpec,
  type ReturnPathSpec,
  type ValidationIssue,
  type ValidationResult,
  type ProjectWorkflow,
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

export function resolveDefaults(workflow: WorkflowDefinition) {
  return workflowDefaultsSchema.parse(workflow.defaults ?? {});
}

export function normalizeWorkflowDefinition(workflow: WorkflowDefinition): ProjectWorkflow {
  const defaults = resolveDefaults(workflow);
  const returnPaths = workflow.return_paths.map((item) => ({ ...item }));
  const nodes: WorkflowNode[] = workflow.nodes.map((node) => ({
    ...node,
    inputs: node.inputs.map((io) => ({ ...io, required: io.required ?? false })),
    outputs: node.outputs.map((io) => ({ ...io, required: io.required ?? false })),
    max_rounds: node.max_rounds ?? defaults.max_rounds,
    worker: node.worker ?? workflow.worker ?? 'local',
    return_paths: returnPaths,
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
            retries: node.ai.retries ?? defaults.ai_retries,
            timeout_seconds: node.ai.timeout_seconds ?? defaults.ai_timeout_seconds,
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
            retries: node.script.retries ?? defaults.ai_retries,
            timeout_seconds: node.script.timeout_seconds ?? defaults.ai_timeout_seconds,
          },
        }
      : {}),
  }));
  return {
    schema: 'workflow/v1',
    name: workflow.name,
    ...(workflow.description ? { description: workflow.description } : {}),
    defaults,
    nodes,
    edges: workflow.edges,
    rework: workflow.rework,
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
    initial_inputs: entry.initial_inputs,
    ...(entry.worker ? { worker: entry.worker } : {}),
    return_paths: entry.return_paths,
    ...(entry.defaults ? { defaults: entry.defaults } : {}),
    nodes: resolvedNodes,
    edges: entry.edges,
    rework: entry.rework,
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
    if (isDir) return 'outputs must be files, not directories';
    if (normalized !== p) return 'path must be normalized';
    if (normalized === 'records' || normalized.startsWith('records/')) {
      return 'outputs cannot be written under records/';
    }
    return undefined;
  }
  if (isDir && normalized !== p) return 'path must be normalized';
  return undefined;
}

export function checkInitialInputPath(p: string): string | undefined {
  const problem = checkIoPath(p, 'input');
  if (problem) return problem;
  if (p.endsWith('/')) return 'initial inputs must be files, not directories';
  if (p === 'records' || p.startsWith('records/')) {
    return 'initial inputs cannot be written under records/';
  }
  return undefined;
}

function normalizePathForMatch(value: string): string {
  return value.replace(/\/+$/, '');
}

export function isReturnPathSelected(
  returnPaths: ReturnPathSpec[],
  relativePath: string,
): boolean {
  const candidate = normalizePathForMatch(relativePath);
  return returnPaths.some((item) => {
    const selected = normalizePathForMatch(item.path);
    return selected === candidate || candidate.startsWith(`${selected}/`);
  });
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
  if (workflow.nodes.length === 0) {
    errors.push({ code: 'no_nodes', message: 'workflow must define at least one node', severity: 'error' });
  }

  const seenInitialInputPaths = new Set<string>();
  const seenInitialInputNames = new Set<string>();
  for (const [i, doc] of workflow.initial_inputs.entries()) {
    if (doc.type === 'string') {
      const path = doc.path ?? '';
      const name = doc.name?.trim() ?? '';
      const label = `initial input #${i + 1}${path ? ` (${path})` : ''}`;
      const pathProblem = checkInitialInputPath(path);
      if (pathProblem) {
        errors.push({
          code: 'invalid_initial_input_path',
          message: `${label}: ${pathProblem}`,
          severity: 'error',
        });
      }
      if (seenInitialInputPaths.has(path)) {
        errors.push({
          code: 'duplicate_initial_input',
          message: `${label}: initial input paths must be unique`,
          severity: 'error',
        });
      }
      seenInitialInputPaths.add(path);
      if (!name) {
        errors.push({
          code: 'invalid_initial_input_name',
          message: `${label}: string initial input must declare a name`,
          severity: 'error',
        });
      } else {
        if (/[\s{}]/.test(name)) {
          errors.push({
            code: 'invalid_initial_input_name',
            message: `${label}: string initial input names must not contain spaces or braces`,
            severity: 'error',
          });
        }
        if (seenInitialInputNames.has(name)) {
          errors.push({
            code: 'duplicate_initial_input',
            message: `${label}: initial input names must be unique`,
            severity: 'error',
          });
        }
        seenInitialInputNames.add(name);
      }
      if (!(doc.value ?? '').trim()) {
        errors.push({
          code: 'initial_input_empty',
          message: `${label}: string initial input must not be empty`,
          severity: 'error',
        });
      }
      continue;
    }
    const path = doc.path ?? '';
    const label = `initial input #${i + 1}${path ? ` (${path})` : ''}`;
    const problem = checkInitialInputPath(path);
    if (problem) {
      errors.push({
        code: 'invalid_initial_input_path',
        message: `${label}: ${problem}`,
        severity: 'error',
      });
    }
    if (seenInitialInputPaths.has(path)) {
      errors.push({
        code: 'duplicate_initial_input',
        message: `${label}: initial input paths must be unique`,
        severity: 'error',
      });
    }
    seenInitialInputPaths.add(path);
    const bytes =
      doc.encoding === 'base64' ? Buffer.from(doc.content, 'base64').length : doc.content.trim().length;
    if (bytes === 0) {
      errors.push({
        code: 'initial_input_empty',
        message: `${label}: initial input document must not be empty`,
        severity: 'error',
      });
    }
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

  const outputOwner = new Map<string, string>();
  for (const node of workflow.nodes) {
    for (const [i, io] of node.outputs.entries()) {
      const problem = checkIoPath(io.path, 'output');
      if (problem) {
        errors.push({
          code: 'invalid_output_path',
          message: `node "${node.id}" output #${i + 1} (${io.path}): ${problem}`,
          nodeId: node.id,
          severity: 'error',
        });
      }
      const owner = outputOwner.get(io.path);
      if (owner && owner !== node.id) {
        errors.push({
          code: 'duplicate_output_path',
          message: `output "${io.path}" is declared by both "${owner}" and "${node.id}"`,
          nodeId: node.id,
          severity: 'error',
        });
      } else {
        outputOwner.set(io.path, node.id);
      }
    }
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
      if (io.rework_carry) {
        errors.push({
          code: 'rework_carry_on_input',
          message: `node "${node.id}" input "${io.path}" cannot be marked rework_carry; only outputs can be carried on rework`,
          nodeId: node.id,
          severity: 'error',
        });
      }
    }
  }

  // Worker and pass-method rules.
  for (const node of workflow.nodes) {
    if (node.ai && node.script) {
      errors.push({
        code: 'multiple_workers',
        message: `node "${node.id}" cannot have both an AI worker and a script worker`,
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
    if (node.pass_method === 'ai_ready') {
      if (!node.ai && !node.script) {
        errors.push({ code: 'ai_ready_without_ai', message: `node "${node.id}" uses ai_ready but has no AI or script worker`, nodeId: node.id, severity: 'error' });
      }
    }
    const reworkTarget = workflow.rework[node.id];
    if (node.pass_method === 'review') {
      if (!reworkTarget) {
        errors.push({ code: 'review_without_rework', message: `review node "${node.id}" must declare a rework target`, nodeId: node.id, severity: 'error' });
      }
    } else if (reworkTarget) {
      errors.push({ code: 'rework_on_non_review', message: `non-review node "${node.id}" must not declare a rework target`, nodeId: node.id, severity: 'error' });
    }
  }

  for (const [reviewId, targetId] of Object.entries(workflow.rework)) {
    const review = nodeMap.get(reviewId);
    if (!review) {
      errors.push({ code: 'rework_source_missing', message: `rework source "${reviewId}" does not exist`, nodeId: reviewId, severity: 'error' });
      continue;
    }
    if (review.pass_method !== 'review') {
      errors.push({ code: 'rework_on_non_review', message: `"${reviewId}" is not a review node but declares a rework target`, nodeId: reviewId, severity: 'error' });
    }
    if (!nodeMap.has(targetId)) {
      errors.push({ code: 'rework_target_missing', message: `rework target "${targetId}" does not exist`, nodeId: reviewId, severity: 'error' });
      continue;
    }
    if (targetId === reviewId) {
      errors.push({ code: 'rework_target_self', message: `review node "${reviewId}" cannot rework itself`, nodeId: reviewId, severity: 'error' });
    }
    const ancestors = graph?.ancestors.get(reviewId) ?? [];
    if (!ancestors.includes(targetId)) {
      errors.push({ code: 'rework_target_not_ancestor', message: `rework target "${targetId}" must be an ancestor of "${reviewId}"`, nodeId: reviewId, severity: 'error' });
    }
  }

  const allReturnPaths = new Set<string>(
    [...workflow.return_paths, ...workflow.nodes.flatMap((node) => node.return_paths ?? [])].map(
      (item) => item.path,
    ),
  );
  for (const returnPath of allReturnPaths) {
    const problem = checkIoPath(returnPath, 'input');
    if (problem) {
      errors.push({
        code: 'invalid_return_path',
        message: `return path "${returnPath}": ${problem}`,
        severity: 'error',
      });
      continue;
    }
    const normalized = path.posix.normalize(returnPath);
    if (normalized === 'records' || normalized.startsWith('records/')) {
      errors.push({
        code: 'return_path_reserved',
        message: `return path "${returnPath}" cannot point at system records`,
        severity: 'error',
      });
    }
  }

  // Required outputs always return. Other remote output files must be selected
  // explicitly when a downstream node requires them.
  for (const node of workflow.nodes) {
    const targetWorker = node.worker ?? workflow.worker ?? 'local';
    const returnPaths = node.return_paths ?? workflow.return_paths;
    if (targetWorker === 'local') continue;
    const descendants = new Set(graph?.downstream.get(node.id) ?? [node.id]);
    for (const output of node.outputs) {
      if (output.required || isReturnPathSelected(returnPaths, output.path)) continue;
      for (const descendantId of descendants) {
        if (descendantId === node.id) continue;
        const descendant = nodeMap.get(descendantId);
        if (!descendant) continue;
        const consumed = descendant.inputs.some(
          (input) =>
            input.required &&
            (input.path === output.path ||
              (input.path.endsWith('/') && output.path.startsWith(input.path))),
        );
        if (consumed) {
          errors.push({
            code: 'output_not_returned',
            message: `output "${output.path}" of remote node "${node.id}" is required by downstream node "${descendant.id}" but is not covered by the workflow's return paths`,
            nodeId: node.id,
            severity: 'error',
          });
        }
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
