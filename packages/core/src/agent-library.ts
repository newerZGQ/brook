import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type {
  AgentSummary,
  AgentDefinition,
  ValidationResult,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { agentToSummary, validateAgent } from './agent-definition.js';
import { BUILTIN_AGENTS } from './builtin-agents.js';
import { migrateAgentVocabulary } from './legacy-vocabulary.js';
import {
  assertUniqueName,
  generateLibraryId,
  matchesLibraryIdPattern,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface AgentLibraryOptions {
  dir: string;
  runtimeIds?: () => string[];
  /** Legacy logical profile ids, kept for old workflows/agents. */
  profileIds?: () => string[];
  /** Known skill ids, used to validate live references. */
  skillIds?: () => string[];
  /** Known MCP server ids, used to validate live references. */
  mcpServerIds?: () => string[];
  /** Runtime/profile MCP support lookup. */
  mcpSupport?: (runtimeId: string) => boolean | undefined;
}

export class AgentLibrary {
  constructor(private readonly options: AgentLibraryOptions) {}

  private get dir(): string {
    return this.options.dir;
  }

  private fileFor(id: string): string {
    return path.join(this.dir, `${id}.yaml`);
  }

  private async exists(id: string): Promise<boolean> {
    return fs.access(this.fileFor(id)).then(() => true).catch(() => false);
  }

  private deletedBuiltinsFile(): string {
    return path.join(this.dir, '.deleted-builtins');
  }

  private async readDeletedBuiltins(): Promise<Set<string>> {
    try {
      const raw = await fs.readFile(this.deletedBuiltinsFile(), 'utf8');
      const data = YAML.parse(raw) as { deleted?: unknown } | null;
      const ids = Array.isArray(data?.deleted)
        ? data.deleted.filter((id): id is string => typeof id === 'string')
        : [];
      return new Set(ids);
    } catch {
      return new Set();
    }
  }

  private async markBuiltinDeleted(id: string): Promise<void> {
    const deleted = await this.readDeletedBuiltins();
    if (deleted.has(id)) return;
    deleted.add(id);
    await atomicWrite(this.deletedBuiltinsFile(), toYaml({ deleted: [...deleted].sort() }));
  }

  async init(): Promise<void> {
    await ensureDir(this.dir);
    await this.migrateLegacyFiles();
    const deletedBuiltins = await this.readDeletedBuiltins();
    for (const agent of BUILTIN_AGENTS) {
      if (deletedBuiltins.has(agent.id)) continue;
      const existing = await fs
        .access(this.fileFor(agent.id))
        .then(() => true)
        .catch(() => false);
      if (!existing) {
        await atomicWrite(this.fileFor(agent.id), toYaml(agent));
      }
    }
  }

  /** Legacy node-card files keep their content but adopt the new agent schema id. */
  private async migrateLegacyFiles(): Promise<void> {
    const files = (await fs.readdir(this.dir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    for (const file of files) {
      const abs = path.join(this.dir, file);
      let data: Record<string, unknown> | null;
      try {
        const parsed = YAML.parse(await fs.readFile(abs, 'utf8'));
        data = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        continue;
      }
      if (!data) continue;
      const legacy = data.schema === 'node-card/v1' || data.schema === 'node/v1';
      const before = JSON.stringify(data);
      if (legacy) data.schema = 'agent/v1';
      migrateAgentVocabulary(data);
      if (legacy || JSON.stringify(data) !== before) {
        await atomicWrite(abs, toYaml(data));
      }
    }
  }

  private profiles(): string[] | undefined {
    const ids = this.options.profileIds?.();
    return ids && ids.length > 0 ? ids : undefined;
  }

  private runtimes(): string[] | undefined {
    const ids = this.options.runtimeIds?.();
    return ids && ids.length > 0 ? ids : undefined;
  }

  private skills(): string[] | undefined {
    return this.options.skillIds?.();
  }

  private mcpServers(): string[] | undefined {
    return this.options.mcpServerIds?.();
  }

  async list(): Promise<AgentSummary[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: AgentSummary[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      let data: unknown;
      try {
        data = YAML.parse(raw);
      } catch {
        continue;
      }
      const outcome = validateAgent(data, {
        runtimeIds: this.runtimes(),
        profileIds: this.profiles(),
        skillIds: this.skills(),
        mcpServerIds: this.mcpServers(),
        mcpSupport: this.options.mcpSupport,
      });
      if (!outcome.agent) continue;
      out.push(agentToSummary(outcome.agent, outcome.result));
    }
    return out;
  }

  async get(id: string): Promise<AgentDefinition> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`agent not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`agent "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const outcome = validateAgent(data, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
      mcpServerIds: this.mcpServers(),
      mcpSupport: this.options.mcpSupport,
    });
    if (!outcome.agent) {
      throw badRequest(`agent "${id}" is invalid`, { errors: outcome.result.errors });
    }
    return outcome.agent;
  }

  validate(input: unknown): ValidationResult {
    return validateAgent(input, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
      mcpServerIds: this.mcpServers(),
      mcpSupport: this.options.mcpSupport,
    }).result;
  }

  private validateForWrite(input: unknown): AgentDefinition {
    const outcome = validateAgent(input, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
      mcpServerIds: this.mcpServers(),
      mcpSupport: this.options.mcpSupport,
    });
    if (!outcome.agent || !outcome.result.valid) {
      throw badRequest('agent validation failed', { errors: outcome.result.errors });
    }
    if (!AGENT_ID_PATTERN.test(outcome.agent.id)) {
      throw badRequest('agent id must match ^[a-z0-9][a-z0-9-]*$');
    }
    return outcome.agent;
  }

  async create(input: unknown): Promise<AgentDefinition> {
    const prepared = await withGeneratedId(input, {
      prefix: 'agent',
      exists: (id) => this.exists(id),
    });
    const agent = this.validateForWrite(prepared);
    assertUniqueName('agent', agent.name, await this.list(), agent.id);
    if (await this.exists(agent.id)) throw badRequest(`agent already exists: ${agent.id}`);
    await atomicWrite(this.fileFor(agent.id), toYaml(agent));
    return agent;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<AgentDefinition> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('agent revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<AgentDefinition>;
    const agent = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('agent', agent.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(agent));
    return agent;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<AgentDefinition> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'agent',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
      }));
    if (!matchesLibraryIdPattern(targetId)) {
      throw badRequest('agent id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (await this.exists(targetId)) throw badRequest(`agent already exists: ${targetId}`);
    assertUniqueName('agent', targetName, existing, targetId);
    const agent = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
      revision: 1,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(agent));
    return agent;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('agent revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`agent not found: ${id}`);
      throw err;
    });
    if (BUILTIN_AGENTS.some((agent) => agent.id === id)) {
      await this.markBuiltinDeleted(id);
    }
  }
}
