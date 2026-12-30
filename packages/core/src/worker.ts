import { DEFAULT_AI_TIMEOUT_SECONDS, type WorkflowAgent } from '@brook/contracts';

/** The optional automated work on a workflow agent. */
export type AutomatedWorker =
  | { kind: 'ai'; spec: NonNullable<WorkflowAgent['ai']> }
  | { kind: 'script'; spec: NonNullable<WorkflowAgent['script']> }
  | { kind: 'push'; spec: NonNullable<WorkflowAgent['push']> }
  | { kind: 'pull'; spec: NonNullable<WorkflowAgent['pull']> };

export function automatedWorker(
  def: Pick<WorkflowAgent, 'ai' | 'script' | 'push' | 'pull'>,
): AutomatedWorker | null {
  if (def.ai) return { kind: 'ai', spec: def.ai };
  if (def.script) return { kind: 'script', spec: def.script };
  if (def.push) return { kind: 'push', spec: def.push };
  if (def.pull) return { kind: 'pull', spec: def.pull };
  return null;
}

export function hasAutomatedWorker(
  def: Pick<WorkflowAgent, 'ai' | 'script' | 'push' | 'pull'>,
): boolean {
  return Boolean(def.ai || def.script || def.push || def.pull);
}

export function workerTimeoutSeconds(
  def: Pick<WorkflowAgent, 'ai' | 'script' | 'push' | 'pull'>,
): number {
  return automatedWorker(def)?.spec.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS;
}

/**
 * Expand `${NAME}` references using the owner-configured environment. Unknown
 * names are left untouched so prompts can show which variable is missing.
 */
export function renderEnvironmentValues(
  value: string,
  env: Record<string, string>,
): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(env, name) ? env[name]! : match,
  );
}

/**
 * Expand `{{name}}` references using an agent's string parameter values. Unknown
 * names are left untouched so the missing reference stays visible.
 */
export function renderParameterValues(
  value: string,
  variables: Record<string, string>,
): string {
  return value.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(variables, name) ? variables[name]! : match,
  );
}
