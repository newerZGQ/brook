import type {
  AgentDefinition,
  CoordinatorSpec,
  EdgeDefinition,
  VariantBaseStatus,
  ValidationIssue,
  WorkflowAgent,
  WorkflowDefinition,
  WorkflowLibraryEntry,
  WorkflowRef,
  WorkflowVariantAgentOverride,
  WorkflowVariantDiff,
  WorkflowVariantPatch,
} from '@brook/contracts';
import {
  DEFAULT_COORDINATOR_MAX_CALLS,
  DEFAULT_GATE_MAX_RETURNS,
} from '@brook/contracts';
import { sha256 } from './fs.js';

/**
 * Pure helpers for temporary workflow variants: patch application, per-agent
 * overrides, snapshot merging, diff + gate/cache flags, and the content digest.
 * Nothing here reads or writes a workspace.
 */

type CoordinatorPatch = NonNullable<WorkflowVariantPatch['coordinator']>;
type LoopPatch = NonNullable<WorkflowVariantPatch['loop']>;

/** Key-sorted stable JSON used for content digests and diff comparisons. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) out[key] = canonicalize(child);
    }
    return out;
  }
  return value;
}

function cloneEntry(entry: WorkflowLibraryEntry): WorkflowLibraryEntry {
  return structuredClone(entry);
}

function applyCoordinatorPatch(prev: CoordinatorSpec, patch: CoordinatorPatch): CoordinatorSpec {
  const next: CoordinatorSpec = structuredClone(prev);
  if (patch.agent !== undefined) next.agent = patch.agent;
  if (patch.model !== undefined) next.model = patch.model;
  if (patch.provider !== undefined) next.provider = patch.provider;
  if (patch.reasoningEffort !== undefined) next.reasoningEffort = patch.reasoningEffort;
  if (patch.maxTokens !== undefined) next.maxTokens = patch.maxTokens;
  if (patch.prompt !== undefined) next.prompt = patch.prompt;
  if (patch.timeout_seconds !== undefined) next.timeout_seconds = patch.timeout_seconds;
  if (patch.budget) {
    const previous = prev.budget ?? { max_calls: DEFAULT_COORDINATOR_MAX_CALLS };
    next.budget = {
      max_calls: patch.budget.max_calls ?? previous.max_calls,
      ...(patch.budget.max_tokens !== undefined
        ? { max_tokens: patch.budget.max_tokens }
        : previous.max_tokens !== undefined
          ? { max_tokens: previous.max_tokens }
          : {}),
    };
  }
  if (patch.gate) {
    const previous = prev.gate ?? {
      enabled: false,
      max_returns: DEFAULT_GATE_MAX_RETURNS,
    };
    next.gate = {
      enabled: patch.gate.enabled ?? previous.enabled,
      max_returns: patch.gate.max_returns ?? previous.max_returns,
    };
  }
  return next;
}

/**
 * Apply a variant patch to a base entry (create) or an existing variant
 * definition (update). Pure: the input is never mutated.
 *
 * Fixed order (later steps win on conflict):
 * add_agents -> remove_agents -> add_edges -> remove_edges -> coordinator ->
 * loop -> worker -> description. `agent_overrides` is handled by the caller.
 */
