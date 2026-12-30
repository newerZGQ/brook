import {
  blueprintSchema,
  type Blueprint,
  type BlueprintEndpoint,
  type ProjectSource,
  type ProjectWorkflow,
  type ProjectCoordinator,
  type ProjectLoop,
  type ValidationIssue,
  type ValidationResult,
  type WorkflowDefinition,
} from '@brook/contracts';
import {
  normalizeWorkflowDefinition,
  validateWorkflowDefinition,
  type ValidateWorkflowOptions,
} from './workflow.js';

export interface BlueprintCompilation {
  result: ValidationResult;
  workflow?: ProjectWorkflow;
  source: ProjectSource;
}

export interface ResolvedBlueprintSegment {
  key: string;
  workflow: WorkflowDefinition;
}

export function sourceFromWorkflow(workflow: WorkflowDefinition): ProjectSource {
  return {
    segments: [
      {
        key: 'main',
        workflow: {
          id: workflow.id,
          name: workflow.name,
          revision: workflow.revision,
        },
      },
    ],
  };
}

export function projectWorkflowKey(input: { segmentIndex: number; agentId: string }): string {
  return `seg-${input.segmentIndex + 1}-${input.agentId}`;
}

function error(
  errors: ValidationIssue[],
  code: string,
  message: string,
  agentId?: string,
): void {
  errors.push({
    code,
    message,
    ...(agentId ? { agentId } : {}),
    severity: 'error',
  });
}

/**
 * Validate a blueprint and compile its referenced workflow segments into one
 * project workflow. The caller resolves each `workflow_id` against the live
 * workflow and agent libraries before calling this function.
 */
