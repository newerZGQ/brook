import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TemplateLibrary } from '../src/template-library.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-templates-'));
  dirs.push(dir);
  const library = new TemplateLibrary({ dir, profileIds: () => ['fake'] });
  await library.init();
  return { dir, library };
}

describe('template library', () => {
  it('deletes templates with revision checks and does not reinstall a deleted built-in', async () => {
    const { dir, library } = await setupLibrary();
    await expect(library.delete('requirements-development', 2)).rejects.toMatchObject({
      code: 'revision_conflict',
    });
    await expect(library.delete('missing-template', 1)).rejects.toMatchObject({
      code: 'not_found',
    });
    await library.delete('requirements-development', 3);
    await expect(library.get('requirements-development')).rejects.toMatchObject({
      code: 'not_found',
    });

    const restarted = new TemplateLibrary({ dir, profileIds: () => ['fake'] });
    await restarted.init();
    const templates = await restarted.list();
    expect(templates.some((template) => template.id === 'requirements-development')).toBe(false);
  });
});
