import type {
  AiSpec,
  StringParameters,
  ValidationIssue,
  ValidationResult,
  WorkflowAgent,
  WorkflowVariant,
} from '@brook/contracts';
import {
  AppError,
  badRequest,
  declaredInputPaths,
  declaredStringParams,
  deriveOwnerPending,
  entryInputsForAgents,
  entryInputsForBlueprint,
  entryInputsForWorkflow,
  normalizeWorkspacePath,
  preconditionFailed,
  projectWorkflowKey,
  sha256,
  stateConflict,
  summarizeValidation,
  unmetEntryInputs,
  type EntryInputRequirement,
  type OwnerPendingItem,
  type ProductService,
  type ProjectSnapshot,
  type CandidateValidation,
} from '@brook/core';

export type ProjectStartMode = 'auto' | 'start' | 'retry';

export interface ProjectStartFile {
  path: string;
  content: string;
}

export interface ProjectStartParam {
  path: string;
  name: string;
  value: string;
}

export interface ProjectStartRequest {
  workflowId?: string;
  blueprintId?: string;
  projectId?: string;
  variantId?: string;
  /** Filled by the toolbox from the loaded variant; never supplied by the model. */
  variantSha256?: string;
  name?: string;
  files: ProjectStartFile[];
  params: ProjectStartParam[];
  mode: ProjectStartMode;
  agentId?: string;
  note?: string;
  overwrite: boolean;
  acceptUndeclaredPaths: boolean;
  confirmGateChange?: boolean;
  idempotencyKey?: string;
}

export interface ProjectStartContext {
  variant?: WorkflowVariant;
}

export interface WrittenEntry {
  path: string;
  bytes: number;
  kind: 'file' | 'param';
}

export interface ProjectMissingInput {
  agent_id: string;
  agent_title: string;
  path: string;
  type: 'file' | 'directory' | 'string_param';
  required: boolean;
  param_name?: string;
}

export interface CompactAgentState {
  status: string;
  phase: string | null;
  waiting_reason: string | null;
  failure_reason: string | null;
  revision: number;
}

export interface ProjectStartWarning {
  agent_id: string;
  agent_title: string;
  failure_reason: string;
}

export interface ProjectStartResult {
  action: 'created_and_started' | 'appended_and_started' | 'appended_and_retried';
  project_id: string;
  project_revision: number;
  route: string;
  created: boolean;
  written: WrittenEntry[];
  status: ProjectSnapshot['status'];
  agents: Record<string, CompactAgentState>;
  pending: OwnerPendingItem[];
  missing_inputs: ProjectMissingInput[];
  warnings: ProjectStartWarning[];
}

const MAX_START_FILES = 20;
const MAX_START_FILE_BYTES = 1024 * 1024;
const MAX_START_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_START_PARAMS = 50;
const MISSING_INPUTS_LIMIT = 20;

interface AgentLike {
  id: string;
  title: string;
  inputs: Array<{ path: string; required: boolean; description?: string }>;
  string_params?: StringParameters;
  ai?: AiSpec;
}

type RuleAgent = Pick<AgentLike, 'id' | 'title' | 'inputs' | 'string_params'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw badRequest(`${key} must be a string when provided`);
  return value;
}

function optionalNonEmptyString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) throw badRequest(`${key} must not be empty`);
  return trimmed;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw badRequest(`${key} must be a boolean`);
  return value;
}

function parseFiles(value: unknown): ProjectStartFile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw badRequest('files must be an array');
  if (value.length > MAX_START_FILES) {
    throw badRequest(`files must contain at most ${MAX_START_FILES} items`, {
      reason: 'too_many_files',
      limit: MAX_START_FILES,
    });
  }
  let totalBytes = 0;
  const out: ProjectStartFile[] = [];
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) throw badRequest(`files[${index}] must be an object`);
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw badRequest(`files[${index}].path must be a non-empty string`);
    }
    if (typeof item.content !== 'string') {
      throw badRequest(`files[${index}].content must be a string`);
    }
    const bytes = Buffer.byteLength(item.content);
    if (bytes > MAX_START_FILE_BYTES) {
      throw badRequest(`files[${index}].content is too large`, {
        reason: 'file_too_large',
        path: item.path,
        bytes,
        limit: MAX_START_FILE_BYTES,
      });
    }
    totalBytes += bytes;
    if (totalBytes > MAX_START_TOTAL_BYTES) {
      throw badRequest('total file content is too large', {
        reason: 'files_too_large',
        limit: MAX_START_TOTAL_BYTES,
      });
    }
    out.push({ path: item.path, content: item.content });
  }
  return out;
}

function parseParams(value: unknown): ProjectStartParam[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw badRequest('params must be an array');
  if (value.length > MAX_START_PARAMS) {
    throw badRequest(`params must contain at most ${MAX_START_PARAMS} items`, {
      reason: 'too_many_params',
      limit: MAX_START_PARAMS,
    });
  }
  const out: ProjectStartParam[] = [];
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) throw badRequest(`params[${index}] must be an object`);
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw badRequest(`params[${index}].path must be a non-empty string`);
    }
    if (typeof item.name !== 'string' || item.name.length === 0) {
      throw badRequest(`params[${index}].name must be a non-empty string`);
    }
    if (typeof item.value !== 'string') {
      throw badRequest(`params[${index}].value must be a string`);
    }
    out.push({ path: item.path, name: item.name, value: item.value });
  }
  return out;
}

