import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { TemplateValidationResult, WorkflowTemplate } from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { validateTemplate } from './template.js';
import { REQUIREMENTS_DEVELOPMENT_TEMPLATE } from './builtin-template.js';

const TEMPLATE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface TemplateSummary {
  id: string;
  name: string;
  revision: number;
  description?: string;
  nodeCount: number;
  initialInputCount: number;
  validation: TemplateValidationResult;
}

export interface TemplateLibraryOptions {
  dir: string;
  runtimeIds?: () => string[];
  /** Legacy logical profile ids, kept for old workflow copies. */
  profileIds?: () => string[];
}

export class TemplateLibrary {
  constructor(private readonly options: TemplateLibraryOptions) {}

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
    const builtinFiles = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    if (!builtinFiles.some((f) => path.parse(f).name === REQUIREMENTS_DEVELOPMENT_TEMPLATE.id)) {
      if (!deletedBuiltins.has(REQUIREMENTS_DEVELOPMENT_TEMPLATE.id)) {
        await atomicWrite(
          this.fileFor(REQUIREMENTS_DEVELOPMENT_TEMPLATE.id),
          toYaml(REQUIREMENTS_DEVELOPMENT_TEMPLATE),
        );
      }
      return;
    }
    if (deletedBuiltins.has(REQUIREMENTS_DEVELOPMENT_TEMPLATE.id)) {
      return;
    }
    // Older built-in templates predate initial input documents. Add the
    // built-in starter document once, preserving any other owner edits.
    try {
      const raw = await fs.readFile(this.fileFor(REQUIREMENTS_DEVELOPMENT_TEMPLATE.id), 'utf8');
      const data = YAML.parse(raw) as Record<string, unknown> | null;
      const hasInitialInputs =
        data &&
        typeof data === 'object' &&
        Array.isArray(data.initial_inputs) &&
        data.initial_inputs.length > 0;
      if (data && typeof data === 'object' && !hasInitialInputs) {
        data.initial_inputs = REQUIREMENTS_DEVELOPMENT_TEMPLATE.initial_inputs;
        const revision = typeof data.revision === 'number' ? data.revision : 0;
        data.revision = Math.max(
          REQUIREMENTS_DEVELOPMENT_TEMPLATE.revision,
          revision + 1,
        );
        await atomicWrite(
          this.fileFor(REQUIREMENTS_DEVELOPMENT_TEMPLATE.id),
          toYaml(data),
        );
      }
    } catch {
      // Leave a malformed template file untouched; validation will report it.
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

  async list(): Promise<TemplateSummary[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: TemplateSummary[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      let data: unknown;
      try {
        data = YAML.parse(raw);
      } catch {
        continue;
      }
      const outcome = validateTemplate(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
      if (!outcome.template) continue;
      out.push({
        id: outcome.template.id,
        name: outcome.template.name,
        revision: outcome.template.revision,
        description: outcome.template.description,
        nodeCount: outcome.template.nodes.length,
        initialInputCount: outcome.template.initial_inputs.length,
        validation: outcome.result,
      });
    }
    return out;
  }

  async get(id: string): Promise<WorkflowTemplate> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`template not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`template "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const outcome = validateTemplate(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.template) {
      throw badRequest(`template "${id}" is invalid`, { errors: outcome.result.errors });
    }
    return outcome.template;
  }

  validate(input: unknown): TemplateValidationResult {
    return validateTemplate(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() }).result;
  }

  private validateForWrite(input: unknown): WorkflowTemplate {
    const outcome = validateTemplate(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.template || !outcome.result.valid) {
      throw badRequest('template validation failed', { errors: outcome.result.errors });
    }
    if (!TEMPLATE_ID_PATTERN.test(outcome.template.id)) {
      throw badRequest('template id must match ^[a-z0-9][a-z0-9-]*$');
    }
    // Structural validation must not depend on the id check above.
    return outcome.template;
  }

  async create(input: unknown): Promise<WorkflowTemplate> {
    const template = this.validateForWrite(input);
    const existing = await fs.access(this.fileFor(template.id)).then(() => true).catch(() => false);
    if (existing) throw badRequest(`template already exists: ${template.id}`);
    await atomicWrite(this.fileFor(template.id), toYaml(template));
    return template;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<WorkflowTemplate> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('template revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = input as Partial<WorkflowTemplate>;
    const template = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    await atomicWrite(this.fileFor(id), toYaml(template));
    return template;
  }

  async duplicate(id: string, newId?: string): Promise<WorkflowTemplate> {
    const source = await this.get(id);
    const targetId = newId ?? `${id}-copy`;
    if (!TEMPLATE_ID_PATTERN.test(targetId)) {
      throw badRequest('template id must match ^[a-z0-9][a-z0-9-]*$');
    }
    const template = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetId === id ? source.name : `${source.name} (copy)`,
      revision: 1,
    });
    const exists = await fs.access(this.fileFor(targetId)).then(() => true).catch(() => false);
    if (exists) throw badRequest(`template already exists: ${targetId}`);
    await atomicWrite(this.fileFor(targetId), toYaml(template));
    return template;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('template revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`template not found: ${id}`);
      throw err;
    });
    if (id === REQUIREMENTS_DEVELOPMENT_TEMPLATE.id) {
      await this.markBuiltinDeleted(id);
    }
  }
}
