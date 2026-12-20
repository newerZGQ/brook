import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { ValidationResult, WorkflowDefinition } from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import { validateWorkflowDefinition } from './workflow.js';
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

export interface WorkflowSummary {
  id: string;
  name: string;
  revision: number;
  description?: string;
  nodeCount: number;
  initialInputCount: number;
  validation: ValidationResult;
}

export interface WorkflowLibraryOptions {
  dir: string;
  runtimeIds?: () => string[];
  /** Legacy logical profile ids, kept for old workflow copies. */
  profileIds?: () => string[];
}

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
    if (!builtinFiles.some((f) => path.parse(f).name === REQUIREMENTS_DEVELOPMENT_WORKFLOW.id)) {
      if (!deletedBuiltins.has(REQUIREMENTS_DEVELOPMENT_WORKFLOW.id)) {
        await atomicWrite(
          this.fileFor(REQUIREMENTS_DEVELOPMENT_WORKFLOW.id),
          toYaml(REQUIREMENTS_DEVELOPMENT_WORKFLOW),
        );
      }
      return;
    }
    if (deletedBuiltins.has(REQUIREMENTS_DEVELOPMENT_WORKFLOW.id)) {
      return;
    }
  }

  /** Legacy workflow-template files adopt the new schema and node provenance key. */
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
      let changed = false;
      if (data.schema === 'workflow-template/v1') {
        data.schema = 'workflow-definition/v1';
        changed = true;
      }
      if (Array.isArray(data.nodes)) {
        for (const node of data.nodes) {
          if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
          const record = node as Record<string, unknown>;
          if ('card' in record && record.node_ref === undefined) {
            record.node_ref = record.card;
            delete record.card;
            changed = true;
          }
        }
      }
      if (changed) await atomicWrite(abs, toYaml(data));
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

  async list(): Promise<WorkflowSummary[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((f) => /\.(ya?ml|json)$/i.test(f));
    const out: WorkflowSummary[] = [];
    for (const file of files.sort()) {
      const raw = await fs.readFile(path.join(this.dir, file), 'utf8');
      let data: unknown;
      try {
        data = YAML.parse(raw);
      } catch {
        continue;
      }
      const outcome = validateWorkflowDefinition(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
      if (!outcome.workflow) continue;
      out.push({
        id: outcome.workflow.id,
        name: outcome.workflow.name,
        revision: outcome.workflow.revision,
        description: outcome.workflow.description,
        nodeCount: outcome.workflow.nodes.length,
        initialInputCount: outcome.workflow.initial_inputs.length,
        validation: outcome.result,
      });
    }
    return out;
  }

  async get(id: string): Promise<WorkflowDefinition> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`workflow not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`workflow "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const outcome = validateWorkflowDefinition(data, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.workflow) {
      throw badRequest(`workflow "${id}" is invalid`, { errors: outcome.result.errors });
    }
    return outcome.workflow;
  }

  validate(input: unknown): ValidationResult {
    return validateWorkflowDefinition(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() }).result;
  }

  private validateForWrite(input: unknown): WorkflowDefinition {
    const outcome = validateWorkflowDefinition(input, { runtimeIds: this.runtimes(), profileIds: this.profiles() });
    if (!outcome.workflow || !outcome.result.valid) {
      throw badRequest('workflow validation failed', { errors: outcome.result.errors });
    }
    if (!WORKFLOW_ID_PATTERN.test(outcome.workflow.id)) {
      throw badRequest('workflow id must match ^[a-z0-9][a-z0-9-]*$');
    }
    // Structural validation must not depend on the id check above.
    return outcome.workflow;
  }

  async create(input: unknown): Promise<WorkflowDefinition> {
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

  async update(id: string, input: unknown, expectedRevision?: number): Promise<WorkflowDefinition> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('workflow revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<WorkflowDefinition>;
    const workflow = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('workflow', workflow.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(workflow));
    return workflow;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<WorkflowDefinition> {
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
