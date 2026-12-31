import {
  COMPONENT_TYPES,
  CONTEXT_COMPONENT_ID,
  type AgentComponent,
  type BlueprintComponent,
  type ComponentDetail,
  type ComponentList,
  type ComponentSummary,
  type ComponentType,
  type ContextComponent,
  type McpComponent,
  type SkillComponent,
  type WorkerComponent,
  type WorkflowComponent,
} from '@brook/contracts';
import {
  AppError,
  matchesStartTerms,
  startSearchTerms,
  type ProductService,
} from '@brook/core';

export interface ComponentListOptions {
  type?: ComponentType;
  q?: string;
  /** Default 200, maximum 500. */
  limit?: number;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

interface ComponentEntry {
  summary: ComponentSummary;
  detail: ComponentDetail;
}

/**
 * Read-only projection of the existing libraries and configuration into the
 * unified Component shape. Nothing here writes files or changes library state.
 * Each ProductService list method is called at most once per call.
 */
async function buildEntries(
  service: ProductService,
  type: ComponentType,
  log?: ComponentListOptions['log'],
): Promise<ComponentEntry[]> {
  switch (type) {
    case 'blueprint': {
      const blueprints = await service.listBlueprints();
      return blueprints.map((blueprint) => {
        const summary: BlueprintComponent = {
          type: 'blueprint',
          ...blueprint,
          valid: blueprint.validation.valid,
        };
        const detail: ComponentDetail = {
          ...summary,
          validation: blueprint.validation,
        };
        return { summary, detail };
      });
    }
    case 'workflow': {
      const workflows = await service.listWorkflows();
      return workflows.map((workflow) => {
        const summary: WorkflowComponent = {
          type: 'workflow',
          id: workflow.id,
          name: workflow.name,
          ...(workflow.description ? { description: workflow.description } : {}),
          revision: workflow.revision,
          valid: workflow.validation.valid,
          agentCount: workflow.agentCount,
          agentIds: workflow.agentIds,
          loopCount: workflow.loopCount,
          usedByBlueprints: workflow.usedByBlueprints,
        };
        const detail: ComponentDetail = {
          ...summary,
          validation: workflow.validation,
        };
        return { summary, detail };
      });
    }
    case 'agent': {
      const agents = await service.listAgents();
      return agents.map((agent) => {
        const summary: AgentComponent = {
          type: 'agent',
          schema: 'agent/v1',
          ...agent,
          valid: agent.validation.valid,
        };
        const detail: ComponentDetail = summary;
        return { summary, detail };
      });
    }
    case 'skill': {
      const skills = await service.listSkills();
      return skills.map((skill) => {
        const summary: SkillComponent = { type: 'skill', ...skill };
        const detail: ComponentDetail = summary;
        return { summary, detail };
      });
    }
    case 'mcp': {
      // listMcpServers only exposes envKeys; never read the full server here.
      const servers = await service.listMcpServers();
      return servers.map((server) => {
        const summary: McpComponent = { type: 'mcp', ...server };
        const detail: ComponentDetail = summary;
        return { summary, detail };
      });
    }
    case 'context': {
      const context = await service.getContext();
      const summary: ContextComponent = {
        type: 'context',
        id: CONTEXT_COMPONENT_ID,
        name: 'Context',
        prompt: context.prompt,
        paths: context.paths,
        appDataDir: context.appDataDir,
      };
      const detail: ComponentDetail = summary;
      return [{ summary, detail }];
    }
    case 'worker': {
      const [presets, workers] = await Promise.all([
        service.listWorkerPresets(),
        Promise.resolve(service.workers.list()),
      ]);
      return presets.map((preset) => {
        const instances = workers.filter((worker) => worker.name === preset.name);
        const summary: WorkerComponent = {
          type: 'worker',
          id: preset.name,
          name: preset.name,
          online: instances.some((worker) => worker.online),
        };
        const detail: ComponentDetail = { ...summary, instances };
        return { summary, detail };
      });
    }
    default: {
      const unknownType: never = type;
      throw new AppError('bad_request', `unknown component type: ${String(unknownType)}`, undefined, 400);
    }
  }
}

function compareEntries(a: ComponentEntry, b: ComponentEntry): number {
  const aValid = 'valid' in a.summary ? Number(a.summary.valid) : 0;
  const bValid = 'valid' in b.summary ? Number(b.summary.valid) : 0;
  return (
    bValid - aValid ||
    a.summary.name.localeCompare(b.summary.name) ||
    a.summary.id.localeCompare(b.summary.id)
  );
}

export async function listComponents(
  service: ProductService,
  options: ComponentListOptions = {},
): Promise<ComponentList> {
  const types: ComponentType[] = options.type ? [options.type] : [...COMPONENT_TYPES];
  const terms = options.q ? startSearchTerms(options.q) : [];
  const limit = options.limit ?? DEFAULT_LIMIT;
  const effectiveLimit = Math.min(Math.max(1, limit), MAX_LIMIT);

  const entries: ComponentEntry[] = [];
  for (const type of types) {
    try {
      const typeEntries = await buildEntries(service, type, options.log);
      entries.push(...typeEntries);
    } catch (error) {
      // A single failing library must not fail the whole list (AC-1.8).
      options.log?.('component projection degraded', {
        type,
        error: String((error as Error)?.message ?? error),
      });
    }
  }

  const filtered = entries.filter((entry) =>
    matchesStartTerms(
      terms,
      entry.summary.id,
      entry.summary.name,
      'description' in entry.summary ? entry.summary.description : undefined,
    ),
  );
  const total = filtered.length;
  const truncated = total > effectiveLimit;
  const components = filtered
    .slice()
    .sort(compareEntries)
    .slice(0, effectiveLimit)
    .map((entry) => entry.summary);
  return { components, total, truncated };
}

export async function getComponent(
  service: ProductService,
  type: ComponentType,
  id: string,
): Promise<ComponentDetail> {
  if (type === 'context' && id !== CONTEXT_COMPONENT_ID) {
    throw new AppError('not_found', `context component not found: ${id}`, undefined, 404);
  }
  const entries = await buildEntries(service, type);
  const found = entries.find((entry) => entry.summary.id === id);
  if (!found) {
    throw new AppError('not_found', `${type} component not found: ${id}`, undefined, 404);
  }
  return found.detail;
}
