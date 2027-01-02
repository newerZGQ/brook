import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { nameKey, skillSchema, type AgentDefinition, type Skill } from '@brook/contracts';
import { AgentLibrary } from './agent-library.js';
import { validateAgent } from './agent-definition.js';
import { AppError, badRequest, notFound } from './errors.js';
import { appendLinesFsync, atomicWrite, ensureDir } from './fs.js';
import { matchesLibraryIdPattern, trimNameInput } from './library-ids.js';
import { SkillLibrary } from './skill-library.js';
import { assetProposalPaths, isWithin } from './workspace-paths.js';

/**
 * Applying an approved asset proposal package (updates to skill / agent
 * library files), with a read-only dry-run as the default path.
 *
 * The proposal package itself is runtime data: its path is always passed in,
 * never hard-coded in the repository.
 */

export type AssetProposalKind = 'skills' | 'agents';

export interface AssetProposalEntry {
  prop_id: string;
  kind: AssetProposalKind;
  id: string;
  revision: number;
  action: 'update';
  evidence?: string[];
  /** Complete replacement object (schema / id / revision / other fields). */
  value: Record<string, unknown>;
}

export interface AssetProposalPackage {
  generated_at?: string;
  proposals: AssetProposalEntry[];
  note?: string;
}

export type AssetProposalFieldChangeKind = 'changed' | 'added' | 'removed';

export interface AssetProposalFieldChange {
  field: string;
  kind: AssetProposalFieldChangeKind;
  summary: string;
}

export interface AssetProposalAnalysisItem {
  prop_id: string;
  kind: AssetProposalKind;
  id: string;
  action: 'update';
  selected: boolean;
  current_revision: number | null;
  base_revision: number;
  revision_matches: boolean;
  applicable: boolean;
  reasons: string[];
  changes: AssetProposalFieldChange[];
}

export interface AssetProposalDryRunReport {
  mode: 'dry-run';
  patch_source: string;
  workspace_root: string;
  proposals_total: number;
  applicable_count: number;
  not_applicable_count: number;
  not_selected: string[];
  items: AssetProposalAnalysisItem[];
}

export type AssetProposalApplyStatus = 'applied' | 'rejected' | 'failed' | 'not_selected';

export interface AssetProposalApplyItem extends AssetProposalAnalysisItem {
  status: AssetProposalApplyStatus;
  to_revision?: number;
  backup_path?: string;
  applied_at?: string;
  error?: string;
}

export interface AssetProposalApplyReport {
  mode: 'apply';
  patch_source: string;
  workspace_root: string;
  applied_log: string;
  applied_count: number;
  rejected_count: number;
  failed_count: number;
  not_selected: string[];
  items: AssetProposalApplyItem[];
}

export interface AssetProposalApplyOptions {
  /** Proposal package JSON path (runtime data, required). */
  patchSource: string;
  /** `<app-data>/workspaces/<workspaceId>` */
  workspaceRoot: string;
  /** Skill library directory; defaults to `<workspaceRoot>/skills`. */
  skillsDir?: string;
  /** Agent library directory; defaults to `<workspaceRoot>/agents`. */
  agentsDir?: string;
  /** Append-only JSONL apply log; defaults to `<workspaceRoot>/asset-proposals/applied.jsonl`. */
  appliedLogPath?: string;
  /** Backup directory; defaults to `<workspaceRoot>/asset-proposals/backups`. */
  backupDir?: string;
  /** Identity recorded in `applied_by`; defaults to `owner`. */
  appliedBy?: string;
  /**
   * Limit the run to these proposal ids; omitted means every proposal. An
   * explicit empty list is rejected instead of selecting everything.
   */
  propIds?: string[];
  /** Clock override for deterministic tests. */
  now?: () => string;
}

export interface AppliedProposalRecord {
  prop_id: string;
  kind: AssetProposalKind;
  id: string;
  from_revision: number;
  to_revision: number;
  at: string;
  patch_source: string;
  backup_path: string;
  applied_by: string;
}

