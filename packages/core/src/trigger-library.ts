import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  nameKey,
  triggerSchema,
  TRIGGER_ID_PATTERN,
  type Trigger,
  type TriggerKindConfig,
  type TriggerTarget,
} from '@brook/contracts';
import { AppError, badRequest, notFound, stateConflict } from './errors.js';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { withGeneratedId } from './library-ids.js';

export { TRIGGER_ID_PATTERN };

/**
 * A trigger id names a file, so anything outside `^[a-z0-9][a-z0-9-]*$` is
 * treated as "no such trigger" — before any path is built or any fs call made.
 */
export function assertTriggerId(id: string): void {
  if (typeof id !== 'string' || !TRIGGER_ID_PATTERN.test(id)) {
    throw notFound(`trigger not found: ${id}`);
  }
}

export interface TriggerLibraryOptions {
  dir: string;
  now?: () => string;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/** Payload accepted by `create` / `update`: everything except the derived fields. */
export interface TriggerWriteInput {
  id?: string;
  name: string;
  description?: string;
  kind: Trigger['kind'];
  kind_config: TriggerKindConfig;
  target: TriggerTarget;
  enabled?: boolean;
}

function revisionMismatch(expected: number, actual: number): AppError {
  return new AppError('revision_conflict', 'trigger revision mismatch', { expected, actual }, 412);
}

/**
 * Storage for trigger definitions (`<workspace>/triggers/<id>.yaml`).
 *
 * Definition changes bump `revision` and `updated_at`. Runtime state
 * (`next_fire_at`, `pending_scheduled_at`) is written by `setRuntimeState`
 * without touching either, so the scheduler never invalidates an open editor.
 */
export class TriggerLibrary {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: TriggerLibraryOptions) {}

  private get dir(): string {
    return this.options.dir;
  }

  private now(): string {
    return this.options.now ? this.options.now() : new Date().toISOString();
  }

  private fileFor(id: string): string {
    assertTriggerId(id);
    return path.join(this.dir, `${id}.yaml`);
  }

  private async exists(id: string): Promise<boolean> {
    return fs
      .access(this.fileFor(id))
      .then(() => true)
      .catch(() => false);
  }

  /** Serialize writes for one trigger id inside this process. */
  private enqueue<T>(id: string, fn: () => Promise<T>): Promise<T> {
    assertTriggerId(id);
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return next;
  }

  async init(): Promise<void> {
    await ensureDir(this.dir);
  }

  async list(): Promise<Trigger[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((file) => /\.ya?ml$/i.test(file)).sort();
    const out: Trigger[] = [];
    for (const file of files) {
      const abs = path.join(this.dir, file);
      try {
        const parsed = triggerSchema.safeParse(YAML.parse(await fs.readFile(abs, 'utf8')));
        if (parsed.success) {
          out.push(parsed.data);
        } else {
          this.options.log?.('trigger library init failed', {
            file,
            issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
          });
        }
      } catch (err) {
        this.options.log?.('trigger library init failed', {
          file,
          issues: [String((err as Error).message ?? err)],
        });
      }
    }
    return out;
  }

