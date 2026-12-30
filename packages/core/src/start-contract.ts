import type {
  AgentDefinition,
  Blueprint,
  ValidationIssue,
  ValidationResult,
  WorkflowDetail,
  WorkflowLibraryEntry,
} from '@brook/contracts';
import { analyzeGraph } from './workflow.js';
import { projectWorkflowKey } from './blueprint.js';
import { normalizeWorkspacePath } from './workspace-files.js';

/**
 * Pure helpers for starting a project from a conversation.
 *
 * `entryInputsForWorkflow` / `entryInputsForBlueprint` aggregate the entry
 * agents' declared inputs; `unmetEntryInputs` answers whether a request covers
 * the required ones; `declaredInputPaths` classifies declared paths. Nothing
 * here reads a workspace or changes state.
 */

export type EntryPassMethod = 'owner_submit' | 'ai_ready' | 'review';

export interface EntryAgentRef {
  /** Compiled agent id for blueprints (`seg-<n>-<agentId>`), library id for workflows. */
  agent_id: string;
  agent_title: string;
  pass_method: EntryPassMethod;
  segment?: string;
  /** Blueprint only: the original workflow-library agent id before compilation. */
  source_agent_id?: string;
}

export interface EntryInputRequirement {
  agent_id: string;
  agent_title: string;
  segment?: string;
  /** Workspace-relative path; directories end with "/". */
  path: string;
  type: 'file' | 'directory' | 'string_param';
  required: boolean;
  description: string;
  /** string_param only: the parameter name inside the JSON file at `path`. */
  param_name?: string;
  param_default_present?: boolean;
  /** Blueprint only: the original workflow-library agent id before compilation. */
  source_agent_id?: string;
}

export interface BlueprintSegmentRef {
  key: string;
  workflow_id: string;
  workflow_name: string;
  is_entry_segment: boolean;
}

export interface CandidateValidation {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  error_count: number;
  truncated: boolean;
}

const CANDIDATE_ISSUE_LIMIT = 5;
const CANDIDATE_MESSAGE_MAX = 200;

function truncateIssue(issue: ValidationIssue): ValidationIssue {
  const message =
    issue.message.length > CANDIDATE_MESSAGE_MAX
      ? `${issue.message.slice(0, CANDIDATE_MESSAGE_MAX - 1)}…`
      : issue.message;
  return { ...issue, message };
}

/** Truncated view of a server ValidationResult. Never changes its verdict. */
export function summarizeValidation(result: ValidationResult): CandidateValidation {
  const errors = result.errors.slice(0, CANDIDATE_ISSUE_LIMIT).map(truncateIssue);
  const warnings = result.warnings.slice(0, CANDIDATE_ISSUE_LIMIT).map(truncateIssue);
  const messageTruncated =
    result.errors.some((issue) => issue.message.length > CANDIDATE_MESSAGE_MAX) ||
    result.warnings.some((issue) => issue.message.length > CANDIDATE_MESSAGE_MAX);
  return {
    valid: result.valid,
    errors,
    warnings,
    error_count: result.errors.length,
    truncated:
      result.errors.length > errors.length ||
      result.warnings.length > warnings.length ||
      messageTruncated,
  };
}

/** Structural shape of a reusable Agent or a compiled workflow Agent used by the contract helpers. */
export interface AgentInputContractSource {
  id: string;
  name: string;
  pass_method: EntryPassMethod;
  inputs: Array<{ path: string; required: boolean; description?: string }>;
  string_params?: {
    path: string;
    entries: Array<{
      name: string;
      value?: string;
      description?: string;
      required: boolean;
    }>;
  };
}

function requirementsForAgent(
  agent: AgentInputContractSource,
  identity: { agent_id: string; agent_title: string; segment?: string; source_agent_id?: string },
): EntryInputRequirement[] {
  const out: EntryInputRequirement[] = [];
  for (const input of agent.inputs) {
    out.push({
      ...identity,
      path: input.path,
      type: input.path.endsWith('/') ? 'directory' : 'file',
      required: input.required,
      description: input.description ?? '',
    });
  }
  if (agent.string_params) {
    for (const entry of agent.string_params.entries) {
      out.push({
        ...identity,
        path: agent.string_params.path,
        type: 'string_param',
        required: entry.required,
        description: entry.description ?? '',
        param_name: entry.name,
        param_default_present: (entry.value ?? '').trim() !== '',
      });
    }
  }
  return out;
}