const ASSET_PROPOSAL_KINDS: readonly AssetProposalKind[] = ['skills', 'agents'];
/** Proposal ids end up in backup file names, so they stay on a strict whitelist. */
const PROP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROP_ID_EXPECTED = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Validate the shape of a proposal package; every failure names the entry. */
export function parseAssetProposalPackage(
  raw: unknown,
  sourceLabel = 'asset proposal package',
): AssetProposalPackage {
  if (!isRecord(raw)) {
    throw badRequest(`${sourceLabel} must be a JSON object`);
  }
  if (!Array.isArray(raw.proposals)) {
    throw badRequest(`${sourceLabel} is missing a proposals array`);
  }
  const seen = new Set<string>();
  const proposals: AssetProposalEntry[] = [];
  raw.proposals.forEach((entry, index) => {
    const where = `${sourceLabel}: proposals[${index}]`;
    if (!isRecord(entry)) throw badRequest(`${where} must be an object`);
    const propId = typeof entry.prop_id === 'string' ? entry.prop_id.trim() : '';
    if (!propId) throw badRequest(`${where} is missing prop_id`);
    if (!PROP_ID_PATTERN.test(propId)) {
      throw badRequest(
        `${where} has invalid prop_id ${JSON.stringify(entry.prop_id)}; expected ${PROP_ID_EXPECTED}`,
      );
    }
    if (seen.has(propId)) {
      throw badRequest(`${where} duplicates prop_id "${propId}"`);
    }
    seen.add(propId);

    const kind = entry.kind;
    if (
      typeof kind !== 'string' ||
      !ASSET_PROPOSAL_KINDS.includes(kind as AssetProposalKind)
    ) {
      throw badRequest(
        `${where} (${propId}) has unknown kind ${JSON.stringify(kind)}; expected "skills" or "agents"`,
      );
    }

    if (entry.action !== 'update') {
      throw badRequest(
        `${where} (${propId}) has unsupported action ${JSON.stringify(entry.action)}; only "update" is supported`,
      );
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id) throw badRequest(`${where} (${propId}) is missing id`);
    if (!matchesLibraryIdPattern(id)) {
      throw badRequest(`${where} (${propId}) has invalid id "${id}"`);
    }

    const revision = entry.revision;
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
      throw badRequest(
        `${where} (${propId}) has invalid revision ${JSON.stringify(revision)}; expected a positive integer`,
      );
    }

    if (!isRecord(entry.value)) {
      throw badRequest(`${where} (${propId}) is missing a value object`);
    }
    const value = entry.value;
    if (value.id !== undefined && value.id !== id) {
      throw badRequest(`${where} (${propId}) value.id must equal id "${id}"`);
    }
    const expectedSchema = kind === 'skills' ? 'skill/v1' : 'agent/v1';
    if (value.schema !== undefined && value.schema !== expectedSchema) {
      throw badRequest(
        `${where} (${propId}) value.schema must be "${expectedSchema}" for kind "${kind}"`,
      );
    }

    if (
      entry.evidence !== undefined &&
      (!Array.isArray(entry.evidence) ||
        entry.evidence.some((item) => typeof item !== 'string'))
    ) {
      throw badRequest(`${where} (${propId}) evidence must be an array of strings`);
    }

    proposals.push({
      prop_id: propId,
      kind: kind as AssetProposalKind,
      id,
      revision,
      action: 'update',
      ...(entry.evidence !== undefined ? { evidence: entry.evidence as string[] } : {}),
      value,
    });
  });

  return {
    ...(typeof raw.generated_at === 'string' ? { generated_at: raw.generated_at } : {}),
    proposals,
    ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
  };
}

/** Read and validate the proposal package from disk (read-only). */
export async function loadAssetProposalPackage(
  patchSource: string,
): Promise<AssetProposalPackage> {
  const resolved = path.resolve(patchSource);
  let raw: string;
  try {
    raw = await fs.readFile(resolved, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw notFound(`asset proposal package not found: ${resolved}`);
    }
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw badRequest(
      `asset proposal package is not valid JSON (${resolved}): ${(err as Error).message}`,
    );
  }
  return parseAssetProposalPackage(parsed, `asset proposal package (${resolved})`);
}

