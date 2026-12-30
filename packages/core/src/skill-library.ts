import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { skillSchema, type Skill } from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import {
  assertUniqueName,
  generateLibraryId,
  matchesLibraryIdPattern,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

export interface SkillLibraryOptions {
  dir: string;
}

/**
 * Application-level library of reusable instruction blocks. A skill is a
 * plain file and an agent only stores its id. Projects snapshot the selected
 * skills when they are created.
 */
export class SkillLibrary {
  constructor(private readonly options: SkillLibraryOptions) {}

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

  async list(): Promise<Skill[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    const out: Skill[] = [];
    for (const file of files.sort()) {
      try {
        const parsed = skillSchema.safeParse(
          YAML.parse(await fs.readFile(path.join(this.dir, file), 'utf8')),
        );
        if (parsed.success) out.push(parsed.data);
      } catch {
        // A malformed library entry is skipped and remains on disk.
      }
    }
    return out;
  }

  async get(id: string): Promise<Skill> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`skill not found: ${id}`);
    let parsed;
    try {
      parsed = skillSchema.safeParse(YAML.parse(raw));
    } catch (err) {
      throw badRequest(`skill "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    if (!parsed.success) {
      throw badRequest(`skill "${id}" is invalid`, { errors: parsed.error.issues });
    }
    return parsed.data;
  }

  validateEntry(input: unknown): import('@brook/contracts').ValidationResult {
    const parsed = skillSchema.safeParse(input);
    if (parsed.success) {
      return { valid: true, errors: [], warnings: [] };
    }
    return {
      valid: false,
      errors: parsed.error.issues.map((issue) => ({
        code: 'schema',
        message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
        path: issue.path.join('.'),
        severity: 'error' as const,
      })),
      warnings: [],
    };
  }

  private validateForWrite(input: unknown): Skill {
    const parsed = skillSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('skill validation failed', { errors: parsed.error.issues });
    }
    if (!matchesLibraryIdPattern(parsed.data.id)) {
      throw badRequest('skill id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (!parsed.data.name.trim()) {
      throw badRequest('skill name must not be empty');
    }
    if (!parsed.data.instructions.trim()) {
      throw badRequest('skill instructions must not be empty');
    }
    return parsed.data;
  }

  async create(input: unknown): Promise<Skill> {
    const prepared = await withGeneratedId(input, {
      prefix: 'skill',
      exists: (id) => this.exists(id),
    });
    const skill = this.validateForWrite(prepared);
    assertUniqueName('skill', skill.name, await this.list(), skill.id);
    if (await this.exists(skill.id)) throw badRequest(`skill already exists: ${skill.id}`);
    await atomicWrite(this.fileFor(skill.id), toYaml(skill));
    return skill;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<Skill> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('skill revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<Skill>;
    const skill = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('skill', skill.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(skill));
    return skill;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<Skill> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'skill',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
      }));
    if (!matchesLibraryIdPattern(targetId)) {
      throw badRequest('skill id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (await this.exists(targetId)) throw badRequest(`skill already exists: ${targetId}`);
    assertUniqueName('skill', targetName, existing, targetId);
    const skill = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
      revision: 1,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(skill));
    return skill;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('skill revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`skill not found: ${id}`);
      throw err;
    });
  }
}