export function compileBlueprint(
  input: Blueprint,
  segments: ResolvedBlueprintSegment[],
  options: ValidateWorkflowOptions = {},
): BlueprintCompilation {
  const parsed = blueprintSchema.safeParse(input);
  const source: ProjectSource = {
    blueprint: { id: typeof input.id === 'string' ? input.id : '', name: input.name ?? '' },
    segments: Array.isArray(input.segments)
      ? input.segments.map((segment) => ({
          key: segment.key,
          workflow: {
            id: segment.workflow_id,
            name: segment.workflow_id,
            revision: 1,
          },
        }))
      : [],
  };
  if (!parsed.success) {
    return {
      result: {
        valid: false,
        errors: parsed.error.issues.map((issue) => ({
          code: 'schema',
          message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
          path: issue.path.join('.'),
          severity: 'error' as const,
        })),
        warnings: [],
      },
      source,
    };
  }

  const blueprint = parsed.data;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const compiledAgents = [];
  const compiledEdges = [];
  const compiledCoordinators: ProjectCoordinator[] = [];
  const compiledLoops: ProjectLoop[] = [];
  const segmentIndexes = new Map<string, number>();
  const resolvedByKey = new Map(segments.map((segment) => [segment.key, segment]));
  const workflowLabel = (key: string): string =>
    resolvedByKey.get(key)?.workflow.name ?? key;
  const agentIds = new Map<string, string>();
  const refKey = (endpoint: BlueprintEndpoint): string => `${endpoint.segment}\0${endpoint.agent}`;

  for (const [index, segment] of blueprint.segments.entries()) {
    if (segmentIndexes.has(segment.key)) {
      error(
        errors,
        'duplicate_segment_key',
        `blueprint references duplicate workflow key "${segment.key}"`,
      );
      continue;
    }
    segmentIndexes.set(segment.key, index);
    const resolved = resolvedByKey.get(segment.key);
    if (!resolved) {
      error(
        errors,
        'workflow_ref_missing',
        `missing workflow "${segment.workflow_id}"`,
      );
      continue;
    }

    let normalized;
    try {
      normalized = normalizeWorkflowDefinition(resolved.workflow);
    } catch (err) {
      error(
        errors,
        'workflow_invalid',
        `workflow "${resolved.workflow.name}": ${String((err as Error).message ?? err)}`,
      );
      continue;
    }

    for (const agent of normalized.agents) {
      const compiledId = projectWorkflowKey({ segmentIndex: index, agentId: agent.id });
      if (compiledId.length > 80) {
        error(
          errors,
          'compiled_agent_id_too_long',
          `workflow "${resolved.workflow.name}" agent "${agent.id}" produces an agent id longer than 80 characters`,
        );
      }
      const key = `${segment.key}\0${agent.id}`;
      if (agentIds.has(key)) {
        error(
          errors,
          'duplicate_agent_id',
          `workflow "${resolved.workflow.name}" declares agent "${agent.id}" twice`,
        );
        continue;
      }
      agentIds.set(key, compiledId);
      compiledAgents.push({
        ...agent,
        id: compiledId,
        source_segment: segment.key,
        source_agent: agent.id,
      });
    }
    for (const edge of normalized.edges) {
      const from = agentIds.get(`${segment.key}\0${edge.from}`);
      const to = agentIds.get(`${segment.key}\0${edge.to}`);
      if (!from || !to) {
        error(
          errors,
          'edge_target_missing',
          `workflow "${resolved.workflow.name}" edge ${edge.from} -> ${edge.to} references a missing agent`,
        );
        continue;
      }
      compiledEdges.push({ from, to });
    }
    if (normalized.coordinators.length === 0) {
      error(
        errors,
        'coordinator_missing',
        `workflow "${resolved.workflow.name}" has no coordinator`,
      );
    } else {
      const coordinator = normalized.coordinators[0]!;
      compiledCoordinators.push({
        ...coordinator,
        segment: segment.key,
      });
    }
    const loop = normalized.loops?.[0];
    compiledLoops.push({
      segment: segment.key,
      count: loop?.count ?? 1,
      ...(loop?.budget ? { budget: loop.budget } : {}),
    });

    const sourceSegment = source.segments.find((item) => item.key === segment.key);
    if (sourceSegment) {
      sourceSegment.workflow = {
        id: resolved.workflow.id,
        name: resolved.workflow.name,
        revision: resolved.workflow.revision,
      };
    }
  }

  for (const handoff of blueprint.handoffs) {
    const from = agentIds.get(refKey(handoff.from));
    const to = agentIds.get(refKey(handoff.to));
    if (!from || !to) {
      error(
        errors,
        'handoff_target_missing',
        `handoff ${workflowLabel(handoff.from.segment)}/${handoff.from.agent} -> ${workflowLabel(handoff.to.segment)}/${handoff.to.agent} references a missing agent`,
      );
      continue;
    }
    if (handoff.from.segment === handoff.to.segment) {
      error(
        errors,
        'handoff_within_segment',
        `handoff ${workflowLabel(handoff.from.segment)}/${handoff.from.agent} -> ${workflowLabel(handoff.to.segment)}/${handoff.to.agent} must cross workflows`,
      );
      continue;
    }
    compiledEdges.push({ from, to });
  }

  if (blueprint.segments.length > 1) {
    const parent = new Map(blueprint.segments.map((segment) => [segment.key, segment.key]));
    const find = (key: string): string => {
      let current = key;
      while (parent.get(current) !== current) {
        const next = parent.get(current)!;
        parent.set(current, parent.get(next) ?? next);
        current = next;
      }
      return current;
    };
    const union = (left: string, right: string): void => {
      const a = find(left);
      const b = find(right);
      if (a !== b) parent.set(a, b);
    };
    for (const handoff of blueprint.handoffs) {
      if (segmentIndexes.has(handoff.from.segment) && segmentIndexes.has(handoff.to.segment)) {
        union(handoff.from.segment, handoff.to.segment);
      }
    }
    const roots = new Set(blueprint.segments.map((segment) => find(segment.key)));
    if (roots.size > 1) {
      error(
        errors,
        'segments_disconnected',
        'all workflows must be connected into one project flow by handoffs',
      );
    }
  }

  const combined: WorkflowDefinition = {
    schema: 'workflow-definition/v1',
    id: blueprint.id,
    name: blueprint.name,
    revision: 1,
    ...(blueprint.description ? { description: blueprint.description } : {}),
    agents: compiledAgents,
    edges: compiledEdges,
  };
  const validation = validateWorkflowDefinition(combined, options);
  const allErrors = [...errors, ...validation.result.errors.filter((item) => !item.code.startsWith('unknown_'))];
  const allWarnings = [...warnings, ...validation.result.warnings];
  const valid = allErrors.length === 0;
  if (!validation.workflow || !valid) {
    return {
      result: { valid: false, errors: allErrors, warnings: allWarnings },
      source,
    };
  }
  return {
    result: { valid, errors: [], warnings: allWarnings },
    workflow: {
      schema: 'workflow/v1',
      name: blueprint.name,
      ...(blueprint.description ? { description: blueprint.description } : {}),
      agents: validation.workflow.agents,
      edges: validation.workflow.edges,
      coordinators: compiledCoordinators,
      loops: compiledLoops,
    },
    source,
  };
}
