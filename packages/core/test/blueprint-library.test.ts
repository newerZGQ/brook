import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BlueprintLibrary } from '../src/blueprint-library.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function workflow() {
  return {
    schema: 'workflow-definition/v1',
    id: 'source-workflow',
    name: 'Source Workflow',
    revision: 1,
    nodes: [
      { id: 'step-1', title: 'Step 1', pass_method: 'owner_submit', inputs: [], outputs: [] },
    ],
    edges: [],
    rework: {},
  };
}

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-blueprints-'));
  dirs.push(dir);
  const library = new BlueprintLibrary({ dir });
  await library.init();
  return library;
}

describe('blueprint library', () => {
  it('generates ids, keeps ids stable on rename, and enforces unique names', async () => {
    const library = await setupLibrary();
    const base = {
      schema: 'blueprint/v1',
      name: 'Delivery Blueprint',
      segments: [{ key: 'main', name: 'Source Workflow', workflow: workflow() }],
    };
    const created = await library.create(base);
    expect(created.id).toBe('delivery-blueprint');

    await expect(library.create({ ...base, name: ' delivery blueprint ' })).rejects.toMatchObject({
      code: 'bad_request',
    });

    const renamed = await library.update(created.id, {
      ...created,
      name: 'Renamed Blueprint',
    });
    expect(renamed.id).toBe('delivery-blueprint');
    expect(renamed.name).toBe('Renamed Blueprint');

    const copy = await library.duplicate(created.id);
    expect(copy.id).toBe('renamed-blueprint-copy');
    expect(copy.name).toBe('Renamed Blueprint (copy)');
  });
});
