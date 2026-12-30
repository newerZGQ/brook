import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { StringParameters, WorkflowAgent } from '@brook/contracts';
import { dirNonEmptySync, fileExistsSync } from './fs.js';
import type { WorkspaceProbe } from './state-machine.js';

export function inputsSatisfied(
  workspaceDir: string,
  inputs: Array<{ path: string; required: boolean }>,
): boolean {
  return inputs
    .filter((input) => input.required)
    .every((input) => {
      const abs = path.join(workspaceDir, input.path);
      if (input.path.endsWith('/')) return dirNonEmptySync(abs);
      return fileExistsSync(abs);
    });
}

export function missingOutputs(
  workspaceDir: string,
  outputs: Array<{ path: string }>,
): string[] {
  return outputs
    .filter((output) => {
      const abs = path.join(workspaceDir, output.path);
      if (output.path.endsWith('/')) return !dirNonEmptySync(abs);
      return !fileExistsSync(abs);
    })
    .map((output) => output.path);
}

export interface MissingInputItem {
  path: string;
  type: 'file' | 'directory' | 'string_param';
  param_name?: string;
}

/**
 * List the required inputs of an agent that the workspace does not satisfy.
 * Uses the exact same checks as `inputsSatisfied` / `parametersSatisfied`.
 */
export function missingInputs(
  workspaceDir: string,
  inputs: Array<{ path: string; required: boolean }>,
  params?: StringParameters,
): MissingInputItem[] {
  const missing: MissingInputItem[] = [];
  for (const input of inputs) {
    if (!input.required) continue;
    const abs = path.join(workspaceDir, input.path);
    if (input.path.endsWith('/')) {
      if (!dirNonEmptySync(abs)) {
        missing.push({ path: input.path, type: 'directory' });
      }
    } else if (!fileExistsSync(abs)) {
      missing.push({ path: input.path, type: 'file' });
    }
  }
  if (params) {
    let values: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(path.join(workspaceDir, params.path), 'utf8'),
      );
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        values = parsed as Record<string, unknown>;
      }
    } catch {
      values = undefined;
    }
    for (const entry of params.entries) {
      if (!entry.required) continue;
      const value = values?.[entry.name];
      if (!(typeof value === 'string' && value.trim() !== '')) {
        missing.push({ path: params.path, type: 'string_param', param_name: entry.name });
      }
    }
  }
  return missing;
}

export function parametersSatisfied(
  workspaceDir: string,
  parameters: StringParameters | undefined,
): boolean {
  if (!parameters) return true;
  const required = parameters.entries.filter((entry) => entry.required);
  if (required.length === 0) return true;
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(workspaceDir, parameters.path), 'utf8'),
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const values = parsed as Record<string, unknown>;
    return required.every((entry) => {
      const value = values[entry.name];
      return typeof value === 'string' && value.trim() !== '';
    });
  } catch {
    return false;
  }
}

export class FsWorkspaceProbe implements WorkspaceProbe {
  constructor(private readonly workspaceDir: string) {}

  inputsSatisfied(agent: WorkflowAgent): boolean {
    return inputsSatisfied(this.workspaceDir, agent.inputs);
  }

  parametersSatisfied(agent: WorkflowAgent): boolean {
    return parametersSatisfied(this.workspaceDir, agent.string_params);
  }
}