function truncate(text: string, max = 40): string {
  const flat = text.replace(/\s+/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function valueSummary(value: unknown): string {
  if (value === undefined) return '(absent)';
  if (value === null) return 'null';
  if (typeof value === 'string') return `"${truncate(value)}"`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `${value.length} 项`;
  if (isRecord(value)) return `{${Object.keys(value).length} 字段}`;
  return String(value);
}

function describeChange(before: unknown, after: unknown): string {
  if (typeof before === 'string' && typeof after === 'string') {
    if (
      before.length > 40 ||
      after.length > 40 ||
      before.includes('\n') ||
      after.includes('\n')
    ) {
      return `${before.length} → ${after.length} 字符`;
    }
    return `${JSON.stringify(before)} → ${JSON.stringify(after)}`;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    return `${before.length} → ${after.length} 项`;
  }
  return `${valueSummary(before)} → ${valueSummary(after)}`;
}

function collectFieldChanges(
  before: unknown,
  after: unknown,
  prefix: string,
  out: AssetProposalFieldChange[],
): void {
  if (isDeepStrictEqual(before, after)) return;
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const childPath = prefix ? `${prefix}.${key}` : key;
      const inBefore = Object.prototype.hasOwnProperty.call(before, key);
      const inAfter = Object.prototype.hasOwnProperty.call(after, key);
      if (!inBefore) {
        out.push({
          field: childPath,
          kind: 'added',
          summary: `新增 ${valueSummary(after[key])}`,
        });
      } else if (!inAfter) {
        out.push({
          field: childPath,
          kind: 'removed',
          summary: `删除 ${valueSummary(before[key])}`,
        });
      } else {
        collectFieldChanges(before[key], after[key], childPath, out);
      }
    }
    return;
  }
  out.push({ field: prefix, kind: 'changed', summary: describeChange(before, after) });
}

/**
 * Field-level difference between the library file content and the proposal
 * value. Identity/metadata fields (`schema`, `id`, `revision`) are excluded;
 * nested objects are compared field by field (`ai.prompt`).
 */
export function diffAssetValues(before: unknown, after: unknown): AssetProposalFieldChange[] {
  if (!isRecord(before) || !isRecord(after)) return [];
  const skip = new Set(['schema', 'id', 'revision']);
  const beforeContent = Object.fromEntries(
    Object.entries(before).filter(([key]) => !skip.has(key)),
  );
  const afterContent = Object.fromEntries(
    Object.entries(after).filter(([key]) => !skip.has(key)),
  );
  const out: AssetProposalFieldChange[] = [];
  collectFieldChanges(beforeContent, afterContent, '', out);
  return out;
}

/**
 * Apply the library schema defaults to the proposal value before diffing so
 * defaulted fields (for example `ai.mcp: []`) do not show up as spurious
 * differences against the parsed library file.
 */
function normalizeProposalValue(proposal: AssetProposalEntry): Record<string, unknown> {
  const candidate = { ...proposal.value, id: proposal.id, revision: proposal.revision };
  if (proposal.kind === 'skills') {
    const parsed = skillSchema.safeParse(candidate);
    return parsed.success ? (parsed.data as unknown as Record<string, unknown>) : proposal.value;
  }
  const outcome = validateAgent(candidate);
  return outcome.agent ? (outcome.agent as unknown as Record<string, unknown>) : proposal.value;
}

interface AssetLibraries {
  skills: SkillLibrary;
  agents: AgentLibrary;
  skillsDir: string;
  agentsDir: string;
  skillIds: string[];
  existingSkills: Skill[];
  existingAgents: AgentDefinition[];
}

const LIBRARY_FILE_RE = /\.(ya?ml|json)$/i;

