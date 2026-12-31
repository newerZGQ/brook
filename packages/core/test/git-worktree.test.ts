import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeGitWorktree } from '../src/git-worktree.js';

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function initRepo(repo: string): Promise<void> {
  await mkdir(repo, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'brook-test@example.com'], repo);
  git(['config', 'user.name', 'Brook Test'], repo);
  await writeFile(path.join(repo, 'README.md'), 'base\n');
  git(['add', 'README.md'], repo);
  git(['commit', '-q', '-m', 'base'], repo);
}

describe('removeGitWorktree', () => {
  it('removes a project directory that is a git worktree and keeps its branch and commits', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-git-worktree-test-'));
    try {
      const repo = path.join(root, 'repo');
      await initRepo(repo);
      const worktree = path.join(root, 'project-dir');
      git(['worktree', 'add', '-q', '-b', 'feature/agent-work', worktree], repo);
      await writeFile(path.join(worktree, 'work.txt'), 'agent output\n');
      git(['add', 'work.txt'], worktree);
      git(['commit', '-q', '-m', 'agent work'], worktree);

      const logs: string[] = [];
      expect(await removeGitWorktree(worktree, (message) => logs.push(message))).toBe(true);
      await expect(stat(worktree)).rejects.toThrow();
      expect(logs).toEqual([]);
      // The branch and its committed content stay in the git repository.
      expect(git(['branch', '--list', 'feature/agent-work'], repo)).toContain('feature/agent-work');
      expect(git(['log', '--oneline', '-1', 'feature/agent-work'], repo)).toContain('agent work');
      // The worktree is unregistered from the repository.
      expect(git(['worktree', 'list'], repo)).not.toContain(worktree);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns false and leaves a plain project directory untouched', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-git-worktree-plain-'));
    try {
      await writeFile(path.join(dir, 'notes.md'), 'plain\n');
      expect(await removeGitWorktree(dir)).toBe(false);
      expect(await readFile(path.join(dir, 'notes.md'), 'utf8')).toBe('plain\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns false for an ordinary git repository so the caller still deletes the directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-git-worktree-repo-'));
    try {
      const repo = path.join(root, 'plain-repo');
      await initRepo(repo);
      const logs: string[] = [];
      expect(await removeGitWorktree(repo, (message) => logs.push(message))).toBe(false);
      expect(logs.length).toBeGreaterThan(0);
      // The repository is left for the caller to delete with its own file cleanup.
      expect(git(['rev-parse', 'HEAD'], repo)).toHaveLength(40);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
