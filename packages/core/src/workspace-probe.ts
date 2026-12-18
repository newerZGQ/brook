import { statSync } from 'node:fs';
import path from 'node:path';
import type { IoSpec, NodeDefinition } from '@brook/contracts';
import { dirNonEmptySync, fileExistsSync, fileNonEmptySync } from './fs.js';
import type { WorkspaceProbe } from './state-machine.js';

export class FsWorkspaceProbe implements WorkspaceProbe {
  constructor(private readonly workspaceDir: string) {}

  private resolve(rel: string): string {
    return path.join(this.workspaceDir, rel);
  }

  private exists(io: IoSpec, nonEmpty: boolean): boolean {
    const abs = this.resolve(io.path);
    if (io.path.endsWith('/')) {
      return nonEmpty ? dirNonEmptySync(abs) : isDirectory(abs);
    }
    return nonEmpty ? fileNonEmptySync(abs) : fileExistsSync(abs);
  }

  inputExists(io: IoSpec): boolean {
    return this.exists(io, false);
  }

  inputsSatisfied(node: NodeDefinition): boolean {
    return node.inputs.filter((i) => i.required).every((i) => {
      const abs = this.resolve(i.path);
      if (i.path.endsWith('/')) return dirNonEmptySync(abs);
      return fileExistsSync(abs);
    });
  }

  outputExists(io: IoSpec): boolean {
    return this.exists(io, false);
  }

  outputNonEmpty(io: IoSpec): boolean {
    return this.exists(io, true);
  }

  requiredOutputsExist(node: NodeDefinition): boolean {
    return node.outputs.filter((o) => o.required).every((o) => this.outputExists(o));
  }

  requiredOutputsNonEmpty(node: NodeDefinition): boolean {
    return node.outputs.filter((o) => o.required).every((o) => this.outputNonEmpty(o));
  }
}

function isDirectory(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}
