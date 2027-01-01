import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

/**
 * Lightweight check used at startup for workspaces that are not current: only
 * workspaces with unfinished projects (or journaled work) are fully loaded.
 *
 * The check is deliberately conservative: unreadable or unexpected state loads
 * the workspace rather than skipping recovery of unfinished work (NFR-P2).
 */
export async function workspaceNeedsEagerLoad(workspaceRoot: string): Promise<boolean> {
  const registryFile = path.join(workspaceRoot, 'projects.json');
  let raw: string;
  try {
    raw = await fs.readFile(registryFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return true;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return true;
  }
  const projects = (parsed as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return true;
  for (const entry of projects) {
    const projectPath = (entry as { path?: unknown } | null)?.path;
    if (typeof projectPath !== 'string' || !projectPath) return true;
    const dir = path.isAbsolute(projectPath)
      ? projectPath
      : path.resolve(workspaceRoot, projectPath);
    if (await projectNeedsResume(dir)) return true;
  }
  return false;
}

async function projectNeedsResume(projectDir: string): Promise<boolean> {
  const progressDir = path.join(projectDir, 'progress');
  let meta: Record<string, unknown>;
  try {
    const raw = await fs.readFile(path.join(progressDir, 'project.yaml'), 'utf8');
    const parsed: unknown = YAML.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
    meta = parsed as Record<string, unknown>;
  } catch {
    // Missing or unreadable project metadata: load conservatively.
    return true;
  }
  if (!meta.started_at) return false;

  const loops = await readLoops(progressDir);
  if (loops === null) return true;
  if (loops.some((status) => status === 'running')) return true;

  const agents = await readAgentStatuses(progressDir);
  if (agents === null) return true;
  if (agents.length === 0) return true;
  if (agents.some((status) => status !== 'passed' && status !== 'failed')) return true;
  if (agents.every((status) => status === 'not_run')) return false;

  return hasPendingJournal(progressDir);
}

async function readLoops(progressDir: string): Promise<string[] | null> {
  try {
    const raw = await fs.readFile(path.join(progressDir, 'loops.yaml'), 'utf8');
    const parsed: unknown = YAML.parse(raw);
    const segments = (parsed as { segments?: unknown } | null)?.segments;
    if (!Array.isArray(segments)) return null;
    return segments.map((segment) =>
      typeof (segment as { status?: unknown })?.status === 'string'
        ? String((segment as { status: string }).status)
        : 'unknown',
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
}

async function readAgentStatuses(progressDir: string): Promise<string[] | null> {
  const agentsDir = path.join(progressDir, 'agents');
  let entries;
  try {
    entries = await fs.readdir(agentsDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
  const statuses: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const raw = await fs.readFile(path.join(agentsDir, entry.name, 'agent.yaml'), 'utf8');
      const parsed: unknown = YAML.parse(raw);
      const status = (parsed as { status?: unknown } | null)?.status;
      statuses.push(typeof status === 'string' ? status : 'unknown');
    } catch {
      return null;
    }
  }
  return statuses;
}

async function hasPendingJournal(progressDir: string): Promise<boolean> {
  const journalDir = path.join(progressDir, 'runtime', 'journal');
  try {
    const entries = await fs.readdir(journalDir);
    return entries.length > 0;
  } catch {
    return false;
  }
}
