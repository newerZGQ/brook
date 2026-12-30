import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  workflowLibraryEntrySchema,
  type ValidationResult,
  type WorkflowLibraryEntry,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { migrateAgentVocabulary } from './legacy-vocabulary.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { REQUIREMENTS_DEVELOPMENT_WORKFLOW } from './builtin-workflow.js';
import {
  assertUniqueName,
  generateLibraryId,
  matchesLibraryIdPattern,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

const WORKFLOW_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface WorkflowLibraryOptions {
  dir: string;
}

/**
 * Storage for application-level workflow definitions. A workflow stores only
 * agent-library ids; resolution against the agent library happens before
 * validation, project creation, or UI read models.
 */
export class WorkflowLibrary {
  constructor(private readonly options: WorkflowLibraryOptions) {}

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
    const builtinFiles = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const hasBuiltin = builtinFiles.some(
      (f) => path.parse(f).name === REQUIREMENTS_DEVELOPMENT_WORKFLOW.id,
    );
    if (!hasBuiltin && !deletedBuiltins.has(REQUIREMENTS_DEVELOPMENT_WORKFLOW.id)) {
      await atomicWrite(
        this.fileFor(REQUIREMENTS_DEVELOPMENT_WORKFLOW.id),
        toYaml(REQUIREMENTS_DEVELOPMENT_WORKFLOW),
      );
    }
  }

  /** Legacy workflow entries stored agent ids under `nodes`. */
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
      const legacyShape = Array.isArray(data.nodes);
      if (data.agents === undefined && Array.isArray(data.nodes)) {
        data.agents = data.nodes;
        delete data.nodes;
      } else if (Array.isArray(data.nodes)) {
        delete data.nodes;
      }
      if (!Array.isArray(data.agents) && !Array.isArray(data.edges)) continue;
      const before = JSON.stringify(data);
      migrateAgentVocabulary(data);
      if (legacyShape || JSON.stringify(data) !== before) {
        await atomicWrite(abs, toYaml(data));
      }
    }
  }

  private validateForWrite(input: unknown): WorkflowLibraryEntry {
    const parsed = workflowLibraryEntrySchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('workflow validation failed', { errors: parsed.error.issues });
    }
    if (!WORKFLOW_ID_PATTERN.test(parsed.data.id)) {
      throw badRequest('workflow id must match ^[a-z0-9][a-z0-9-]*$');
    }
    return parsed.data;
  }

  private validate(input: unknown): ValidationResult {
    const parsed = workflowLibraryEntrySchema.safeParse(input);
    if (parsed.success && WORKFLOW_ID_PATTERN.test(parsed.data.id)) {
      return { valid: true, errors: [], warnings: [] };
    }
    return {
      valid: false,
      errors: parsed.success
        ? [
            {
              code: 'schema',
              message: 'workflow id must match ^[a-z0-9][a-z0-9-]*$',
              path: 'id',
              severity: 'error',
            },
          ]
        : parsed.error.issues.map((issue) => ({
            code: 'schema',
            message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
            path: issue.path.join('.'),
            severity: 'error' as const,
          })),
      warnings: [],
    };
  }

  validateEntry(input: unknown): ValidationResult {
    return this.validate(input);
  }

  async list(): Promise<WorkflowLibraryEntry[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: WorkflowLibraryEntry[] = [];
    for (const file of files.sort()) {
      try {
        const parsed = workflowLibraryEntrySchema.safeParse(
          YAML.parse(await fs.readFile(path.join(this.dir, file), 'utf8')),
        );
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Malformed entries stay on disk and are skipped by the list.
      }
    }
    return out;
  }

  async get(id: string): Promise<WorkflowLibraryEntry> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`workflow not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`workflow "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const parsed = workflowLibraryEntrySchema.safeParse(data);
    if (!parsed.success) {
      throw badRequest(`workflow "${id}" is invalid`, { errors: parsed.error.issues });
    }
    return parsed.data;
  }

  async create(input: unknown): Promise<WorkflowLibraryEntry> {
    const prepared = await withGeneratedId(input, {
      prefix: 'workflow',
      exists: (id) => this.exists(id),
    });
    const workflow = this.validateForWrite(prepared);
    assertUniqueName('workflow', workflow.name, await this.list(), workflow.id);
    if (await this.exists(workflow.id)) {
      throw badRequest(`workflow already exists: ${workflow.id}`);
    }
    await atomicWrite(this.fileFor(workflow.id), toYaml(workflow));
    return workflow;
  }

  async update(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<WorkflowLibraryEntry> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('workflow revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<WorkflowLibraryEntry>;
    const workflow = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('workflow', workflow.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(workflow));
    return workflow;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<WorkflowLibraryEntry> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'workflow',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
      }));
    if (!matchesLibraryIdPattern(targetId)) {
      throw badRequest('workflow id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (await this.exists(targetId)) throw badRequest(`workflow already exists: ${targetId}`);
    assertUniqueName('workflow', targetName, existing, targetId);
    const workflow = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
      revision: 1,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(workflow));
    return workflow;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('workflow revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`workflow not found: ${id}`);
      throw err;
    });
    if (id === REQUIREMENTS_DEVELOPMENT_WORKFLOW.id) {
      await this.markBuiltinDeleted(id);
    }
  }
}
