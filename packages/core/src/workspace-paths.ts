import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ID_RE } from '@brook/contracts';
import { badRequest } from './errors.js';
import { safeResolve } from './fs.js';

export const WORKSPACES_DIR = 'workspaces';

/** Layout of the owner-run asset proposal records under one workspace root. */
export interface AssetProposalPaths {
  /** `<workspace root>/asset-proposals` */
  dir: string;
  /** `<workspace root>/asset-proposals/applied.jsonl` (append-only apply log). */
  appliedFile: string;
  /** `<workspace root>/asset-proposals/backups` (library copies taken before apply). */
  backupsDir: string;
}

/** Derive the asset proposal layout from a workspace root path. */
export function assetProposalPaths(workspaceRoot: string): AssetProposalPaths {
  const root = path.resolve(workspaceRoot);
  const dir = path.join(root, 'asset-proposals');
  return {
    dir,
    appliedFile: path.join(dir, 'applied.jsonl'),
    backupsDir: path.join(dir, 'backups'),
  };
}

/** Layout of one workspace directory, derived from `<app-data>/workspaces/<id>`. */
export interface WorkspacePaths {
  id: string;
  /** `<appDataDir>/workspaces/<id>` */
  root: string;
  /** `<root>/workspace.yaml` (`workspace/v1`) */
  metaFile: string;
  /** `<root>/config.yaml` (`workspace-config/v1`) */
  configFile: string;
  skillsDir: string;
  agentsDir: string;
  workflowsDir: string;
  blueprintsDir: string;
  mcpServersDir: string;
  /** `<root>/triggers` (trigger definitions; `paths.triggers` may override). */
  triggersDir: string;
  /** `<root>/triggers-activity` (activity log + idempotency claims). */
  triggersActivityDir: string;
  /** Operator skills (`agent-skills/`). */
  agentSkillsDir: string;
  /** `<root>/worker-presets.json` */
  workerPresetsFile: string;
  /** `<root>/projects/<prj_id>/…` (existing projects) */
  projectsDir: string;
  /** `<root>/projects.json` (`projects-registry/v1`) */
  projectsRegistryFile: string;
  /** `<root>/asset-proposals` (owner-run asset proposal apply records + backups). */
  assetProposalsDir: string;
  /** `<root>/asset-proposals/applied.jsonl` (append-only apply log). */
  assetProposalsAppliedFile: string;
  /** `<root>/asset-proposals/backups` (library file copies taken before apply). */
  assetProposalsBackupsDir: string;
  conversationsDir: string;
  /** Per-workspace DSH profile home (the deployment-level `home` stays shared). */
  dshHomeDir: string;
  locksDir: string;
}

/** `<appDataDir>/workspaces` */
export function workspacesRoot(appDataDir: string): string {
  return path.resolve(appDataDir, WORKSPACES_DIR);
}

/** Throw a 400 unless `value` is a well-formed workspace id. */
export function assertWorkspaceId(value: string): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!WORKSPACE_ID_RE.test(id)) {
    throw badRequest(`invalid workspace id: ${String(value)}`);
  }
  return id;
}

export function workspacePaths(appDataDir: string, workspaceId: string): WorkspacePaths {
  const id = assertWorkspaceId(workspaceId);
  const root = path.join(workspacesRoot(appDataDir), id);
  const assetProposalLayout = assetProposalPaths(root);
  return {
    id,
    root,
    metaFile: path.join(root, 'workspace.yaml'),
    configFile: path.join(root, 'config.yaml'),
    skillsDir: path.join(root, 'skills'),
    agentsDir: path.join(root, 'agents'),
    workflowsDir: path.join(root, 'workflows'),
    blueprintsDir: path.join(root, 'blueprints'),
    mcpServersDir: path.join(root, 'mcp-servers'),
    triggersDir: path.join(root, 'triggers'),
    triggersActivityDir: path.join(root, 'triggers-activity'),
    agentSkillsDir: path.join(root, 'agent-skills'),
    workerPresetsFile: path.join(root, 'worker-presets.json'),
    projectsDir: path.join(root, 'projects'),
    projectsRegistryFile: path.join(root, 'projects.json'),
    assetProposalsDir: assetProposalLayout.dir,
    assetProposalsAppliedFile: assetProposalLayout.appliedFile,
    assetProposalsBackupsDir: assetProposalLayout.backupsDir,
    conversationsDir: path.join(root, 'conversations'),
    dshHomeDir: path.join(root, 'dsh-home'),
    locksDir: path.join(root, 'locks'),
  };
}

/** True when `child` is strictly inside `parent` (path-separator aware). */
export function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

/**
 * Resolve a workspace-relative path with the shared path guard: rejects
 * absolute paths, `..` traversal and symlink escapes (realpath first, then a
 * separator-aware prefix check).
 */
export async function resolveWorkspacePath(
  appDataDir: string,
  workspaceId: string,
  relPath: string,
): Promise<string> {
  const layout = workspacePaths(appDataDir, workspaceId);
  try {
    return await safeResolve(layout.root, relPath);
  } catch (err) {
    throw badRequest(`invalid workspace path: ${(err as Error).message}`);
  }
}

/**
 * Realpath an existing absolute path and verify it stays inside the workspace
 * root. The error never repeats the candidate path, so cross-workspace probes
 * do not reveal what exists elsewhere.
 */
export async function assertWithinWorkspace(
  workspaceRoot: string,
  absolutePath: string,
  label = 'path',
): Promise<string> {
  const rootReal = await fs.realpath(workspaceRoot).catch(() => path.resolve(workspaceRoot));
  const candidate = path.resolve(absolutePath);
  const real = await fs.realpath(candidate).catch(() => candidate);
  if (real !== rootReal && !isWithin(rootReal, real)) {
    throw badRequest(`${label} is outside the workspace`);
  }
  return real;
}

/**
 * Context paths must never expose the deployment root or any workspace
 * directory to a model (AC-9). `candidate` is already a realpath.
 */
export function assertContextPathAllowed(appDataDir: string, candidate: string): void {
  const resolved = path.resolve(candidate);
  const deploymentRoot = path.resolve(appDataDir);
  const workspaces = workspacesRoot(appDataDir);
  if (resolved === workspaces || isWithin(workspaces, resolved)) {
    throw badRequest(
      `context path must not be inside the deployment workspaces directory: ${candidate}`,
    );
  }
  if (resolved === deploymentRoot) {
    throw badRequest(`context path must not be the deployment app-data directory: ${candidate}`);
  }
  if (isWithin(resolved, deploymentRoot)) {
    throw badRequest(
      `context path must not be an ancestor of the deployment app-data directory: ${candidate}`,
    );
  }
}