export function applyVariantPatch(
  input: WorkflowLibraryEntry,
  patch: WorkflowVariantPatch,
): WorkflowLibraryEntry {
  const next = cloneEntry(input);
  const addAgents = patch.add_agents ?? [];
  const removeAgents = patch.remove_agents ?? [];
  const addEdges = patch.add_edges ?? [];
  const removeEdges = patch.remove_edges ?? [];

  for (const id of addAgents) {
    if (!next.agents.includes(id)) next.agents.push(id);
  }
  if (removeAgents.length > 0) {
    const removed = new Set(removeAgents);
    next.agents = next.agents.filter((id) => !removed.has(id));
    next.edges = next.edges.filter(
      (edge) => !removed.has(edge.from) && !removed.has(edge.to),
    );
  }
  for (const edge of addEdges) {
    if (!next.edges.some((item) => item.from === edge.from && item.to === edge.to)) {
      next.edges.push({ from: edge.from, to: edge.to });
    }
  }
  if (removeEdges.length > 0) {
    next.edges = next.edges.filter(
      (edge) =>
        !removeEdges.some((item) => item.from === edge.from && item.to === edge.to),
    );
  }
  if (patch.coordinator) {
    next.coordinator = applyCoordinatorPatch(next.coordinator, patch.coordinator);
  }
  if (patch.loop !== undefined) {
    if (patch.loop === null) {
      delete next.loop;
    } else {
      const prevLoop = next.loop;
      const loopPatch: LoopPatch = patch.loop;
      next.loop = {
        count: loopPatch.count ?? prevLoop?.count ?? 1,
        ...(loopPatch.budget || prevLoop?.budget
          ? { budget: { ...(prevLoop?.budget ?? {}), ...(loopPatch.budget ?? {}) } }
          : {}),
      };
    }
  }
  if (patch.worker !== undefined) {
    if (patch.worker === null) {
      delete next.worker;
    } else {
      next.worker = patch.worker as WorkflowLibraryEntry['worker'];
    }
  }
  if (patch.description !== undefined) {
    next.description = patch.description;
  }
  return next;
}

/** Apply one per-agent field override to a library agent definition. */
export function applyAgentOverride(
  agent: AgentDefinition,
  override: WorkflowVariantAgentOverride,
): AgentDefinition {
  const next: AgentDefinition = structuredClone(agent);
  if (override.inputs !== undefined) {
    next.inputs = override.inputs.map((io) => ({ ...io }));
  }
  if (override.outputs !== undefined) {
    next.outputs = override.outputs.map((output) => ({ ...output }));
  }
  if (override.pass_method !== undefined) {
    next.pass_method = override.pass_method;
  }
  if (override.ai && next.ai) {
    if (override.ai.prompt !== undefined) next.ai.prompt = override.ai.prompt;
    if (override.ai.ask_user_level !== undefined) {
      next.ai.ask_user_level = override.ai.ask_user_level;
    }
  }
  return next;
}

/**
 * Snapshot agents + overrides -> Agent map fed to `resolveWorkflowEntry`.
 * Ids with no definition in the snapshot stay absent, so the library
 * validator reports `agent_ref_missing`.
 */
export function buildVariantAgentMap(
  baseAgents: AgentDefinition[],
  overrides: WorkflowVariantAgentOverride[],
): Map<string, AgentDefinition> {
  const map = new Map<string, AgentDefinition>();
  const byId = new Map<string, AgentDefinition>();
  for (const agent of baseAgents) byId.set(agent.id, agent);
  for (const agent of baseAgents) map.set(agent.id, agent);
  for (const override of overrides) {
    const base = byId.get(override.agent_id);
    if (base) map.set(override.agent_id, applyAgentOverride(base, override));
  }
  return map;
}

/** Canonical snapshot order: variant references first, then base-only agents. */
export function variantAgentSnapshotOrder(
  definition: WorkflowLibraryEntry,
  baseDefinition: WorkflowLibraryEntry,
): string[] {
  return [...new Set([...definition.agents, ...baseDefinition.agents])];
}

/**
 * Merge newly frozen agents into an existing snapshot and sort by the
 * canonical order. Existing entries are kept untouched (frozen on first
 * reference); only ids missing from `existing` are taken from `incoming`.
 */
export function mergeAgentSnapshot(
  existing: AgentDefinition[],
  incoming: AgentDefinition[],
  definition: WorkflowLibraryEntry,
  baseDefinition: WorkflowLibraryEntry,
): AgentDefinition[] {
  const pool = new Map<string, AgentDefinition>();
  for (const agent of existing) pool.set(agent.id, agent);
  for (const agent of incoming) {
    if (!pool.has(agent.id)) pool.set(agent.id, agent);
  }
  const order = variantAgentSnapshotOrder(definition, baseDefinition);
  const out: AgentDefinition[] = [];
  const used = new Set<string>();
  for (const id of order) {
    const agent = pool.get(id);
    if (agent) {
      out.push(agent);
      used.add(id);
    }
  }
  for (const agent of existing) {
    if (!used.has(agent.id)) {
      out.push(agent);
      used.add(agent.id);
    }
  }
  return out;
}

