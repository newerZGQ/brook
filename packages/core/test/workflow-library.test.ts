import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowLibrary } from '../src/workflow-library.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-workflows-'));
  dirs.push(dir);
  const library = new WorkflowLibrary({ dir });
  await library.init();
  return { dir, library };
}

describe('workflow library', () => {
  it('deletes workflows with revision checks and does not reinstall a deleted built-in', async () => {
    const { dir, library } = await setupLibrary();
    await expect(library.delete('requirements-development', 2)).rejects.toMatchObject({
      code: 'revision_conflict',
    });
    await expect(library.delete('missing-workflow', 1)).rejects.toMatchObject({
      code: 'not_found',
    });
    await library.delete('requirements-development', 5);
    await expect(library.get('requirements-development')).rejects.toMatchObject({
      code: 'not_found',
    });

    const restarted = new WorkflowLibrary({ dir });
    await restarted.init();
    const workflows = await restarted.list();
    expect(workflows.some((workflow) => workflow.id === 'requirements-development')).toBe(false);
  });

  it('keeps workflow-level inputs and defaults out of library entries', async () => {
    const { dir, library } = await setupLibrary();
    const workflow = await library.get('requirements-development');
    expect('initial_inputs' in workflow).toBe(false);
    expect('defaults' in workflow).toBe(false);
    await library.update(
      'requirements-development',
      { ...workflow, description: 'Edited workflow' },
      workflow.revision,
    );

    const restarted = new WorkflowLibrary({ dir });
    await restarted.init();
    const reloaded = await restarted.get('requirements-development');
    expect(reloaded.description).toBe('Edited workflow');
    expect('initial_inputs' in reloaded).toBe(false);
    expect('defaults' in reloaded).toBe(false);
  });

  it('generates workflow ids and enforces unique workflow names', async () => {
    const { library } = await setupLibrary();
    const base = {
      schema: 'workflow-definition/v2',
      name: 'Delivery Flow',
      agents: ['owner-submit'],
      coordinator: {
        agent: 'fake',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
      },
    };
    const created = await library.create(base);
    expect(created.id).toBe('delivery-flow');
    await expect(library.create({ ...base, name: 'delivery flow' })).rejects.toMatchObject({
      code: 'bad_request',
    });
    const copy = await library.duplicate(created.id);
    expect(copy.id).toBe('delivery-flow-copy');
    expect(copy.name).toBe('Delivery Flow (copy)');
  });
});
