import type { NodeDefinition } from '@brook/contracts';

/** The optional automated worker on a node or node card. */
export type AutomatedWorker =
  | { kind: 'ai'; spec: NonNullable<NodeDefinition['ai']> }
  | { kind: 'script'; spec: NonNullable<NodeDefinition['script']> };

export function automatedWorker(
  def: Pick<NodeDefinition, 'ai' | 'script'>,
): AutomatedWorker | null {
  if (def.ai) return { kind: 'ai', spec: def.ai };
  if (def.script) return { kind: 'script', spec: def.script };
  return null;
}

export function hasAutomatedWorker(def: Pick<NodeDefinition, 'ai' | 'script'>): boolean {
  return Boolean(def.ai || def.script);
}

export function workerRetries(def: Pick<NodeDefinition, 'ai' | 'script'>): number {
  return automatedWorker(def)?.spec.retries ?? 0;
}

export function workerTimeoutSeconds(
  def: Pick<NodeDefinition, 'ai' | 'script'>,
  defaults: { ai_timeout_seconds: number },
): number {
  return automatedWorker(def)?.spec.timeout_seconds ?? defaults.ai_timeout_seconds;
}

/**
 * Expand `${NAME}` references using the owner-configured environment. Unknown
 * names are left untouched so prompts can show which variable is missing.
 */
export function renderEnvironmentTemplate(
  template: string,
  env: Record<string, string>,
): string {
  return template.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(env, name) ? env[name]! : match,
  );
}

/**
 * Expand `{{name}}` references using string initial inputs copied from the
 * template. Unknown names are left untouched so the missing reference stays
 * visible in the prompt.
 */
export function renderInitialInputTemplate(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(variables, name) ? variables[name]! : match,
  );
}
