import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

async function source(relative: string): Promise<string> {
  return readFile(path.join(repoRoot, relative), 'utf8');
}

/**
 * AC-56: new identifiers use the `workspace(s)` root, while the existing
 * "project" identifiers and the existing project-working-directory symbols are
 * never renamed.
 */
describe('workspace naming boundary (AC-56)', () => {
  it('introduces workspace-rooted names', async () => {
    const registry = await source('packages/core/src/workspace-registry.ts');
    expect(registry).toContain("'workspaces-index.yaml'");
    expect(registry).toContain('workspace-registry/v1');
    const contracts = await source('packages/contracts/src/workspace.ts');
    expect(contracts).toContain("'workspace/v1'");
    expect(contracts).toContain("'workspace-registry/v1'");
    expect(contracts).toContain("'ws_default'");
    const config = await source('packages/contracts/src/config.ts');
    expect(config).toContain("'workspace-config/v1'");
    expect(config).toContain("'app-config/v2'");
    const paths = await source('packages/core/src/workspace-paths.ts');
    expect(paths).toContain("'workspaces'");
    const app = await source('apps/server/src/app.ts');
    expect(app).toContain('/api/deployment/workspaces');
    expect(app).toContain('/api/deployment/current-workspace');
    const worker = await source('apps/server/src/worker.ts');
    expect(worker).toContain('BROOK_WORKSPACE_ID');
    expect(worker).not.toContain('BROOK_WORKSPACE=');
  });

  it('keeps existing project identifiers and project-working-directory symbols unchanged', async () => {
    const projectSchema = await source('packages/contracts/src/project.ts');
    expect(projectSchema).toContain("'project/v1'");
    expect(projectSchema).toContain('ProjectMeta');
    const app = await source('apps/server/src/app.ts');
    expect(app).toContain('/api/projects');
    const service = await source('packages/core/src/service.ts');
    expect(service).toContain("'projects.json'");
    expect(service).toContain("randomId('prj')");
    const watcher = await source('apps/server/src/watcher.ts');
    expect(watcher).toContain('export class WorkspaceWatcher');
    expect(watcher).toContain('projectRoot');
    const files = await source('packages/core/src/workspace-files.ts');
    expect(files).toContain('ProjectFiles');
    const scriptRuntime = await source('packages/core/src/script-runtime.ts');
    expect(scriptRuntime).toContain('BROOK_WORKSPACE_DIR');
    const nav = await source('apps/web/src/shell/moreNav.ts');
    expect(nav).toContain("label: 'Workspace'");
    expect(nav).toContain("label: 'Library'");
    expect(nav).toContain("label: 'System'");
    // The workspace switcher at the bottom of the More panel avoids a bare
    // "Workspace" heading; creating workspaces lives on the management page.
    const switcher = await source('apps/web/src/shell/workspaceSwitcher.tsx');
    expect(switcher).toContain('Current workspace');
    expect(switcher).toContain('Manage workspaces…');
    expect(switcher).not.toContain('New workspace…');
    expect(switcher).not.toContain('>Workspace<');
    const workspacesPage = await source('apps/web/src/pages/WorkspacesPage.tsx');
    expect(workspacesPage).toContain('Create workspace');
    expect(workspacesPage).toContain('Delete workspace');
  });
});