function entryContractForAgents(
  agents: AgentInputContractSource[],
  edges: Array<{ from: string; to: string }>,
): { entry_agents: EntryAgentRef[]; entry_inputs: EntryInputRequirement[] } {
  const graph = analyzeGraph(
    agents.map((agent) => agent.id),
    edges,
  );
  if (!graph) return { entry_agents: [], entry_inputs: [] };
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const entry_agents: EntryAgentRef[] = [];
  const entry_inputs: EntryInputRequirement[] = [];
  for (const entryId of graph.entryIds) {
    const agent = byId.get(entryId);
    if (!agent) continue;
    entry_agents.push({
      agent_id: agent.id,
      agent_title: agent.name,
      pass_method: agent.pass_method,
    });
    entry_inputs.push(
      ...requirementsForAgent(agent, { agent_id: agent.id, agent_title: agent.name }),
    );
  }
  return { entry_agents, entry_inputs };
}

/** Entry agents and their declared inputs for a workflow library entry (already valid). */
export function entryInputsForWorkflow(detail: WorkflowDetail): {
  entry_agents: EntryAgentRef[];
  entry_inputs: EntryInputRequirement[];
} {
  return entryContractForAgents(
    detail.agents.map((agent: AgentDefinition) => ({
      id: agent.id,
      name: agent.name,
      pass_method: agent.pass_method,
      inputs: agent.inputs,
      ...(agent.string_params ? { string_params: agent.string_params } : {}),
    })),
    detail.workflow.edges,
  );
}

/** Minimal structural shape of a Blueprint detail (matches BlueprintDetail in service.ts). */
export interface BlueprintContractDetail {
  blueprint: Pick<Blueprint, 'segments' | 'handoffs'>;
  segments: Array<{
    key: string;
    workflow: WorkflowLibraryEntry;
    agents: AgentDefinition[];
  }>;
}

/**
 * Entry agents and declared inputs for a blueprint. The entry set is computed
 * on the compiled graph (the same ids and edges `compileBlueprint` produces),
 * so it matches exactly which agents `startProject` activates.
 */
export function entryInputsForBlueprint(detail: BlueprintContractDetail): {
  entry_agents: EntryAgentRef[];
  entry_inputs: EntryInputRequirement[];
  segments: BlueprintSegmentRef[];
} {
  const blueprint = detail.blueprint;
  const segmentIndexes = new Map<string, number>();
  blueprint.segments.forEach((segment, index) => {
    if (!segmentIndexes.has(segment.key)) segmentIndexes.set(segment.key, index);
  });
  const resolvedByKey = new Map(detail.segments.map((segment) => [segment.key, segment]));
  const incomingSegments = new Set(blueprint.handoffs.map((handoff) => handoff.to.segment));
  const segments: BlueprintSegmentRef[] = blueprint.segments.map((segment) => {
    const resolved = resolvedByKey.get(segment.key);
    return {
      key: segment.key,
      workflow_id: segment.workflow_id,
      workflow_name: resolved?.workflow.name ?? segment.workflow_id,
      is_entry_segment: !incomingSegments.has(segment.key),
    };
  });

  const compiled = new Map<
    string,
    { agent: AgentDefinition; compiledId: string; segment: string }
  >();
  const compiledIds: string[] = [];
  const compiledEdges: Array<{ from: string; to: string }> = [];
  for (const segment of detail.segments) {
    const index = segmentIndexes.get(segment.key);
    if (index === undefined) continue;
    for (const agent of segment.agents) {
      const compiledId = projectWorkflowKey({ segmentIndex: index, agentId: agent.id });
      compiled.set(`${segment.key}\0${agent.id}`, {
        agent,
        compiledId,
        segment: segment.key,
      });
      compiledIds.push(compiledId);
    }
    for (const edge of segment.workflow.edges) {
      const from = compiled.get(`${segment.key}\0${edge.from}`)?.compiledId;
      const to = compiled.get(`${segment.key}\0${edge.to}`)?.compiledId;
      if (from && to) compiledEdges.push({ from, to });
    }
  }
  for (const handoff of blueprint.handoffs) {
    const from = compiled.get(`${handoff.from.segment}\0${handoff.from.agent}`)?.compiledId;
    const to = compiled.get(`${handoff.to.segment}\0${handoff.to.agent}`)?.compiledId;
    if (from && to) compiledEdges.push({ from, to });
  }

  const graph = analyzeGraph(compiledIds, compiledEdges);
  if (!graph) return { entry_agents: [], entry_inputs: [], segments };
  const byCompiledId = new Map([...compiled.values()].map((item) => [item.compiledId, item]));
  const entry_agents: EntryAgentRef[] = [];
  const entry_inputs: EntryInputRequirement[] = [];
  for (const entryId of graph.entryIds) {
    const record = byCompiledId.get(entryId);
    if (!record) continue;
    const source: AgentInputContractSource = {
      id: record.compiledId,
      name: record.agent.name,
      pass_method: record.agent.pass_method,
      inputs: record.agent.inputs,
      ...(record.agent.string_params ? { string_params: record.agent.string_params } : {}),
    };
    entry_agents.push({
      agent_id: record.compiledId,
      agent_title: record.agent.name,
      pass_method: record.agent.pass_method,
      segment: record.segment,
      source_agent_id: record.agent.id,
    });
    entry_inputs.push(
      ...requirementsForAgent(source, {
        agent_id: record.compiledId,
        agent_title: record.agent.name,
        segment: record.segment,
        source_agent_id: record.agent.id,
      }),
    );
  }
  return { entry_agents, entry_inputs, segments };
}

