import type {
  AgentDefinition,
  AgentSummary,
  ContextFileEntry,
  ContextPath,
  ContextUpdate,
  ContextView,
  EnvironmentVariables,
} from '@brook/contracts';

/**
 * Extract every file an agent is allowed to work with from its definition.
 * The file declarations remain part of the agent (they drive workflow
 * readiness and output checks), but Context is the single management surface
 * for them.
 */
export function contextFilesForAgent(agent: AgentDefinition | AgentSummary): ContextFileEntry[] {
  const files: ContextFileEntry[] = [];
  for (const input of agent.inputs) {
    files.push({
      agentId: agent.id,
      agentName: agent.name,
      kind: 'input',
      path: input.path,
      required: input.required,
      description: input.description,
    });
  }
  for (const output of agent.outputs) {
    files.push({
      agentId: agent.id,
      agentName: agent.name,
      kind: 'output',
      path: output.path,
      required: true,
      description: output.description,
    });
  }
  if (agent.string_params) {
    files.push({
      agentId: agent.id,
      agentName: agent.name,
      kind: 'parameter',
      path: agent.string_params.path,
      required: false,
      description: `${agent.string_params.entries.length} string parameter${
        agent.string_params.entries.length === 1 ? '' : 's'
      }`,
    });
  }
  for (const [direction, spec] of [
    ['push', agent.push],
    ['pull', agent.pull],
  ] as const) {
    if (!spec) continue;
    files.push({
      agentId: agent.id,
      agentName: agent.name,
      kind: 'transfer',
      path: spec.source,
      required: true,
      description: `${direction} source`,
    });
    files.push({
      agentId: agent.id,
      agentName: agent.name,
      kind: 'transfer',
      path: spec.target,
      required: true,
      description: `${direction} target`,
    });
  }
  return files;
}

export function buildContextView(
  env: EnvironmentVariables,
  paths: ContextPath[],
  agents: Array<AgentDefinition | AgentSummary>,
): ContextView {
  const agentContexts = agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    revision: agent.revision,
    files: contextFilesForAgent(agent),
  }));
  return {
    schema: 'context/v1',
    env: { ...env },
    paths: paths.map((entry) => ({ ...entry })),
    files: agentContexts.flatMap((agent) => agent.files),
    agents: agentContexts,
  };
}

/**
 * Owns the shared Context configuration. All agent environment, path, and
 * file lookups go through this object instead of reading config fields
 * directly.
 */
export class ContextManager {
  constructor(
    private readonly envValue: EnvironmentVariables,
    private readonly pathsValue: ContextPath[],
  ) {}

  static fromConfig(config: { context: { env: EnvironmentVariables; paths: ContextPath[] } }): ContextManager {
    return new ContextManager(config.context.env, config.context.paths);
  }

  environment(): EnvironmentVariables {
    return this.envValue;
  }

  paths(): ContextPath[] {
    return this.pathsValue;
  }

  /** Paths that the runtime sandbox is allowed to write to. */
  writablePaths(): ContextPath[] {
    return this.pathsValue.filter((entry) => entry.access === 'write');
  }

  applyUpdate(input: ContextUpdate): void {
    if (input.env !== undefined) {
      for (const key of Object.keys(this.envValue)) delete this.envValue[key];
      Object.assign(this.envValue, input.env);
    }
    if (input.paths !== undefined) {
      this.pathsValue.splice(0, this.pathsValue.length, ...input.paths);
    }
  }
}
