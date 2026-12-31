import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Unregister and remove a project directory that is a Git worktree.
 *
 * Brook projects do not create Git worktrees themselves, but a project
 * directory may be one (for example when it was created from a repository
 * checkout). When `<projectDir>/.git` exists the directory is removed with
 * `git worktree remove --force` and the repository is pruned with
 * `git worktree prune`. Branches and committed content stay in the Git
 * repository, matching the existing worktree-remove convention.
 *
 * Returns true when a Git worktree was removed. Failures are only logged: the
 * caller still deletes the project directory.
 */
export async function removeGitWorktree(
  projectDir: string,
  log?: (message: string, details?: Record<string, unknown>) => void,
): Promise<boolean> {
  const marker = path.join(projectDir, '.git');
  const stat = await fs.lstat(marker).catch(() => null);
  if (!stat) return false;
  let commonDir = '';
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: projectDir },
    );
    commonDir = stdout.trim();
  } catch (err) {
    log?.('git worktree inspection failed', {
      projectDir,
      error: String((err as Error).message ?? err),
    });
    return false;
  }
  try {
    await execFileAsync('git', ['worktree', 'remove', '--force', projectDir], {
      cwd: projectDir,
    });
  } catch (err) {
    log?.('git worktree remove failed', {
      projectDir,
      error: String((err as Error).message ?? err),
    });
    return false;
  }
  if (commonDir) {
    try {
      await execFileAsync('git', ['--git-dir', commonDir, 'worktree', 'prune'], {
        cwd: path.dirname(commonDir),
      });
    } catch (err) {
      log?.('git worktree prune failed', {
        projectDir,
        error: String((err as Error).message ?? err),
      });
    }
  }
  return true;
}