/** Entry agents and declared inputs from plain agent definitions plus edges. */
export function entryInputsForAgents(
  agents: AgentInputContractSource[],
  edges: Array<{ from: string; to: string }>,
): { entry_agents: EntryAgentRef[]; entry_inputs: EntryInputRequirement[] } {
  return entryContractForAgents(agents, edges);
}

function tryNormalize(rel: string): string | undefined {
  try {
    const normalized = normalizeWorkspacePath(rel);
    return normalized === '' ? undefined : normalized;
  } catch {
    return undefined;
  }
}

/** Whether a normalized file path satisfies a declared file or directory path. */
export function pathMatchesDeclaration(normalizedPath: string, declaredPath: string): boolean {
  const declared = tryNormalize(declaredPath);
  if (declared === undefined) return false;
  if (declared.endsWith('/')) return normalizedPath.startsWith(declared);
  return normalizedPath === declared;
}

/**
 * Required entry inputs that the request does not cover:
 * - file: a request file at the same normalized path
 * - directory: a request file under the declared directory
 * - string_param: a non-empty request value for the declared path + name, or a
 *   non-empty declared default
 */
export function unmetEntryInputs(
  requirements: EntryInputRequirement[],
  request: {
    files?: Array<{ path: string; content?: string }>;
    params?: Array<{ path: string; name: string; value: string }>;
  },
): EntryInputRequirement[] {
  const files = (request.files ?? [])
    .map((file) => tryNormalize(file.path))
    .filter((file): file is string => file !== undefined);
  const params = (request.params ?? [])
    .map((param) => ({
      path: tryNormalize(param.path),
      name: param.name,
      value: param.value,
    }))
    .filter((param) => param.path !== undefined);
  const missing: EntryInputRequirement[] = [];
  for (const requirement of requirements) {
    if (!requirement.required) continue;
    let covered = false;
    if (requirement.type === 'file') {
      const target = tryNormalize(requirement.path);
      covered = target !== undefined && files.some((file) => file === target);
    } else if (requirement.type === 'directory') {
      const prefix = tryNormalize(requirement.path);
      covered = prefix !== undefined && files.some((file) => file.startsWith(prefix));
    } else if (requirement.type === 'string_param') {
      if (requirement.param_default_present) {
        covered = true;
      } else {
        const target = tryNormalize(requirement.path);
        covered =
          target !== undefined &&
          params.some(
            (param) =>
              param.path === target &&
              param.name === requirement.param_name &&
              param.value.trim() !== '',
          );
      }
    }
    if (!covered) missing.push(requirement);
  }
  return missing;
}

export interface DeclaredInputAgent {
  id: string;
  title: string;
  inputs: Array<{ path: string; required?: boolean; description?: string }>;
  string_params?: {
    path: string;
    entries: Array<{
      name: string;
      value?: string;
      description?: string;
      required?: boolean;
    }>;
  };
}

/** Declared input paths (files and directories) mapped to the agents that declare them. */
export function declaredInputPaths(
  agents: DeclaredInputAgent[],
): Map<string, Array<{ agentId: string; agentTitle: string }>> {
  const out = new Map<string, Array<{ agentId: string; agentTitle: string }>>();
  for (const agent of agents) {
    for (const input of agent.inputs) {
      const key = tryNormalize(input.path) ?? input.path;
      const owners = out.get(key) ?? [];
      owners.push({ agentId: agent.id, agentTitle: agent.title });
      out.set(key, owners);
    }
  }
  return out;
}

/** Declared string-parameter files and their parameter names, keyed by normalized path. */
export function declaredStringParams(agents: DeclaredInputAgent[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const agent of agents) {
    if (!agent.string_params) continue;
    const key = tryNormalize(agent.string_params.path) ?? agent.string_params.path;
    const names = out.get(key) ?? new Set<string>();
    for (const entry of agent.string_params.entries) names.add(entry.name);
    out.set(key, names);
  }
  return out;
}

/** Normalize a path for comparisons without throwing; returns undefined when invalid. */
export function normalizeForComparison(path: string): string | undefined {
  return tryNormalize(path);
}
