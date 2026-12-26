import path from 'node:path';
import type { WorkflowNode } from '@brook/contracts';
import { dirNonEmptySync, fileExistsSync } from './fs.js';
import type { WorkspaceProbe } from './state-machine.js';

export class FsWorkspaceProbe implements WorkspaceProbe {
  constructor(private readonly workspaceDir: string) {}

  private resolve(rel: string): string {
    return path.join(this.workspaceDir, rel);
  }

  inputsSatisfied(node: WorkflowNode): boolean {
    return node.inputs.filter((i) => i.required).every((i) => {
      const abs = this.resolve(i.path);
      if (i.path.endsWith('/')) return dirNonEmptySync(abs);
      return fileExistsSync(abs);
    });
  }
}