/**
 * Read skills without creating the directory. Dry-run must stay strictly
 * read-only, so it cannot go through `SkillLibrary.list()` (which calls
 * `ensureDir`). Parsing matches `SkillLibrary.list()`.
 */
async function listSkillsReadOnly(dir: string): Promise<Skill[]> {
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: Skill[] = [];
  for (const file of files.filter((name) => LIBRARY_FILE_RE.test(name)).sort()) {
    try {
      const parsed = skillSchema.safeParse(
        YAML.parse(await fs.readFile(path.join(dir, file), 'utf8')),
      );
      if (parsed.success) out.push(parsed.data);
    } catch {
      // Malformed library entries are skipped, matching SkillLibrary.list().
    }
  }
  return out;
}

/**
 * Read agents without creating the directory, using the same validation
 * options as the `AgentLibrary` built in `createLibraries`.
 */
async function listAgentsReadOnly(
  dir: string,
  skillIds: string[],
): Promise<AgentDefinition[]> {
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: AgentDefinition[] = [];
  for (const file of files.filter((name) => LIBRARY_FILE_RE.test(name)).sort()) {
    try {
      const data: unknown = YAML.parse(await fs.readFile(path.join(dir, file), 'utf8'));
      const outcome = validateAgent(data, { skillIds });
      if (outcome.agent) out.push(outcome.agent);
    } catch {
      // Malformed library entries are skipped, matching AgentLibrary.list().
    }
  }
  return out;
}

type CurrentAsset =
  | { ok: true; revision: number; value: Record<string, unknown> }
  | { ok: false; missing: boolean; message: string };