/** Variant-local checks the library validator has no concept of. */
export function validateVariantOverrides(
  definition: WorkflowLibraryEntry,
  overrides: WorkflowVariantAgentOverride[],
  baseAgents: AgentDefinition[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  const baseById = new Map(baseAgents.map((agent) => [agent.id, agent]));
  for (const override of overrides) {
    const agentId = override.agent_id;
    if (seen.has(agentId)) {
      issues.push({
        code: 'variant_override_duplicate',
        message: `agent "${agentId}" has more than one variant override`,
        agentId,
        path: 'agent_overrides',
        severity: 'error',
      });
      continue;
    }
    seen.add(agentId);
    if (!definition.agents.includes(agentId)) {
      issues.push({
        code: 'variant_override_unknown_agent',
        message: `variant override references agent "${agentId}" which is not in the variant`,
        agentId,
        path: 'agent_overrides',
        severity: 'error',
      });
      continue;
    }
    const base = baseById.get(agentId);
    if (!base) {
      issues.push({
        code: 'variant_override_agent_not_in_base',
        message: `variant override references agent "${agentId}" which does not exist in the agent library`,
        agentId,
        path: 'agent_overrides',
        severity: 'error',
      });
      continue;
    }
    if (override.ai && !base.ai) {
      issues.push({
        code: 'variant_override_ai_missing',
        message: `agent "${agentId}" has no AI automation, so its ai fields cannot be overridden`,
        agentId,
        path: 'agent_overrides',
        severity: 'error',
      });
    }
  }
  return issues;
}

const AGENT_DIFF_FIELDS = [
  'inputs',
  'outputs',
  'pass_method',
  'ai.prompt',
  'ai.ask_user_level',
  'ai.model',
  'ai.skills',
  'ai.mcp',
  'script',
  'push',
  'pull',
  'string_params',
  'worker',
] as const;

type AgentLike = Partial<WorkflowAgent> & Partial<AgentDefinition>;

function agentFieldValue(agent: AgentLike, field: (typeof AGENT_DIFF_FIELDS)[number]): unknown {
  switch (field) {
    case 'ai.prompt':
      return agent.ai?.prompt ?? null;
    case 'ai.ask_user_level':
      return agent.ai?.ask_user_level ?? null;
    case 'ai.model':
      return agent.ai?.model ?? null;
    case 'ai.skills':
      return agent.ai?.skills ?? null;
    case 'ai.mcp':
      return agent.ai?.mcp ?? null;
    case 'inputs':
      return agent.inputs ?? null;
    case 'outputs':
      return agent.outputs ?? null;
    case 'pass_method':
      return agent.pass_method ?? null;
    case 'script':
      return agent.script ?? null;
    case 'push':
      return agent.push ?? null;
    case 'pull':
      return agent.pull ?? null;
    case 'string_params':
      return agent.string_params ?? null;
    case 'worker':
      return agent.worker ?? null;
  }
}

function diffAgentFields(left: AgentLike, right: AgentLike): string[] {
  const fields: string[] = [];
  for (const field of AGENT_DIFF_FIELDS) {
    if (
      stableStringify(agentFieldValue(left, field)) !==
      stableStringify(agentFieldValue(right, field))
    ) {
      fields.push(field);
    }
  }
  return fields;
}

const COORDINATOR_LEAF_ORDER = [
  'agent',
  'model',
  'provider',
  'reasoningEffort',
  'maxTokens',
  'prompt',
  'timeout_seconds',
  'budget.max_calls',
  'budget.max_tokens',
  'gate.enabled',
  'gate.max_returns',
] as const;

function coordinatorLeaf(coordinator: CoordinatorSpec | undefined, key: string): unknown {
  switch (key) {
    case 'agent':
      return coordinator?.agent ?? null;
    case 'model':
      return coordinator?.model ?? null;
    case 'provider':
      return coordinator?.provider ?? null;
    case 'reasoningEffort':
      return coordinator?.reasoningEffort ?? null;
    case 'maxTokens':
      return coordinator?.maxTokens ?? null;
    case 'prompt':
      return coordinator?.prompt ?? null;
    case 'timeout_seconds':
      return coordinator?.timeout_seconds ?? null;
    case 'budget.max_calls':
      return coordinator?.budget?.max_calls ?? DEFAULT_COORDINATOR_MAX_CALLS;
    case 'budget.max_tokens':
      return coordinator?.budget?.max_tokens ?? null;
    case 'gate.enabled':
      return coordinator?.gate?.enabled ?? false;
    case 'gate.max_returns':
      return coordinator?.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS;
    default:
      return null;
  }
}

function coordinatorDiffFields(
  base: CoordinatorSpec | undefined,
  variant: CoordinatorSpec | undefined,
): string[] {
  const fields: string[] = [];
  for (const key of COORDINATOR_LEAF_ORDER) {
    if (
      stableStringify(coordinatorLeaf(base, key)) !==
      stableStringify(coordinatorLeaf(variant, key))
    ) {
      fields.push(key);
    }
  }
  return fields;
}

function loopDiffFields(
  base: WorkflowDefinition['loop'],
  variant: WorkflowDefinition['loop'],
): string[] {
  const fields: string[] = [];
  const baseCount = base?.count ?? 1;
  const variantCount = variant?.count ?? 1;
  if (baseCount !== variantCount) fields.push('count');
  const pairs: Array<[string, unknown, unknown]> = [
    ['budget.max_calls', base?.budget?.max_calls ?? null, variant?.budget?.max_calls ?? null],
    ['budget.max_tokens', base?.budget?.max_tokens ?? null, variant?.budget?.max_tokens ?? null],
  ];
  for (const [name, left, right] of pairs) {
    if (stableStringify(left) !== stableStringify(right)) fields.push(name);
  }
  return fields;
}

function workerChangedDiff(
  base: WorkflowDefinition,
  variant: WorkflowDefinition,
): boolean {
  if ((base.worker ?? 'local') !== (variant.worker ?? 'local')) return true;
  const baseById = new Map(base.agents.map((agent) => [agent.id, agent]));
  for (const agent of variant.agents) {
    const previous = baseById.get(agent.id);
    if (!previous) continue;
    if ((previous.worker ?? null) !== (agent.worker ?? null)) return true;
  }
  return false;
}

const GATE_AGENT_FIELDS = new Set(['pass_method', 'ai.ask_user_level']);
const GATE_COORDINATOR_FIELDS = new Set([
  'gate.enabled',
  'gate.max_returns',
  'budget.max_calls',
  'budget.max_tokens',
]);
const CACHE_COORDINATOR_FIELDS = new Set([
  'prompt',
  'agent',
  'model',
  'provider',
  'reasoningEffort',
  'maxTokens',
  'timeout_seconds',
]);
const CACHE_AGENT_FIELDS = new Set(['ai.prompt', 'ai.model', 'ai.skills', 'ai.mcp']);

/**
 * Structured difference between the resolved base and the resolved variant,
 * including the server-computed `gate_affected` / `cache_affected` flags and a
 * one-line human summary.
 */
export function computeVariantDiff(input: {
  base: WorkflowDefinition;
  variant: WorkflowDefinition;
  baseAgents: AgentDefinition[];
  overrides: WorkflowVariantAgentOverride[];
}): WorkflowVariantDiff {
  const { base, variant, baseAgents, overrides } = input;
  const baseIds = new Set(base.agents.map((agent) => agent.id));
  const variantIds = new Set(variant.agents.map((agent) => agent.id));
  const addedAgents = variant.agents
    .filter((agent) => !baseIds.has(agent.id))
    .map((agent) => agent.id);
  const removedAgents = base.agents
    .filter((agent) => !variantIds.has(agent.id))
    .map((agent) => agent.id);

  const baseEdgeKey = (edge: EdgeDefinition) => `${edge.from}\u0000${edge.to}`;
  const baseEdgeSet = new Set(base.edges.map(baseEdgeKey));
  const variantEdgeSet = new Set(variant.edges.map(baseEdgeKey));
  const addedEdges = variant.edges
    .filter((edge) => !baseEdgeSet.has(baseEdgeKey(edge)))
    .map((edge) => ({ from: edge.from, to: edge.to }));
  const removedEdges = base.edges
    .filter((edge) => !variantEdgeSet.has(baseEdgeKey(edge)))
    .map((edge) => ({ from: edge.from, to: edge.to }));

  const baseAgentsById = new Map(base.agents.map((agent) => [agent.id, agent]));
  const changedAgents: WorkflowVariantDiff['changed_agents'] = [];
  for (const agent of variant.agents) {
    const previous = baseAgentsById.get(agent.id);
    if (!previous) continue;
    const fields = diffAgentFields(previous, agent);
    if (fields.length === 0) continue;
    changedAgents.push({
      agent_id: agent.id,
      fields,
      ...(previous.agent_ref?.revision !== undefined
        ? { base_revision: previous.agent_ref.revision }
        : {}),
    });
  }

  const baseAgentsSnapshotById = new Map(baseAgents.map((agent) => [agent.id, agent]));
  const addedAgentsOverrides: WorkflowVariantDiff['added_agents_overrides'] = [];
  for (const agentId of addedAgents) {
    const defining = baseAgentsSnapshotById.get(agentId);
    const override = overrides.find((item) => item.agent_id === agentId);
    if (!defining || !override) continue;
    const overridden = applyAgentOverride(defining, override);
    const fields = diffAgentFields(defining, overridden);
    if (fields.length === 0) continue;
    addedAgentsOverrides.push({
      agent_id: agentId,
      fields,
      base_revision: defining.revision,
    });
  }

  const coordinatorFields = coordinatorDiffFields(base.coordinator, variant.coordinator);
  const loopFields = loopDiffFields(base.loop, variant.loop);
  const workerChanged = workerChangedDiff(base, variant);
  const descriptionChanged = (base.description ?? null) !== (variant.description ?? null);

  const gateTriggers: string[] = [];
  for (const agent of changedAgents) {
    for (const field of agent.fields) {
      if (GATE_AGENT_FIELDS.has(field)) gateTriggers.push(field);
    }
  }
  for (const agent of addedAgentsOverrides) {
    for (const field of agent.fields) {
      if (GATE_AGENT_FIELDS.has(field)) gateTriggers.push(`${agent.agent_id}.${field}`);
    }
  }
  for (const field of coordinatorFields) {
    if (GATE_COORDINATOR_FIELDS.has(field)) gateTriggers.push(`coordinator.${field}`);
  }
  for (const field of loopFields) {
    gateTriggers.push(`loop.${field}`);
  }
  const gateAffected = gateTriggers.length > 0;

  const cacheReasons: string[] = [];
  for (const field of coordinatorFields) {
    if (CACHE_COORDINATOR_FIELDS.has(field)) cacheReasons.push(`coordinator.${field}`);
  }
  for (const agent of changedAgents) {
    for (const field of agent.fields) {
      if (CACHE_AGENT_FIELDS.has(field)) cacheReasons.push(`${agent.agent_id}.${field}`);
    }
  }
  for (const agent of addedAgentsOverrides) {
    for (const field of agent.fields) {
      if (CACHE_AGENT_FIELDS.has(field)) cacheReasons.push(`${agent.agent_id}.${field}`);
    }
  }
  if (addedAgents.length > 0) cacheReasons.push('新增节点');
  if (removedAgents.length > 0) cacheReasons.push('删除节点');
  if (workerChanged) cacheReasons.push('worker');
  const cacheAffected = cacheReasons.length > 0;

  const summary = buildVariantSummary({
    base,
    addedAgents,
    removedAgents,
    addedEdges,
    removedEdges,
    changedAgents,
    addedAgentsOverrides,
    coordinatorFields,
    loopFields,
    workerChanged,
    descriptionChanged,
    gateAffected,
    gateTriggers,
    cacheAffected,
    cacheReasons,
  });

  return {
    summary,
    added_agents: addedAgents,
    removed_agents: removedAgents,
    added_edges: addedEdges,
    removed_edges: removedEdges,
    changed_agents: changedAgents,
    added_agents_overrides: addedAgentsOverrides,
    coordinator_fields: coordinatorFields,
    loop_fields: loopFields,
    worker_changed: workerChanged,
    description_changed: descriptionChanged,
    gate_affected: gateAffected,
    cache_affected: cacheAffected,
  };
}

function buildVariantSummary(input: {
  base: WorkflowDefinition;
  addedAgents: string[];
  removedAgents: string[];
  addedEdges: EdgeDefinition[];
  removedEdges: EdgeDefinition[];
  changedAgents: WorkflowVariantDiff['changed_agents'];
  addedAgentsOverrides: WorkflowVariantDiff['added_agents_overrides'];
  coordinatorFields: string[];
  loopFields: string[];
  workerChanged: boolean;
  descriptionChanged: boolean;
  gateAffected: boolean;
  gateTriggers: string[];
  cacheAffected: boolean;
  cacheReasons: string[];
}): string {
  const prefix = `相对 ${input.base.name} r${input.base.revision}：`;
  const segments: string[] = [];
  if (input.addedAgents.length > 0) {
    segments.push(`+${input.addedAgents.length} 节点 ${input.addedAgents.join(',')}`);
  }
  if (input.removedAgents.length > 0) {
    segments.push(`-${input.removedAgents.length} 节点 ${input.removedAgents.join(',')}`);
  }
  if (input.addedEdges.length > 0) segments.push(`+${input.addedEdges.length} 条边`);
  if (input.removedEdges.length > 0) segments.push(`-${input.removedEdges.length} 条边`);
  for (const field of input.coordinatorFields) {
    segments.push(`coordinator.${field} 已改`);
  }
  for (const field of input.loopFields) {
    segments.push(`loop.${field} 已改`);
  }
  if (input.changedAgents.length > 0) {
    segments.push(
      `覆盖 Agent ${input.changedAgents
        .map((agent) => `${agent.agent_id}（${agent.fields.join(', ')}）`)
        .join('；')}`,
    );
  }
  if (input.addedAgentsOverrides.length > 0) {
    segments.push(
      `新增节点覆盖：${input.addedAgentsOverrides
        .map((agent) => `${agent.agent_id}（${agent.fields.join(', ')}）`)
        .join('；')}`,
    );
  }
  if (input.workerChanged) segments.push('worker 已改');
  if (input.descriptionChanged) segments.push('description 已改');
  if (segments.length === 0 && !input.gateAffected && !input.cacheAffected) {
    return `${prefix}无变化`;
  }
  segments.push(
    input.gateAffected
      ? `门禁：已变化（${input.gateTriggers.join('、')}）`
      : '门禁：未变化',
  );
  segments.push(
    input.cacheAffected ? `缓存：受影响（${input.cacheReasons.join('、')}）` : '缓存：不受影响',
  );
  return `${prefix}${segments.join('；')}`;
}

/** Content digest of a variant file (excludes status / timestamps / pending_save). */
export function variantContentSha256(input: {
  base: WorkflowRef;
  base_definition: WorkflowLibraryEntry;
  base_agents: AgentDefinition[];
  definition: WorkflowLibraryEntry;
  agent_overrides: WorkflowVariantAgentOverride[];
}): string {
  return sha256(
    stableStringify({
      base: input.base,
      base_definition: input.base_definition,
      base_agents: input.base_agents,
      definition: input.definition,
      agent_overrides: input.agent_overrides,
    }),
  );
}

/** Base drift status computed from the current library revision. */
export function variantBaseStatus(
  base: WorkflowRef,
  current: { revision: number } | null,
): VariantBaseStatus {
  const currentRevision = current ? current.revision : null;
  return {
    base_id: base.id,
    base_name: base.name,
    base_revision: base.revision,
    current_revision: currentRevision,
    outdated: currentRevision !== null && currentRevision > base.revision,
    available: currentRevision !== null,
  };
}
