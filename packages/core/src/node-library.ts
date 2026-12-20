import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type {
  NodeSummary,
  NodeDefinition,
  ValidationResult,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { nodeToSummary, validateNode } from './node-definition.js';
import { BUILTIN_NODES } from './builtin-nodes.js';
import {
  assertUniqueName,
  generateLibraryId,
  matchesLibraryIdPattern,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

const NODE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface NodeLibraryOptions {
  dir: string;
  runtimeIds?: () => string[];
  /** Legacy logical profile ids, kept for old workflows/nodes. */
  profileIds?: () => string[];
  /** Known skill ids, used to validate live references. */
  skillIds?: () => string[];
}

export class NodeLibrary {
  constructor(private readonly options: NodeLibraryOptions) {}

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
    for (const node of BUILTIN_NODES) {
      if (deletedBuiltins.has(node.id)) continue;
      const existing = await fs
        .access(this.fileFor(node.id))
        .then(() => true)
        .catch(() => false);
      if (!existing) {
        await atomicWrite(this.fileFor(node.id), toYaml(node));
      }
    }
  }

  /** Legacy node-card files keep their content but adopt the new node schema id. */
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
      if (!data || data.schema !== 'node-card/v1') continue;
      data.schema = 'node/v1';
      await atomicWrite(abs, toYaml(data));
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

  async list(): Promise<NodeSummary[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: NodeSummary[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      let data: unknown;
      try {
        data = YAML.parse(raw);
      } catch {
        continue;
      }
      const outcome = validateNode(data, {
        runtimeIds: this.runtimes(),
        profileIds: this.profiles(),
        skillIds: this.skills(),
      });
      if (!outcome.node) continue;
      out.push(nodeToSummary(outcome.node, outcome.result));
    }
    return out;
  }

  async get(id: string): Promise<NodeDefinition> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`node not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`node "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const outcome = validateNode(data, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
    });
    if (!outcome.node) {
      throw badRequest(`node "${id}" is invalid`, { errors: outcome.result.errors });
    }
    return outcome.node;
  }

  validate(input: unknown): ValidationResult {
    return validateNode(input, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
    }).result;
  }

  private validateForWrite(input: unknown): NodeDefinition {
    const outcome = validateNode(input, {
      runtimeIds: this.runtimes(),
      profileIds: this.profiles(),
      skillIds: this.skills(),
    });
    if (!outcome.node || !outcome.result.valid) {
      throw badRequest('node validation failed', { errors: outcome.result.errors });
    }
    if (!NODE_ID_PATTERN.test(outcome.node.id)) {
      throw badRequest('node id must match ^[a-z0-9][a-z0-9-]*$');
    }
    return outcome.node;
  }

  async create(input: unknown): Promise<NodeDefinition> {
    const prepared = await withGeneratedId(input, {
      prefix: 'node',
      exists: (id) => this.exists(id),
    });
    const node = this.validateForWrite(prepared);
    assertUniqueName('node', node.name, await this.list(), node.id);
    if (await this.exists(node.id)) throw badRequest(`node already exists: ${node.id}`);
    await atomicWrite(this.fileFor(node.id), toYaml(node));
    return node;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<NodeDefinition> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('node revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<NodeDefinition>;
    const node = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('node', node.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(node));
    return node;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<NodeDefinition> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'node',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
      }));
    if (!matchesLibraryIdPattern(targetId)) {
      throw badRequest('node id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (await this.exists(targetId)) throw badRequest(`node already exists: ${targetId}`);
    assertUniqueName('node', targetName, existing, targetId);
    const node = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
      revision: 1,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(node));
    return node;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('node revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`node not found: ${id}`);
      throw err;
    });
    if (BUILTIN_NODES.some((node) => node.id === id)) {
      await this.markBuiltinDeleted(id);
    }
  }
}
