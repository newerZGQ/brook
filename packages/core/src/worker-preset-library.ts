import path from 'node:path';
import { workerPresetSchema, type WorkerPreset } from '@brook/contracts';
import { atomicWrite, ensureDir, readJson, toJson } from './fs.js';
import { badRequest, notFound } from './errors.js';

interface WorkerPresetFile {
  schema: 'worker-presets/v1';
  presets: unknown[];
}

/**
 * App-level worker names that workflows can select before a worker registers
 * under that name. Registrations themselves remain ephemeral runtime state.
 */
export class WorkerPresetLibrary {
  constructor(private readonly file: string) {}

  async init(): Promise<void> {
    await ensureDir(path.dirname(this.file));
    await this.list();
  }

  private async readFile(): Promise<WorkerPreset[]> {
    const data = await readJson<Partial<WorkerPresetFile>>(this.file, {
      schema: 'worker-presets/v1',
      presets: [],
    });
    const rows = Array.isArray(data.presets) ? data.presets : [];
    const presets: WorkerPreset[] = [];
    for (const row of rows) {
      const parsed = workerPresetSchema.safeParse(row);
      if (parsed.success) presets.push(parsed.data);
    }
    return presets.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async writeFile(presets: WorkerPreset[]): Promise<void> {
    await atomicWrite(
      this.file,
      toJson({
        schema: 'worker-presets/v1',
        presets: [...presets].sort((a, b) => a.name.localeCompare(b.name)),
      }),
    );
  }

  async list(): Promise<WorkerPreset[]> {
    return this.readFile();
  }

  async create(input: unknown): Promise<WorkerPreset> {
    const parsed = workerPresetSchema.safeParse(
      typeof input === 'string' ? { name: input } : input,
    );
    if (!parsed.success) {
      throw badRequest('worker preset validation failed', {
        errors: parsed.error.issues,
      });
    }
    const presets = await this.readFile();
    if (presets.some((preset) => preset.name === parsed.data.name)) {
      throw badRequest(`worker preset already exists: ${parsed.data.name}`);
    }
    const next = [...presets, parsed.data];
    await this.writeFile(next);
    return parsed.data;
  }

  async delete(name: string): Promise<void> {
    const parsed = workerPresetSchema.safeParse({ name });
    if (!parsed.success) {
      throw badRequest('worker preset validation failed', {
        errors: parsed.error.issues,
      });
    }
    const presets = await this.readFile();
    if (!presets.some((preset) => preset.name === parsed.data.name)) {
      throw notFound(`worker preset not found: ${parsed.data.name}`);
    }
    await this.writeFile(
      presets.filter((preset) => preset.name !== parsed.data.name),
    );
  }
}
