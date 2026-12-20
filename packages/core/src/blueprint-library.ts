import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { blueprintSchema, type Blueprint } from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound } from './errors.js';
import {
  assertUniqueName,
  generateLibraryId,
  matchesLibraryIdPattern,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

const BLUEPRINT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface BlueprintLibraryOptions {
  dir: string;
}

export class BlueprintLibrary {
  constructor(private readonly options: BlueprintLibraryOptions) {}

  private get dir(): string {
    return this.options.dir;
  }

  private fileFor(id: string): string {
    return path.join(this.dir, `${id}.yaml`);
  }

  private async exists(id: string): Promise<boolean> {
    return fs.access(this.fileFor(id)).then(() => true).catch(() => false);
  }

  async init(): Promise<void> {
    await ensureDir(this.dir);
  }

  async list(): Promise<Blueprint[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    const out: Blueprint[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      try {
        const parsed = blueprintSchema.safeParse(YAML.parse(raw));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // A malformed library entry is skipped by the list and remains on disk.
      }
    }
    return out;
  }

  async get(id: string): Promise<Blueprint> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`blueprint not found: ${id}`);
    let parsed;
    try {
      parsed = blueprintSchema.safeParse(YAML.parse(raw));
    } catch (err) {
      throw badRequest(`blueprint "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    if (!parsed.success) {
      throw badRequest(`blueprint "${id}" is invalid`, { errors: parsed.error.issues });
    }
    return parsed.data;
  }

  private validateForWrite(input: unknown): Blueprint {
    const parsed = blueprintSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('blueprint validation failed', { errors: parsed.error.issues });
    }
    if (!BLUEPRINT_ID_PATTERN.test(parsed.data.id)) {
      throw badRequest('blueprint id must match ^[a-z0-9][a-z0-9-]*$');
    }
    return parsed.data;
  }

  async create(input: unknown): Promise<Blueprint> {
    const prepared = await withGeneratedId(input, {
      prefix: 'blueprint',
      exists: (id) => this.exists(id),
    });
    const blueprint = this.validateForWrite(prepared);
    assertUniqueName('blueprint', blueprint.name, await this.list(), blueprint.id);
    if (await this.exists(blueprint.id)) {
      throw badRequest(`blueprint already exists: ${blueprint.id}`);
    }
    await atomicWrite(this.fileFor(blueprint.id), toYaml(blueprint));
    return blueprint;
  }

  async update(id: string, input: unknown): Promise<Blueprint> {
    await this.get(id);
    const incoming = trimNameInput(input) as Partial<Blueprint>;
    const blueprint = this.validateForWrite({ ...incoming, id });
    assertUniqueName('blueprint', blueprint.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(blueprint));
    return blueprint;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<Blueprint> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'blueprint',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
      }));
    if (!matchesLibraryIdPattern(targetId)) {
      throw badRequest('blueprint id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (await this.exists(targetId)) {
      throw badRequest(`blueprint already exists: ${targetId}`);
    }
    assertUniqueName('blueprint', targetName, existing, targetId);
    const blueprint = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(blueprint));
    return blueprint;
  }

  async delete(id: string): Promise<void> {
    await this.get(id);
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`blueprint not found: ${id}`);
      throw err;
    });
  }
}