function describeError(err: unknown): string {
  if (err instanceof AppError) {
    const issues = err.details?.errors;
    if (Array.isArray(issues) && issues.length > 0) {
      const messages = issues
        .map((issue) =>
          isRecord(issue) && typeof issue.message === 'string' ? issue.message : null,
        )
        .filter((message): message is string => Boolean(message));
      return messages.length > 0 ? `${err.message}: ${messages.join('; ')}` : err.message;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

async function createLibraries(options: {
  workspaceRoot: string;
  skillsDir?: string;
  agentsDir?: string;
}): Promise<AssetLibraries> {
  const skillsDir = options.skillsDir
    ? path.resolve(options.skillsDir)
    : path.join(options.workspaceRoot, 'skills');
  const agentsDir = options.agentsDir
    ? path.resolve(options.agentsDir)
    : path.join(options.workspaceRoot, 'agents');
  const skills = new SkillLibrary({ dir: skillsDir });
  const existingSkills = await listSkillsReadOnly(skillsDir);
  const skillIds = existingSkills.map((skill) => skill.id);
  const agents = new AgentLibrary({
    dir: agentsDir,
    skillIds: () => skillIds,
  });
  const existingAgents = await listAgentsReadOnly(agentsDir, skillIds);
  return { skills, agents, skillsDir, agentsDir, skillIds, existingSkills, existingAgents };
}

function assetFilePath(libraries: AssetLibraries, kind: AssetProposalKind, id: string): string {
  return path.join(kind === 'skills' ? libraries.skillsDir : libraries.agentsDir, `${id}.yaml`);
}

async function readCurrentAsset(
  libraries: AssetLibraries,
  kind: AssetProposalKind,
  id: string,
): Promise<CurrentAsset> {
  try {
    if (kind === 'skills') {
      const skill: Skill = await libraries.skills.get(id);
      return { ok: true, revision: skill.revision, value: skill as unknown as Record<string, unknown> };
    }
    const agent: AgentDefinition = await libraries.agents.get(id);
    return { ok: true, revision: agent.revision, value: agent as unknown as Record<string, unknown> };
  } catch (err) {
    const missing = err instanceof AppError && err.code === 'not_found';
    return { ok: false, missing, message: describeError(err) };
  }
}

interface ExistingNames {
  skills: Map<string, string>;
  agents: Map<string, string>;
}

interface ProposalValidation {
  errors: string[];
  /** Name the write path would store; kept so later items see earlier renames. */
  name?: string;
}

/**
 * Validate a proposal value with the same rules as the library write path
 * (`SkillLibrary.update` / `AgentLibrary.update`): schema, id pattern,
 * trimmed name/instructions non-empty, and name uniqueness excluding self.
 */
function validateProposalValue(
  libraries: AssetLibraries,
  proposal: AssetProposalEntry,
  names: ExistingNames,
): ProposalValidation {
  const candidate = trimNameInput({
    ...proposal.value,
    id: proposal.id,
    revision: proposal.revision + 1,
  });
  if (proposal.kind === 'skills') {
    const parsed = skillSchema.safeParse(candidate);
    if (!parsed.success) {
      return {
        errors: parsed.error.issues.map(
          (issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`,
        ),
      };
    }
    const skill = parsed.data;
    const errors: string[] = [];
    if (!matchesLibraryIdPattern(skill.id)) {
      errors.push('skill id must match ^[a-z0-9][a-z0-9-]*$');
    }
    if (!skill.name.trim()) errors.push('skill name must not be empty');
    if (!skill.instructions.trim()) errors.push('skill instructions must not be empty');
    const key = nameKey(skill.name);
    const clash = [...names.skills].some(([id, name]) => id !== skill.id && nameKey(name) === key);
    if (clash) errors.push(`skill name already exists: ${skill.name}`);
    return { errors, name: skill.name };
  }
  const outcome = validateAgent(candidate, { skillIds: libraries.skillIds });
  if (!outcome.agent) {
    return { errors: outcome.result.errors.map((issue) => issue.message) };
  }
  const agent = outcome.agent;
  const errors = outcome.result.errors.map((issue) => issue.message);
  if (!matchesLibraryIdPattern(agent.id)) {
    errors.push('agent id must match ^[a-z0-9][a-z0-9-]*$');
  }
  const key = nameKey(agent.name);
  const clash = [...names.agents].some(([id, name]) => id !== agent.id && nameKey(name) === key);
  if (clash) errors.push(`agent name already exists: ${agent.name}`);
  return { errors, name: agent.name };
}

interface PreparedRun {
  patchSource: string;
  workspaceRoot: string;
  package: AssetProposalPackage;
  libraries: AssetLibraries;
  byPropId: Map<string, AssetProposalEntry>;
  items: AssetProposalAnalysisItem[];
  notSelected: string[];
}

function normalizeSelection(
  propIds: string[] | undefined,
  pkg: AssetProposalPackage,
): Set<string> | null {
  // Only an omitted selection means "every proposal"; an explicit empty list
  // must never widen a run into a full apply.
  if (propIds === undefined) return null;
  const requested = propIds.map((id) => id.trim()).filter(Boolean);
  if (requested.length === 0) {
    throw badRequest('no proposal id selected; omit propIds to select every proposal');
  }
  const known = new Set(pkg.proposals.map((proposal) => proposal.prop_id));
  const unknown = [...new Set(requested.filter((id) => !known.has(id)))];
  if (unknown.length > 0) {
    throw badRequest(`unknown proposal id(s) in selection: ${unknown.join(', ')}`);
  }
  return new Set(requested);
}

async function prepareRun(options: AssetProposalApplyOptions): Promise<PreparedRun> {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const patchSource = path.resolve(options.patchSource);
  const libraries = await createLibraries({
    workspaceRoot,
    skillsDir: options.skillsDir,
    agentsDir: options.agentsDir,
  });
  const pkg = await loadAssetProposalPackage(patchSource);
  const selection = normalizeSelection(options.propIds, pkg);
  const byPropId = new Map<string, AssetProposalEntry>();
  const items: AssetProposalAnalysisItem[] = [];
  const notSelected: string[] = [];
  // Mirrors the write path's name registry and follows earlier applicable
  // selections so dry-run and apply agree on duplicate-name failures.
  const names: ExistingNames = {
    skills: new Map(libraries.existingSkills.map((skill) => [skill.id, skill.name])),
    agents: new Map(libraries.existingAgents.map((agent) => [agent.id, agent.name])),
  };

  for (const proposal of pkg.proposals) {
    byPropId.set(proposal.prop_id, proposal);
    const selected = selection === null || selection.has(proposal.prop_id);
    if (!selected) notSelected.push(proposal.prop_id);
    const reasons: string[] = [];
    const current = await readCurrentAsset(libraries, proposal.kind, proposal.id);
    let currentRevision: number | null = null;
    let revisionMatches = false;
    let changes: AssetProposalFieldChange[] = [];
    if (!current.ok) {
      if (current.missing) {
        reasons.push(
          `target asset not found in library: ${proposal.kind}/${proposal.id} (${assetFilePath(libraries, proposal.kind, proposal.id)})`,
        );
      } else {
        reasons.push(
          `target asset could not be read (${proposal.kind}/${proposal.id}): ${current.message}`,
        );
      }
    } else {
      currentRevision = current.revision;
      revisionMatches = current.revision === proposal.revision;
      if (!revisionMatches) {
        reasons.push(
          `revision conflict: library asset ${proposal.kind}/${proposal.id} is at revision ${current.revision}, proposal is based on revision ${proposal.revision} (a newer version already occupies the slot; refusing to overwrite)`,
        );
      }
      changes = diffAssetValues(current.value, normalizeProposalValue(proposal));
    }
    const validation = validateProposalValue(libraries, proposal, names);
    if (validation.errors.length > 0) {
      reasons.push(`proposal value is invalid: ${validation.errors.join('; ')}`);
    }
    const applicable =
      current.ok && revisionMatches && validation.errors.length === 0;
    if (selected && applicable && validation.name !== undefined) {
      if (proposal.kind === 'skills') names.skills.set(proposal.id, validation.name);
      else names.agents.set(proposal.id, validation.name);
    }

    items.push({
      prop_id: proposal.prop_id,
      kind: proposal.kind,
      id: proposal.id,
      action: proposal.action,
      selected,
      current_revision: currentRevision,
      base_revision: proposal.revision,
      revision_matches: revisionMatches,
      applicable,
      reasons,
      changes,
    });
  }

  return { patchSource, workspaceRoot, package: pkg, libraries, byPropId, items, notSelected };
}

/** Default action: compute the field-level preview without writing anything. */
export async function dryRunAssetProposals(
  options: AssetProposalApplyOptions,
): Promise<AssetProposalDryRunReport> {
  const prepared = await prepareRun(options);
  const applicableCount = prepared.items.filter((item) => item.applicable).length;
  return {
    mode: 'dry-run',
    patch_source: prepared.patchSource,
    workspace_root: prepared.workspaceRoot,
    proposals_total: prepared.items.length,
    applicable_count: applicableCount,
    not_applicable_count: prepared.items.length - applicableCount,
    not_selected: prepared.notSelected,
    items: prepared.items,
  };
}

/** Defense-in-depth: never let an identifier inject path syntax into a name. */
function sanitizeFileSegment(value: unknown): string {
  const cleaned = String(value)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || 'x';
}

function backupFileName(at: string, item: AssetProposalAnalysisItem): string {
  const stamp = at
    .replace(/[^0-9A-Za-z.-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = randomBytes(3).toString('hex');
  const propId = sanitizeFileSegment(item.prop_id);
  const kind = sanitizeFileSegment(item.kind);
  const id = sanitizeFileSegment(item.id);
  return `${stamp}-${propId}-${kind}-${id}-${suffix}.yaml`;
}

/**
 * Owner-triggered apply: writes only when the library revision equals the
 * proposal base revision, backs up every target before overwriting, reuses the
 * library `update()` validation/revision/atomic-write path, and appends one
 * JSONL record per applied proposal.
 */
export async function applyAssetProposals(
  options: AssetProposalApplyOptions,
): Promise<AssetProposalApplyReport> {
  const prepared = await prepareRun(options);
  const now = options.now ?? (() => new Date().toISOString());
  const layout = assetProposalPaths(prepared.workspaceRoot);
  const appliedLogPath = options.appliedLogPath
    ? path.resolve(options.appliedLogPath)
    : layout.appliedFile;
  const backupRoot = path.resolve(options.backupDir ?? layout.backupsDir);
  const appliedBy = options.appliedBy?.trim() || 'owner';

  const results: AssetProposalApplyItem[] = [];
  for (const item of prepared.items) {
    if (!item.selected) {
      results.push({ ...item, status: 'not_selected' });
      continue;
    }
    if (!item.applicable) {
      results.push({ ...item, status: 'rejected', error: item.reasons.join('; ') });
      continue;
    }
    const proposal = prepared.byPropId.get(item.prop_id);
    if (!proposal) {
      results.push({
        ...item,
        status: 'failed',
        error: `proposal ${item.prop_id} is missing from the package`,
      });
      continue;
    }
    const targetPath = assetFilePath(prepared.libraries, item.kind, item.id);
    const at = now();
    const backupPath = path.resolve(backupRoot, backupFileName(at, item));
    if (!isWithin(backupRoot, backupPath)) {
      results.push({
        ...item,
        status: 'failed',
        error: `backup path escapes the backup directory: ${backupPath}`,
      });
      continue;
    }
    try {
      await ensureDir(backupRoot);
      await fs.copyFile(targetPath, backupPath);
    } catch (err) {
      await fs.rm(backupPath, { force: true }).catch(() => undefined);
      results.push({
        ...item,
        status: 'failed',
        error: `backup failed (${targetPath} → ${backupPath}): ${describeError(err)}`,
      });
      continue;
    }

    let updatedRevision: number;
    try {
      const updated =
        item.kind === 'skills'
          ? await prepared.libraries.skills.update(item.id, proposal.value, item.base_revision)
          : await prepared.libraries.agents.update(item.id, proposal.value, item.base_revision);
      updatedRevision = updated.revision;
    } catch (err) {
      const conflict = err instanceof AppError && err.code === 'revision_conflict';
      // The write did not happen: drop the copy so backups/ has no orphan.
      await fs.rm(backupPath, { force: true }).catch(() => undefined);
      results.push({
        ...item,
        status: conflict ? 'rejected' : 'failed',
        error: describeError(err),
      });
      continue;
    }

    const record: AppliedProposalRecord = {
      prop_id: item.prop_id,
      kind: item.kind,
      id: item.id,
      from_revision: item.current_revision ?? item.base_revision,
      to_revision: updatedRevision,
      at,
      patch_source: prepared.patchSource,
      backup_path: backupPath,
      applied_by: appliedBy,
    };
    try {
      await appendLinesFsync(appliedLogPath, [JSON.stringify(record)]);
    } catch (err) {
      // Best-effort restore so a failed record does not leave a written asset.
      let restored = false;
      try {
        const backup = await fs.readFile(backupPath);
        await atomicWrite(targetPath, backup);
        restored = true;
      } catch {
        // The original log error is reported below.
      }
      // Only drop the backup once the target is back to its previous content.
      if (restored) await fs.rm(backupPath, { force: true }).catch(() => undefined);
      results.push({
        ...item,
        status: 'failed',
        error: `applied log write failed (${appliedLogPath}): ${describeError(err)}`,
      });
      continue;
    }

    results.push({
      ...item,
      status: 'applied',
      to_revision: updatedRevision,
      backup_path: backupPath,
      applied_at: at,
    });
  }

  return {
    mode: 'apply',
    patch_source: prepared.patchSource,
    workspace_root: prepared.workspaceRoot,
    applied_log: appliedLogPath,
    applied_count: results.filter((item) => item.status === 'applied').length,
    rejected_count: results.filter((item) => item.status === 'rejected').length,
    failed_count: results.filter((item) => item.status === 'failed').length,
    not_selected: prepared.notSelected,
    items: results,
  };
}
