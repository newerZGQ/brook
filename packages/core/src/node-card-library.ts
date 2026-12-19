import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type {
  NodeCardSummary,
  NodeCardTemplate,
  TemplateValidationResult,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { nodeCardToSummary, validateNodeCard } from './node-card.js';
import { BUILTIN_NODE_CARDS } from './builtin-node-cards.js';

const CARD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface NodeCardLibraryOptions {
  dir: string;
  runtimeIds?: () => string[];
  /** Legacy logical profile ids, kept for old templates/cards. */
  profileIds?: () => string[];
}

export class NodeCardLibrary {
  constructor(private readonly options: NodeCardLibraryOptions) {}

  private get dir(): string {
    return this.options.dir;
  }

  private fileFor(id: string): string {
    return path.join(this.dir, `${id}.yaml`);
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
    const deletedBuiltins = await this.readDeletedBuiltins();
    for (const card of BUILTIN_NODE_CARDS) {
      if (deletedBuiltins.has(card.id)) continue;
      const existing = await fs
        .access(this.fileFor(card.id))
        .then(() => true)
        .catch(() => false);
      if (!existing) {
        await atomicWrite(this.fileFor(card.id), toYaml(card));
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

  async list(): Promise<NodeCardSummary[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: NodeCardSummary[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      let data: unknown;
      try {
        data = YAML.parse(raw);
      } catch {
        continue;
      }
      const outcome = validateNodeCard(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
      if (!outcome.card) continue;
      out.push(nodeCardToSummary(outcome.card, outcome.result));
    }
    return out;
  }

  async get(id: string): Promise<NodeCardTemplate> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`node card not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`node card "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const outcome = validateNodeCard(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.card) {
      throw badRequest(`node card "${id}" is invalid`, { errors: outcome.result.errors });
    }
    return outcome.card;
  }

  validate(input: unknown): TemplateValidationResult {
    return validateNodeCard(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() }).result;
  }

  private validateForWrite(input: unknown): NodeCardTemplate {
    const outcome = validateNodeCard(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.card || !outcome.result.valid) {
      throw badRequest('node card validation failed', { errors: outcome.result.errors });
    }
    if (!CARD_ID_PATTERN.test(outcome.card.id)) {
      throw badRequest('node card id must match ^[a-z0-9][a-z0-9-]*$');
    }
    return outcome.card;
  }

  async create(input: unknown): Promise<NodeCardTemplate> {
    const card = this.validateForWrite(input);
    const existing = await fs
      .access(this.fileFor(card.id))
      .then(() => true)
      .catch(() => false);
    if (existing) throw badRequest(`node card already exists: ${card.id}`);
    await atomicWrite(this.fileFor(card.id), toYaml(card));
    return card;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<NodeCardTemplate> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('node card revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = input as Partial<NodeCardTemplate>;
    const card = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    await atomicWrite(this.fileFor(id), toYaml(card));
    return card;
  }

  async duplicate(id: string, newId?: string): Promise<NodeCardTemplate> {
    const source = await this.get(id);
    const targetId = newId ?? `${id}-copy`;
    if (!CARD_ID_PATTERN.test(targetId)) {
      throw badRequest('node card id must match ^[a-z0-9][a-z0-9-]*$');
    }
    const card = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetId === id ? source.name : `${source.name} (copy)`,
      revision: 1,
    });
    const exists = await fs
      .access(this.fileFor(targetId))
      .then(() => true)
      .catch(() => false);
    if (exists) throw badRequest(`node card already exists: ${targetId}`);
    await atomicWrite(this.fileFor(targetId), toYaml(card));
    return card;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('node card revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`node card not found: ${id}`);
      throw err;
    });
    if (BUILTIN_NODE_CARDS.some((card) => card.id === id)) {
      await this.markBuiltinDeleted(id);
    }
  }
}