/** Parse and validate the brook_project_start tool arguments. */
export function parseProjectStartRequest(args: Record<string, unknown>): ProjectStartRequest {
  const workflowId = optionalNonEmptyString(args, 'workflowId');
  const blueprintId = optionalNonEmptyString(args, 'blueprintId');
  const projectId = optionalNonEmptyString(args, 'projectId');
  const variantId = optionalNonEmptyString(args, 'variantId');
  const targets = [workflowId, blueprintId, projectId, variantId].filter(
    (target) => target !== undefined,
  ).length;
  if (targets !== 1) {
    throw badRequest('provide exactly one of projectId, workflowId, blueprintId or variantId');
  }
  const confirmGateChange =
    args.confirmGateChange === undefined
      ? undefined
      : optionalBoolean(args, 'confirmGateChange');
  if (confirmGateChange && !variantId) {
    throw badRequest('confirmGateChange is only valid with variantId');
  }
  const files = parseFiles(args.files);
  const params = parseParams(args.params);
  const overwrite = optionalBoolean(args, 'overwrite');
  const acceptUndeclaredPaths = optionalBoolean(args, 'acceptUndeclaredPaths');
  const rawMode = optionalString(args, 'mode');
  let mode: ProjectStartMode;
  if (rawMode === undefined) mode = 'auto';
  else if (rawMode === 'auto' || rawMode === 'start' || rawMode === 'retry') mode = rawMode;
  else throw badRequest('mode must be auto, start or retry');
  const agentId = optionalNonEmptyString(args, 'agentId');
  const note = optionalString(args, 'note');
  const rawKey = optionalString(args, 'idempotencyKey');
  let idempotencyKey: string | undefined;
  if (rawKey !== undefined) {
    if (rawKey.length > 200) {
      throw badRequest('idempotencyKey must be at most 200 characters');
    }
    const trimmed = rawKey.trim();
    if (trimmed) idempotencyKey = trimmed;
  }

  if (projectId) {
    if (args.name !== undefined) {
      throw badRequest('name is not allowed with projectId');
    }
    return {
      projectId,
      files,
      params,
      mode,
      ...(agentId ? { agentId } : {}),
      ...(note !== undefined ? { note } : {}),
      overwrite,
      acceptUndeclaredPaths,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
  }

  if (args.name === undefined) {
    throw badRequest('name is required when creating a project');
  }
  const rawName = optionalString(args, 'name') ?? '';
  if (typeof args.name !== 'string') throw badRequest('name must be a string');
  const name = rawName.trim();
  if (!name) throw badRequest('name must not be empty');
  if (name.length > 200) throw badRequest('name must be at most 200 characters');
  if (mode === 'retry') throw badRequest('mode retry is only valid with projectId');
  return {
    ...(workflowId ? { workflowId } : {}),
    ...(blueprintId ? { blueprintId } : {}),
    ...(variantId ? { variantId } : {}),
    ...(confirmGateChange !== undefined ? { confirmGateChange } : {}),
    name,
    files,
    params,
    mode: 'start',
    overwrite,
    acceptUndeclaredPaths,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

function pathForKey(value: string): string {
  try {
    return normalizeWorkspacePath(value) || value;
  } catch {
    return value;
  }
}

/**
 * Stable idempotency key for one logical start request. Includes every input
 * that can change the outcome, so retries after the owner agrees to
 * overwrite/undeclared paths are treated as a new request.
 */
export function projectStartIdempotencyKey(request: ProjectStartRequest): string {
  if (request.idempotencyKey) return `key:${request.idempotencyKey}`;
  const target = request.projectId
    ? { projectId: request.projectId }
    : request.workflowId
      ? { workflowId: request.workflowId }
      : request.blueprintId
        ? { blueprintId: request.blueprintId }
        : { variantId: request.variantId, variantSha256: request.variantSha256 };
  const files = request.files
    .map((file) => ({ path: pathForKey(file.path), sha256: sha256(file.content) }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.sha256.localeCompare(b.sha256));
  const params = request.params
    .map((param) => ({
      path: pathForKey(param.path),
      name: param.name,
      value: param.value,
    }))
    .sort(
      (a, b) =>
        a.path.localeCompare(b.path) ||
        a.name.localeCompare(b.name) ||
        a.value.localeCompare(b.value),
    );
  const canonical = {
    target,
    name: request.name ?? null,
    files,
    params,
    mode: request.mode,
    agentId: request.agentId ?? null,
    note: request.note ?? null,
    overwrite: request.overwrite,
    acceptUndeclaredPaths: request.acceptUndeclaredPaths,
  };
  return `auto:${sha256(JSON.stringify(canonical))}`;
}

export function compactProjectAgents(
  snapshot: ProjectSnapshot,
): Record<string, CompactAgentState> {
  const out: Record<string, CompactAgentState> = {};
  for (const def of snapshot.workflow.agents) {
    const state = snapshot.agents[def.id];
    out[def.id] = {
      status: state?.status ?? 'not_run',
      phase: state?.phase ?? null,
      waiting_reason: state?.waiting_reason ?? null,
      failure_reason: state?.failure_reason ?? null,
      revision: state?.revision ?? 0,
    };
  }
  return out;
}

/**
 * Missing required inputs for agents that have not run yet or failed with
 * missing_inputs. Read-only probe using the same rules as the state machine.
 */
export async function computeProjectMissingInputs(
  service: ProductService,
  snapshot: ProjectSnapshot,
): Promise<ProjectMissingInput[]> {
  const files = service.getProjectFiles(snapshot.project.id);
  const out: ProjectMissingInput[] = [];
  for (const def of snapshot.workflow.agents) {
    const state = snapshot.agents[def.id];
    if (!state) continue;
    const relevant =
      state.status === 'not_run' ||
      (state.status === 'failed' && state.failure_reason === 'missing_inputs');
    if (!relevant) continue;
    const items = await files.missingInputs(def.inputs, def.string_params);
    for (const item of items) {
      out.push({
        agent_id: def.id,
        agent_title: def.title,
        path: item.path,
        type: item.type,
        required: true,
        ...(item.param_name ? { param_name: item.param_name } : {}),
      });
      if (out.length >= MISSING_INPUTS_LIMIT) return out;
    }
  }
  return out;
}

async function computeEntryMissing(
  service: ProductService,
  projectId: string,
  entryAgents: AgentLike[],
): Promise<ProjectMissingInput[]> {
  const files = service.getProjectFiles(projectId);
  const missing: ProjectMissingInput[] = [];
  for (const agent of entryAgents) {
    const items = await files.missingInputs(agent.inputs, agent.string_params);
    for (const item of items) {
      missing.push({
        agent_id: agent.id,
        agent_title: agent.title,
        path: item.path,
        type: item.type,
        required: true,
        ...(item.param_name ? { param_name: item.param_name } : {}),
      });
    }
  }
  return missing;
}

function missingInputWarnings(snapshot: ProjectSnapshot): ProjectStartWarning[] {
  const warnings: ProjectStartWarning[] = [];
  for (const def of snapshot.workflow.agents) {
    const state = snapshot.agents[def.id];
    if (state?.status === 'failed' && state.failure_reason === 'missing_inputs') {
      warnings.push({
        agent_id: def.id,
        agent_title: def.title,
        failure_reason: 'missing_inputs',
      });
    }
  }
  return warnings;
}

function withDetails(error: unknown, extra: Record<string, unknown>): AppError {
  if (error instanceof AppError) {
    return new AppError(
      error.code,
      error.message,
      { ...(error.details ?? {}), ...extra },
      error.httpStatus,
    );
  }
  return new AppError(
    'internal_error',
    String((error as Error)?.message ?? error),
    extra,
    500,
  );
}

function targetIssuesFromError(err: unknown): ValidationIssue[] {
  if (err instanceof AppError) {
    const raw = err.details?.errors;
    if (Array.isArray(raw)) {
      const issues = raw.filter(
        (item): item is ValidationIssue =>
          isRecord(item) &&
          typeof item.code === 'string' &&
          typeof item.message === 'string',
      );
      if (issues.length > 0) return issues;
    }
    return [{ code: err.code, message: err.message, severity: 'error' }];
  }
  return [
    {
      code: 'internal_error',
      message: String((err as Error)?.message ?? err),
      severity: 'error',
    },
  ];
}

function invalidTargetError(
  kind: 'workflow' | 'blueprint',
  id: string,
  result: ValidationResult,
): AppError {
  const summarized: CandidateValidation = summarizeValidation(result);
  return preconditionFailed(`${kind} "${id}" is invalid`, {
    reason: kind === 'workflow' ? 'workflow_invalid' : 'blueprint_invalid',
    kind,
    id,
    errors: summarized.errors,
    validation: summarized,
  });
}

interface NormalizedFile {
  raw: string;
  normalized: string;
  content: string;
}

/**
 * Shared path rules (both create and existing-project modes):
 * P3 declared paths / inputs/, P4 no writes to string_params files, P6 params
 * must match declared string_params entries.
 */
function validateRequestPaths(
  agents: RuleAgent[],
  entryRequirements: EntryInputRequirement[],
  request: ProjectStartRequest,
): NormalizedFile[] {
  const normalizedFiles: NormalizedFile[] = [];
  for (const file of request.files) {
    if (file.path.endsWith('/')) {
      throw badRequest('files[].path must name a file, not a directory', {
        reason: 'file_path_is_directory',
        path: file.path,
      });
    }
    let normalized: string;
    try {
      normalized = normalizeWorkspacePath(file.path);
    } catch (err) {
      if (err instanceof AppError) {
        throw new AppError(
          err.code,
          err.message,
          { ...(err.details ?? {}), path: file.path },
          err.httpStatus,
        );
      }
      throw err;
    }
    if (!normalized || normalized.endsWith('/')) {
      throw badRequest('files[].path must name a file inside the workspace', {
        reason: 'file_path_invalid',
        path: file.path,
      });
    }
    if (normalized === 'records' || normalized.startsWith('records/')) {
      throw stateConflict('records/ is generated by the system and is read-only', {
        reason: 'reserved_path',
        path: normalized,
      });
    }
    normalizedFiles.push({ raw: file.path, normalized, content: file.content });
  }

  const declaredParams = declaredStringParams(agents);
  for (const file of normalizedFiles) {
    if (declaredParams.has(file.normalized)) {
      throw badRequest(
        `"${file.normalized}" is a declared string-parameter file; pass values through params instead`,
        { reason: 'param_file_conflict', path: file.normalized },
      );
    }
  }

  const entryDeclared = entryRequirements
    .filter((requirement) => requirement.type === 'file' || requirement.type === 'directory')
    .map((requirement) => requirement.path);
  const declaredInputs = declaredInputPaths(agents);
  const undeclared: string[] = [];
  for (const file of normalizedFiles) {
    if (file.normalized.startsWith('inputs/')) continue;
    if (entryDeclared.some((declared) => pathMatches(file.normalized, declared))) continue;
    if (request.acceptUndeclaredPaths) continue;
    undeclared.push(file.normalized);
  }
  if (undeclared.length > 0) {
    throw badRequest(
      'file paths must be declared entry inputs or under inputs/; pass acceptUndeclaredPaths=true only when the owner named the path',
      {
        reason: 'input_path_not_declared',
        paths: undeclared,
        declared_elsewhere: undeclared.flatMap((path) =>
          (declaredInputs.get(path) ?? []).map((owner) => ({ path, ...owner })),
        ),
      },
    );
  }

  const badParams: Array<{ path: string; name: string }> = [];
  for (const param of request.params) {
    let normalized: string;
    try {
      normalized = normalizeWorkspacePath(param.path);
    } catch {
      badParams.push({ path: param.path, name: param.name });
      continue;
    }
    const names = declaredParams.get(normalized);
    if (!names || !names.has(param.name)) {
      badParams.push({ path: param.path, name: param.name });
    }
  }
  if (badParams.length > 0) {
    throw badRequest(
      'params must target a declared string_params path and parameter name',
      { reason: 'param_not_declared', items: badParams },
    );
  }
  return normalizedFiles;
}

function pathMatches(normalizedPath: string, declaredPath: string): boolean {
  let declared: string;
  try {
    declared = normalizeWorkspacePath(declaredPath);
  } catch {
    return false;
  }
  if (!declared) return false;
  if (declared.endsWith('/')) return normalizedPath.startsWith(declared);
  return normalizedPath === declared;
}

function groupParams(
  params: ProjectStartParam[],
): Map<string, Array<{ name: string; value: string }>> {
  const groups = new Map<string, Array<{ name: string; value: string }>>();
  for (const param of params) {
    const normalized = normalizeWorkspacePath(param.path);
    const list = groups.get(normalized) ?? [];
    list.push({ name: param.name, value: param.value });
    groups.set(normalized, list);
  }
  return groups;
}

async function readParamValues(
  service: ProductService,
  projectId: string,
  paramPath: string,
): Promise<Record<string, unknown> | undefined> {
  const files = service.getProjectFiles(projectId);
  let existing;
  try {
    existing = await files.read(paramPath);
  } catch (err) {
    if (err instanceof AppError && err.code === 'not_found') return undefined;
    throw err;
  }
  if (existing.binary || existing.tooLarge || existing.content === undefined) {
    throw badRequest(`parameter file is not a text JSON object: ${paramPath}`, {
      reason: 'param_file_invalid',
      path: paramPath,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing.content);
  } catch {
    throw badRequest(`parameter file is not valid JSON: ${paramPath}`, {
      reason: 'param_file_invalid',
      path: paramPath,
    });
  }
  if (!isRecord(parsed)) {
    throw badRequest(`parameter file is not a JSON object: ${paramPath}`, {
      reason: 'param_file_invalid',
      path: paramPath,
    });
  }
  return parsed;
}

async function checkFileConflicts(
  service: ProductService,
  projectId: string,
  files: NormalizedFile[],
  overwrite: boolean,
): Promise<void> {
  if (files.length === 0) return;
  const projectFiles = service.getProjectFiles(projectId);
  const conflicts: Array<{
    path: string;
    existing_bytes: number;
    incoming_bytes: number;
    existing_binary?: boolean;
  }> = [];
  for (const file of files) {
    let existing;
    try {
      existing = await projectFiles.read(file.normalized);
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') continue;
      if (err instanceof AppError && err.code === 'bad_request') {
        conflicts.push({
          path: file.normalized,
          existing_bytes: 0,
          incoming_bytes: Buffer.byteLength(file.content),
        });
        continue;
      }
      throw err;
    }
    if (!existing.binary && !existing.tooLarge && (existing.content ?? '') === file.content) {
      continue;
    }
    conflicts.push({
      path: file.normalized,
      existing_bytes: existing.bytes,
      incoming_bytes: Buffer.byteLength(file.content),
      ...(existing.binary || existing.tooLarge ? { existing_binary: true } : {}),
    });
  }
  if (conflicts.length > 0 && !overwrite) {
    throw stateConflict(
      'target files already exist with different content; ask the owner before overwriting',
      { reason: 'file_conflict', conflicts },
    );
  }
}

async function checkParamConflicts(
  service: ProductService,
  projectId: string,
  params: ProjectStartParam[],
  overwrite: boolean,
): Promise<void> {
  if (params.length === 0 || overwrite) return;
  const groups = groupParams(params);
  const conflicts: Array<{ path: string; name: string }> = [];
  for (const [paramPath, entries] of groups) {
    const values = await readParamValues(service, projectId, paramPath);
    if (!values) continue;
    for (const entry of entries) {
      const current = values[entry.name];
      if (
        typeof current === 'string' &&
        current.trim() !== '' &&
        current !== entry.value
      ) {
        conflicts.push({ path: paramPath, name: entry.name });
      }
    }
  }
  if (conflicts.length > 0) {
    throw stateConflict(
      'parameter values already exist with different content; ask the owner before overwriting',
      { reason: 'param_conflict', conflicts },
    );
  }
}

async function writeFilesAndParams(
  service: ProductService,
  projectId: string,
  files: NormalizedFile[],
  params: ProjectStartParam[],
  written: WrittenEntry[],
): Promise<void> {
  const projectFiles = service.getProjectFiles(projectId);
  for (const file of files) {
    await projectFiles.writeText(file.normalized, file.content);
    written.push({
      path: file.normalized,
      bytes: Buffer.byteLength(file.content),
      kind: 'file',
    });
  }
  for (const [paramPath, entries] of groupParams(params)) {
    const values = (await readParamValues(service, projectId, paramPath)) ?? {};
    for (const entry of entries) values[entry.name] = entry.value;
    const content = `${JSON.stringify(values, null, 2)}\n`;
    await projectFiles.writeText(paramPath, content);
    written.push({ path: paramPath, bytes: Buffer.byteLength(content), kind: 'param' });
  }
}

async function buildStartResult(
  service: ProductService,
  action: ProjectStartResult['action'],
  created: boolean,
  projectId: string,
  route: string,
  written: WrittenEntry[],
  snapshot: ProjectSnapshot,
): Promise<ProjectStartResult> {
  return {
    action,
    project_id: projectId,
    project_revision: snapshot.project.revision,
    route,
    created,
    written,
    status: snapshot.status,
    agents: compactProjectAgents(snapshot),
    pending: deriveOwnerPending(snapshot),
    missing_inputs: await computeProjectMissingInputs(service, snapshot),
    warnings: missingInputWarnings(snapshot),
  };
}

async function performCreate(
  service: ProductService,
  request: ProjectStartRequest,
  context: ProjectStartContext = {},
): Promise<ProjectStartResult> {
  const kind: 'workflow' | 'blueprint' = request.workflowId ? 'workflow' : 'blueprint';
  const id = (request.workflowId ?? request.blueprintId ?? request.variantId)!;
  let entryRequirements: EntryInputRequirement[];
  let ruleAgents: RuleAgent[];
  let entryAgents: AgentLike[];

  if (request.variantId) {
    const variant = context.variant;
    if (!variant || variant.id !== request.variantId) {
      throw new AppError(
        'business_precondition',
        `workflow variant not found: ${request.variantId}`,
        { reason: 'variant_not_found', variantId: request.variantId },
        422,
      );
    }
    if (variant.diff.gate_affected && request.confirmGateChange !== true) {
      throw new AppError(
        'business_precondition',
        'this variant changes gate / pass / loop semantics; explain the impact to the owner and confirm first',
        { reason: 'variant_gate_change_unconfirmed', gate_affected: true, diff: variant.diff },
        422,
      );
    }
    const resolution = await service.resolveWorkflowVariant({
      base: variant.base,
      base_definition: variant.base_definition,
      base_agents: variant.base_agents,
      definition: variant.definition,
      agent_overrides: variant.agent_overrides,
    });
    if (!resolution.validation.valid || !resolution.diff) {
      throw new AppError(
        'business_precondition',
        'workflow variant is invalid',
        {
          reason: 'variant_invalid',
          errors: resolution.validation.errors,
          ...(resolution.base_validation.valid ? {} : { base_invalid: true }),
        },
        422,
      );
    }
    const contract = entryInputsForAgents(resolution.agents, variant.definition.edges);
    entryRequirements = contract.entry_inputs;
    ruleAgents = resolution.agents.map((agent) => ({
      id: agent.id,
      title: agent.name,
      inputs: agent.inputs,
      ...(agent.string_params ? { string_params: agent.string_params } : {}),
    }));
    const entryIds = new Set(contract.entry_agents.map((entry) => entry.agent_id));
    entryAgents = resolution.agents
      .filter((agent) => entryIds.has(agent.id))
      .map((agent) => ({
        id: agent.id,
        title: agent.name,
        inputs: agent.inputs,
        ...(agent.string_params ? { string_params: agent.string_params } : {}),
        ...(agent.ai ? { ai: agent.ai } : {}),
      }));
  } else if (request.workflowId) {
    const workflows = await service.listWorkflows();
    const summary = workflows.find((workflow) => workflow.id === request.workflowId);
    if (!summary) {
      throw new AppError(
        'not_found',
        `workflow not found: ${request.workflowId}`,
        { reason: 'workflow_not_found', kind, id },
        404,
      );
    }
    if (!summary.validation.valid) {
      throw invalidTargetError('workflow', request.workflowId, summary.validation);
    }
    let detail;
    try {
      detail = await service.getWorkflow(request.workflowId);
    } catch (err) {
      if (err instanceof AppError && err.code === 'business_precondition') {
        const issues = targetIssuesFromError(err);
        throw invalidTargetError('workflow', request.workflowId, {
          valid: false,
          errors: issues,
          warnings: [],
        });
      }
      throw err;
    }
    const contract = entryInputsForWorkflow(detail);
    entryRequirements = contract.entry_inputs;
    ruleAgents = detail.agents.map((agent) => ({
      id: agent.id,
      title: agent.name,
      inputs: agent.inputs,
      ...(agent.string_params ? { string_params: agent.string_params } : {}),
    }));
    const entryIds = new Set(contract.entry_agents.map((entry) => entry.agent_id));
    entryAgents = detail.agents
      .filter((agent) => entryIds.has(agent.id))
      .map((agent) => ({
        id: agent.id,
        title: agent.name,
        inputs: agent.inputs,
        ...(agent.string_params ? { string_params: agent.string_params } : {}),
        ...(agent.ai ? { ai: agent.ai } : {}),
      }));
  } else {
    const blueprints = await service.listBlueprints();
    const summary = blueprints.find((blueprint) => blueprint.id === request.blueprintId);
    if (!summary) {
      throw new AppError(
        'not_found',
        `blueprint not found: ${request.blueprintId}`,
        { reason: 'blueprint_not_found', kind, id },
        404,
      );
    }
    const detail = await service.getBlueprint(request.blueprintId!);
    if (!detail.validation.valid) {
      throw invalidTargetError('blueprint', request.blueprintId!, detail.validation);
    }
    const contract = entryInputsForBlueprint(detail);
    entryRequirements = contract.entry_inputs;
    const segmentIndexes = new Map<string, number>();
    detail.blueprint.segments.forEach((segment, index) => {
      if (!segmentIndexes.has(segment.key)) segmentIndexes.set(segment.key, index);
    });
    const compiledAgents: Array<AgentLike & { ai?: AiSpec }> = [];
    for (const segment of detail.segments) {
      const index = segmentIndexes.get(segment.key);
      if (index === undefined) continue;
      for (const agent of segment.agents) {
        compiledAgents.push({
          id: projectWorkflowKey({ segmentIndex: index, agentId: agent.id }),
          title: agent.name,
          inputs: agent.inputs,
          ...(agent.string_params ? { string_params: agent.string_params } : {}),
          ...(agent.ai ? { ai: agent.ai } : {}),
        });
      }
    }
    ruleAgents = compiledAgents.map((agent) => ({
      id: agent.id,
      title: agent.title,
      inputs: agent.inputs,
      ...(agent.string_params ? { string_params: agent.string_params } : {}),
    }));
    const entryIds = new Set(contract.entry_agents.map((entry) => entry.agent_id));
    entryAgents = compiledAgents.filter((agent) => entryIds.has(agent.id));
  }

  // P2: entry required inputs must be covered by the request before any side effect.
  const missingPre = unmetInputs(entryRequirements, request);
  if (missingPre.length > 0) {
    throw preconditionFailed(
      'required entry inputs are missing; ask the owner for them before starting',
      { reason: 'input_missing', stage: 'precheck', missing: missingPre },
    );
  }
  // P3/P4/P6: declared paths, parameter files and declared parameters.
  const normalizedFiles = validateRequestPaths(ruleAgents, entryRequirements, request);
  // P5: runtime health for entry agents (same check startProject runs again).
  const seenAi = new Set<string>();
  for (const agent of entryAgents) {
    if (!agent.ai) continue;
    const key = JSON.stringify(agent.ai);
    if (seenAi.has(key)) continue;
    seenAi.add(key);
    await service.checkAgentHealth(agent.ai);
  }

  const vary = context.variant;
  const snapshot = request.variantId
    ? await service.createProjectFromVariant({
        name: request.name!,
        variant: {
          base: vary!.base,
          base_definition: vary!.base_definition,
          base_agents: vary!.base_agents,
          definition: vary!.definition,
          agent_overrides: vary!.agent_overrides,
          conversation_id: vary!.conversation_id,
          variant_id: vary!.id,
          diff: vary!.diff,
          validation: vary!.validation,
          owner_confirmed: request.confirmGateChange === true,
          created_at: vary!.created_at,
        },
      })
    : await service.createProject({
        name: request.name!,
        ...(request.workflowId
          ? { workflowId: request.workflowId }
          : { blueprintId: request.blueprintId! }),
      });
  const projectId = snapshot.project.id;
  const route = `/projects/${projectId}`;
  const written: WrittenEntry[] = [];
  try {
    await writeFilesAndParams(service, projectId, normalizedFiles, request.params, written);
  } catch (err) {
    throw withDetails(err, { project_id: projectId, route, created: true, written });
  }
  const missingPost = await computeEntryMissing(service, projectId, entryAgents);
  if (missingPost.length > 0) {
    throw preconditionFailed(
      'required entry inputs are still missing after writing; the project was created but not started',
      {
        reason: 'input_missing',
        stage: 'post_write',
        missing: missingPost,
        project_id: projectId,
        route,
        created: true,
        written,
      },
    );
  }
  let finalSnapshot: ProjectSnapshot;
  try {
    finalSnapshot = await service.startProject(projectId, snapshot.project.revision);
  } catch (err) {
    throw withDetails(err, { project_id: projectId, route, created: true, written });
  }
  return buildStartResult(
    service,
    'created_and_started',
    true,
    projectId,
    route,
    written,
    finalSnapshot,
  );
}

function unmetInputs(
  requirements: EntryInputRequirement[],
  request: ProjectStartRequest,
): EntryInputRequirement[] {
  return unmetEntryInputs(requirements, {
    files: request.files,
    params: request.params,
  });
}

async function performExisting(
  service: ProductService,
  request: ProjectStartRequest,
): Promise<ProjectStartResult> {
  const projectId = request.projectId!;
  let snapshot: ProjectSnapshot;
  try {
    snapshot = service.getProjectSnapshot(projectId);
  } catch (err) {
    if (err instanceof AppError && err.code === 'not_found') {
      throw new AppError(
        'not_found',
        `project not found: ${projectId}`,
        { reason: 'project_not_found' },
        404,
      );
    }
    throw err;
  }
  const route = `/projects/${projectId}`;
  const ruleAgents: RuleAgent[] = snapshot.workflow.agents.map((def) => ({
    id: def.id,
    title: def.title,
    inputs: def.inputs,
    ...(def.string_params ? { string_params: def.string_params } : {}),
  }));
  const contract = entryInputsForAgents(
    snapshot.workflow.agents.map((def) => ({
      id: def.id,
      name: def.title,
      pass_method: def.pass_method,
      inputs: def.inputs,
      ...(def.string_params ? { string_params: def.string_params } : {}),
    })),
    snapshot.workflow.edges,
  );
  const entryIds = contract.entry_agents.map((entry) => entry.agent_id);
  const entryAgents: AgentLike[] = snapshot.workflow.agents
    .filter((def) => entryIds.includes(def.id))
    .map((def: WorkflowAgent) => ({
      id: def.id,
      title: def.title,
      inputs: def.inputs,
      ...(def.string_params ? { string_params: def.string_params } : {}),
    }));

  const compact = compactProjectAgents(snapshot);
  const startedAt = snapshot.project.started_at;
  const allNotRun = snapshot.workflow.agents.every(
    (def) => (snapshot.agents[def.id]?.status ?? 'not_run') === 'not_run',
  );
  const missingFailed = entryIds.filter((agentId) => {
    const state = snapshot.agents[agentId];
    return state?.status === 'failed' && state.failure_reason === 'missing_inputs';
  });

  let branch: 'start' | 'retry';
  let targetAgentId: string | undefined;
  if (request.mode === 'start') {
    if (!startedAt && allNotRun) {
      branch = 'start';
    } else {
      throw stateConflict(
        'project can only be started while it has not been started and every agent is not_run',
        {
          reason: 'project_already_started',
          project_id: projectId,
          started_at: startedAt,
          agents: compact,
        },
      );
    }
  } else if (request.mode === 'retry') {
    if (request.agentId) {
      if (!missingFailed.includes(request.agentId)) {
        throw stateConflict(
          'agent is not an entry agent that failed with missing_inputs',
          {
            reason: 'agent_not_retryable',
            project_id: projectId,
            agent_id: request.agentId,
            entry_agent_ids: entryIds,
            agents: compact,
          },
        );
      }
      targetAgentId = request.agentId;
    } else if (missingFailed.length === 0) {
      throw stateConflict('no entry agent failed with missing_inputs', {
        reason: 'agent_not_retryable',
        project_id: projectId,
        entry_agent_ids: entryIds,
        agents: compact,
      });
    } else if (missingFailed.length > 1) {
      throw stateConflict('multiple entry agents failed with missing_inputs; pass agentId', {
        reason: 'ambiguous_retry_target',
        project_id: projectId,
        candidate_agent_ids: missingFailed,
        agents: compact,
      });
    } else {
      targetAgentId = missingFailed[0];
    }
    branch = 'retry';
  } else {
    // auto
    if (!startedAt && allNotRun) {
      branch = 'start';
    } else if (missingFailed.length > 0) {
      if (request.agentId) {
        if (!missingFailed.includes(request.agentId)) {
          throw stateConflict(
            'agent is not an entry agent that failed with missing_inputs',
            {
              reason: 'agent_not_retryable',
              project_id: projectId,
              agent_id: request.agentId,
              entry_agent_ids: entryIds,
              agents: compact,
            },
          );
        }
        targetAgentId = request.agentId;
      } else if (missingFailed.length > 1) {
        throw stateConflict('multiple entry agents failed with missing_inputs; pass agentId', {
          reason: 'ambiguous_retry_target',
          project_id: projectId,
          candidate_agent_ids: missingFailed,
          agents: compact,
        });
      } else {
        targetAgentId = missingFailed[0];
      }
      branch = 'retry';
    } else {
      const failedEntry = entryIds.filter(
        (agentId) => snapshot.agents[agentId]?.status === 'failed',
      );
      if (failedEntry.length > 0) {
        throw stateConflict(
          'the failed entry agent did not fail with missing_inputs; use brook_project_action retry only when appropriate',
          {
            reason: 'agent_not_retryable',
            project_id: projectId,
            started_at: startedAt,
            entry_agent_ids: entryIds,
            agents: compact,
          },
        );
      }
      throw stateConflict(
        'project has already been started; append inputs in the project Files page or retry a failed agent instead',
        {
          reason: 'project_already_started',
          project_id: projectId,
          started_at: startedAt,
          agents: compact,
        },
      );
    }
  }

  const normalizedFiles = validateRequestPaths(ruleAgents, contract.entry_inputs, request);
  await checkFileConflicts(service, projectId, normalizedFiles, request.overwrite);
  await checkParamConflicts(service, projectId, request.params, request.overwrite);

  const written: WrittenEntry[] = [];
  try {
    await writeFilesAndParams(service, projectId, normalizedFiles, request.params, written);
  } catch (err) {
    throw withDetails(err, { project_id: projectId, route, created: false, written });
  }
  const missingPost = await computeEntryMissing(service, projectId, entryAgents);
  if (missingPost.length > 0) {
    throw preconditionFailed(
      'required entry inputs are still missing after writing; the project was not started',
      {
        reason: 'input_missing',
        stage: 'post_write',
        missing: missingPost,
        project_id: projectId,
        route,
        created: false,
        written,
      },
    );
  }

  let finalSnapshot: ProjectSnapshot;
  let action: ProjectStartResult['action'];
  try {
    if (branch === 'start') {
      finalSnapshot = await service.startProject(projectId, snapshot.project.revision);
      action = 'appended_and_started';
    } else {
      const target = targetAgentId!;
      // Re-read right before the retry: a background coordinator attempt may
      // have bumped the agent revision while the inputs were being written.
      const retry = async (): Promise<ProjectSnapshot> => {
        const latest = service.getProjectSnapshot(projectId);
        const targetState = latest.agents[target];
        if (!targetState) {
          throw stateConflict('retry target agent is missing from the snapshot', {
            reason: 'agent_not_retryable',
            project_id: projectId,
            agent_id: target,
          });
        }
        if (
          targetState.status !== 'failed' ||
          targetState.failure_reason !== 'missing_inputs'
        ) {
          throw stateConflict('entry agent is no longer waiting for missing_inputs', {
            reason: 'agent_not_retryable',
            project_id: projectId,
            agent_id: target,
            agents: compactProjectAgents(latest),
          });
        }
        return service.retryAgent(projectId, target, targetState.revision, request.note);
      };
      try {
        finalSnapshot = await retry();
      } catch (err) {
        if (!(err instanceof AppError) || err.code !== 'revision_conflict') throw err;
        // A coordinator attempt claimed the agent between our read and the
        // retry command. Re-read once and retry only if the agent is still in
        // the same retryable state; otherwise surface the conflict.
        const fresh = service.getProjectSnapshot(projectId);
        const freshState = fresh.agents[target];
        if (
          !freshState ||
          freshState.status !== 'failed' ||
          freshState.failure_reason !== 'missing_inputs'
        ) {
          throw err;
        }
        finalSnapshot = await service.retryAgent(
          projectId,
          target,
          freshState.revision,
          request.note,
        );
      }
      action = 'appended_and_retried';
    }
  } catch (err) {
    throw withDetails(err, {
      project_id: projectId,
      route,
      created: false,
      written,
      ...(targetAgentId ? { agent_id: targetAgentId } : {}),
    });
  }
  return buildStartResult(service, action, false, projectId, route, written, finalSnapshot);
}

/** Run one composite project start request (create mode or existing-project mode). */
export async function runProjectStart(
  service: ProductService,
  request: ProjectStartRequest,
  context: ProjectStartContext = {},
): Promise<ProjectStartResult> {
  if (request.projectId) return performExisting(service, request);
  return performCreate(service, request, context);
}