  async get(id: string): Promise<Trigger> {
    assertTriggerId(id);
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`trigger not found: ${id}`);
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      throw badRequest(`trigger "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    const parsed = triggerSchema.safeParse(data);
    if (!parsed.success) {
      throw badRequest(`trigger "${id}" is invalid`, { errors: parsed.error.issues });
    }
    return parsed.data;
  }

  async findByName(name: string): Promise<Trigger | undefined> {
    const key = nameKey(name);
    return (await this.list()).find((trigger) => nameKey(trigger.name) === key);
  }

  private assertNameFree(triggers: Trigger[], name: string, selfId?: string): void {
    const key = nameKey(name);
    const clash = triggers.find((item) => item.id !== selfId && nameKey(item.name) === key);
    if (clash) {
      throw stateConflict(`A trigger named “${name}” already exists.`, {
        field: 'name',
        reason: 'name_conflict',
      });
    }
  }

  private validateForWrite(input: unknown): Trigger {
    const parsed = triggerSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('trigger validation failed', { errors: parsed.error.issues });
    }
    return parsed.data;
  }

  async create(input: TriggerWriteInput): Promise<Trigger> {
    const withId = (await withGeneratedId(input, {
      prefix: 'trigger',
      exists: (id) => this.exists(id),
    })) as TriggerWriteInput;
    const id = typeof withId.id === 'string' ? withId.id.trim() : '';
    if (!id) throw badRequest('trigger id is required');
    if (!TRIGGER_ID_PATTERN.test(id)) {
      throw badRequest('trigger validation failed', {
        errors: [{ code: 'invalid_string', path: ['id'], message: 'Invalid trigger id' }],
      });
    }
    return this.enqueue(id, async () => {
      const now = this.now();
      const trigger = this.validateForWrite({
        schema: 'trigger/v1',
        id,
        name: withId.name,
        description: withId.description ?? '',
        kind: withId.kind,
        kind_config: withId.kind_config,
        target: withId.target,
        enabled: withId.enabled ?? true,
        revision: 1,
        created_at: now,
        updated_at: now,
        next_fire_at: null,
        pending_scheduled_at: null,
      });
      this.assertNameFree(await this.list(), trigger.name);
      if (await this.exists(trigger.id)) {
        throw badRequest(`trigger already exists: ${trigger.id}`);
      }
      await atomicWrite(this.fileFor(trigger.id), toYaml(trigger));
      return trigger;
    });
  }

  async update(
    id: string,
    input: TriggerWriteInput,
    expectedRevision?: number,
  ): Promise<Trigger> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw revisionMismatch(expectedRevision, current.revision);
      }
      const trigger = this.validateForWrite({
        schema: 'trigger/v1',
        id,
        name: input.name,
        description: input.description ?? '',
        kind: input.kind,
        kind_config: input.kind_config,
        target: input.target,
        // Editing never flips `enabled`: use pause / resume for that.
        enabled: current.enabled,
        revision: current.revision + 1,
        created_at: current.created_at,
        updated_at: this.now(),
        next_fire_at: null,
        pending_scheduled_at: null,
      });
      this.assertNameFree(await this.list(), trigger.name, id);
      await atomicWrite(this.fileFor(id), toYaml(trigger));
      return trigger;
    });
  }

  /** Runtime-only patch: keeps `revision`, `updated_at` and `created_at` intact. */
  async setRuntimeState(
    id: string,
    patch: { next_fire_at?: string | null; pending_scheduled_at?: string | null },
  ): Promise<Trigger> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      const trigger = this.validateForWrite({
        ...current,
        ...(patch.next_fire_at !== undefined ? { next_fire_at: patch.next_fire_at } : {}),
        ...(patch.pending_scheduled_at !== undefined
          ? { pending_scheduled_at: patch.pending_scheduled_at }
          : {}),
      });
      await atomicWrite(this.fileFor(id), toYaml(trigger));
      return trigger;
    });
  }

  async setEnabled(id: string, enabled: boolean, expectedRevision?: number): Promise<Trigger> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw revisionMismatch(expectedRevision, current.revision);
      }
      const trigger = this.validateForWrite({
        ...current,
        enabled,
        revision: current.revision + 1,
        updated_at: this.now(),
        next_fire_at: enabled ? current.next_fire_at : null,
        pending_scheduled_at: enabled ? current.pending_scheduled_at : null,
      });
      await atomicWrite(this.fileFor(id), toYaml(trigger));
      return trigger;
    });
  }

  async remove(id: string, expectedRevision?: number): Promise<void> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw revisionMismatch(expectedRevision, current.revision);
      }
      await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') throw notFound(`trigger not found: ${id}`);
        throw err;
      });
    });
  }
}
