import {
  blueprintSchema,
  workflowDefaultsSchema,
  type Blueprint,
  type BlueprintEndpoint,
  type InitialInputDocument,
  type ProjectSource,
  type ProjectWorkflow,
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
  initialInputs: InitialInputDocument[];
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

export function projectWorkflowKey(input: { segmentIndex: number; nodeId: string }): string {
  return `seg-${input.segmentIndex + 1}-${input.nodeId}`;
}

function inputSignature(input: InitialInputDocument): string {
  return JSON.stringify({
    type: input.type,
    path: input.path ?? '',
    name: input.name ?? '',
    content: input.type === 'file' ? input.content : '',
    value: input.type === 'string' ? input.value ?? '' : '',
    encoding: input.type === 'file' ? input.encoding : 'utf8',
  });
}

function error(
  errors: ValidationIssue[],
  code: string,
  message: string,
  nodeId?: string,
): void {
  errors.push({
    code,
    message,
    ...(nodeId ? { nodeId } : {}),
    severity: 'error',
  });
}

/**
 * Validate a blueprint and compile its referenced workflow segments into one
 * project workflow. The caller resolves each `workflow_id` against the live
 * workflow and node libraries before calling this function.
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
      initialInputs: [],
      source,
    };
  }

  const blueprint = parsed.data;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const initialInputs: InitialInputDocument[] = [];
  const initialInputPaths = new Map<string, string>();
  const initialStringNames = new Map<string, string>();
  const compiledNodes = [];
  const compiledEdges = [];
  const compiledRework: Record<string, string> = {};
  const segmentIndexes = new Map<string, number>();
  const resolvedByKey = new Map(segments.map((segment) => [segment.key, segment]));
  const workflowLabel = (key: string): string =>
    resolvedByKey.get(key)?.workflow.name ?? key;
  const nodeIds = new Map<string, string>();
  const refKey = (endpoint: BlueprintEndpoint): string => `${endpoint.segment}\0${endpoint.node}`;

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

    for (const node of normalized.nodes) {
      const compiledId = projectWorkflowKey({ segmentIndex: index, nodeId: node.id });
      if (compiledId.length > 80) {
        error(
          errors,
          'compiled_node_id_too_long',
          `workflow "${resolved.workflow.name}" node "${node.id}" produces a node id longer than 80 characters`,
        );
      }
      const key = `${segment.key}\0${node.id}`;
      if (nodeIds.has(key)) {
        error(
          errors,
          'duplicate_node_id',
          `workflow "${resolved.workflow.name}" declares node "${node.id}" twice`,
        );
        continue;
      }
      nodeIds.set(key, compiledId);
      compiledNodes.push({
        ...node,
        id: compiledId,
        source_segment: segment.key,
        source_node: node.id,
      });
    }
    for (const edge of normalized.edges) {
      const from = nodeIds.get(`${segment.key}\0${edge.from}`);
      const to = nodeIds.get(`${segment.key}\0${edge.to}`);
      if (!from || !to) {
        error(
          errors,
          'edge_target_missing',
          `workflow "${resolved.workflow.name}" edge ${edge.from} -> ${edge.to} references a missing node`,
        );
        continue;
      }
      compiledEdges.push({ from, to });
    }
    for (const [fromId, toId] of Object.entries(normalized.rework)) {
      const from = nodeIds.get(`${segment.key}\0${fromId}`);
      const to = nodeIds.get(`${segment.key}\0${toId}`);
      if (!from || !to) {
        error(
          errors,
          'rework_target_missing',
          `workflow "${resolved.workflow.name}" rework ${fromId} -> ${toId} references a missing node`,
        );
        continue;
      }
      compiledRework[from] = to;
    }

    for (const item of resolved.workflow.initial_inputs) {
      const path = item.path ?? '';
      const label = `workflow "${resolved.workflow.name}" initial input${path ? ` ${path}` : ''}`;
      if (!path) {
        error(errors, 'initial_input_path_missing', `${label}: path is missing`);
        continue;
      }
      const previousPath = initialInputPaths.get(path);
      if (previousPath !== undefined && previousPath !== inputSignature(item)) {
        error(
          errors,
          'initial_input_conflict',
          `${label} conflicts with another initial input at the same path`,
        );
        continue;
      }
      if (item.type === 'string') {
        const name = item.name?.trim() ?? '';
        if (!name) {
          error(errors, 'initial_input_name_missing', `${label}: string name is missing`);
          continue;
        }
        const previousName = initialStringNames.get(name);
        if (previousName !== undefined && previousName !== path) {
          error(
            errors,
            'initial_input_name_conflict',
            `${label} reuses string input name "${name}" from another path`,
          );
          continue;
        }
        initialStringNames.set(name, path);
      }
      if (previousPath === inputSignature(item)) continue;
      initialInputPaths.set(path, inputSignature(item));
      initialInputs.push(item);
    }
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
    const from = nodeIds.get(refKey(handoff.from));
    const to = nodeIds.get(refKey(handoff.to));
    if (!from || !to) {
      error(
        errors,
        'handoff_target_missing',
        `handoff ${workflowLabel(handoff.from.segment)}/${handoff.from.node} -> ${workflowLabel(handoff.to.segment)}/${handoff.to.node} references a missing node`,
      );
      continue;
    }
    if (handoff.from.segment === handoff.to.segment) {
      error(
        errors,
        'handoff_within_segment',
        `handoff ${workflowLabel(handoff.from.segment)}/${handoff.from.node} -> ${workflowLabel(handoff.to.segment)}/${handoff.to.node} must cross workflows`,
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

  for (const rework of blueprint.rework) {
    const from = nodeIds.get(refKey(rework.from));
    const to = nodeIds.get(refKey(rework.to));
    if (!from || !to) {
      error(
        errors,
        'rework_target_missing',
        `rework ${workflowLabel(rework.from.segment)}/${rework.from.node} -> ${workflowLabel(rework.to.segment)}/${rework.to.node} references a missing node`,
      );
      continue;
    }
    // A blueprint may explicitly choose a cross-segment default target for a
    // review node; the combined validation below still requires it to be an
    // ancestor of that review node.
    compiledRework[from] = to;
  }

  const combined: WorkflowDefinition = {
    schema: 'workflow-definition/v1',
    id: blueprint.id,
    name: blueprint.name,
    revision: 1,
    ...(blueprint.description ? { description: blueprint.description } : {}),
    initial_inputs: initialInputs,
    defaults: workflowDefaultsSchema.parse({}),
    nodes: compiledNodes,
    edges: compiledEdges,
    rework: compiledRework,
  };
  const validation = validateWorkflowDefinition(combined, options);
  const allErrors = [...errors, ...validation.result.errors.filter((item) => !item.code.startsWith('unknown_'))];
  const allWarnings = [...warnings, ...validation.result.warnings];
  const valid = allErrors.length === 0;
  if (!validation.workflow || !valid) {
    return {
      result: { valid: false, errors: allErrors, warnings: allWarnings },
      initialInputs,
      source,
    };
  }
  return {
    result: { valid, errors: [], warnings: allWarnings },
    workflow: {
      schema: 'workflow/v1',
      name: blueprint.name,
      ...(blueprint.description ? { description: blueprint.description } : {}),
      defaults: workflowDefaultsSchema.parse(validation.workflow.defaults ?? {}),
      nodes: validation.workflow.nodes,
      edges: validation.workflow.edges,
      rework: validation.workflow.rework,
    },
    initialInputs,
    source,
  };
}
