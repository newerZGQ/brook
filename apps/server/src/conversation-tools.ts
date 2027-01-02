import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  conversationIdSchema,
  createProjectSchema,
  TRIGGER_ID_PATTERN,
  triggerActivityOrderSchema,
  triggerActivityViewSchema,
  triggerCreateSchema,
  triggerUpdateSchema,
  workflowVariantPatchSchema,
  type ConversationActionLogEntry,
  type ConversationRecommendation,
  type ConversationTarget,
  type ConversationTargetKind,
  type OwnerConfirmation,
  type ToolNeedsConfirmation,
  type TriggerActivityOrder,
  type TriggerActivityViewFilter,
  type TriggerDetailView,
  type VariantBaseStatus,
  type VariantUseEvent,
  type WorkflowVariant,
  type WorkflowVariantPatch,
  type WorkflowVariantSummary,
} from '@brook/contracts';
import {
  AppError,
  deriveOwnerPending,
  type ProjectSnapshot,
  type ProductService,
} from '@brook/core';
import {
  AGENT_SKILLS,
  agentSkillCatalog,
  agentSkillsDir,
} from './conversation-skills.js';
import {
  computeProjectMissingInputs,
  parseProjectStartRequest,
  projectStartIdempotencyKey,
  runProjectStart,
} from './conversation-start.js';
import {
  DESTRUCTIVE_CONVERSATION_TOOLS,
  actionArgsDigest,
  appendConversationAction,
  summarizeDestructiveToolCall,
  type ToolConfirmationHooks,
} from './conversation-actions.js';
import type {
  CreateVariantInput,
  SaveAsWorkflowResult,
  SaveVariantAsWorkflowInput,
  UpdateVariantInput,
} from './variants.js';

type JsonRecord = Record<string, unknown>;
type LibraryKind = 'skills' | 'agents' | 'workflows' | 'blueprints' | 'mcp-servers';
type ResourceKind = LibraryKind | 'projects';

export interface BrookToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonRecord;
}

export interface ToolExecutionContext {
  conversationId?: string;
  /** Turn that issued the call; recorded in the action log as `turn_id`. */
  turnId?: string;
}

export interface ConversationToolboxHooks {
  /**
   * Owner-side confirmations for destructive tools (D-2 F-2). Without them a
   * destructive call is refused: the model can never confirm its own call.
   */
  confirmations?: ToolConfirmationHooks;
  /** Current target plus whether the conversation metadata exists. */
  resolveTarget(
    conversationId: string,
  ): Promise<{ exists: boolean; target: ConversationTarget | null }>;
  /** Bind a target (same validation path as POST /api/conversations/:id/target). */
  bindTarget(
    conversationId: string,
    input: { kind: ConversationTargetKind; id: string; source: 'generated' | 'manual' },
  ): Promise<ConversationTarget>;
  /** Persist a structured recommendation (supersedes any open one). */
  submitRecommendation(
    conversationId: string,
    input: {
      candidates: Array<{ kind: ConversationTargetKind; id: string; reason: string }>;
      note?: string;
    },
  ): Promise<ConversationRecommendation>;
  /** FR-10: record a project created or started from this conversation. */
  recordProject?(conversationId: string, projectId: string): Promise<void>;
  /** Temporary workflow variant capabilities (injected VariantService). */
  variants?: {
    list(conversationId: string): Promise<WorkflowVariantSummary[]>;
    get(conversationId: string, variantId: string): Promise<WorkflowVariant>;
    create(conversationId: string, input: CreateVariantInput): Promise<WorkflowVariant>;
    update(
      conversationId: string,
      variantId: string,
      input: UpdateVariantInput,
    ): Promise<WorkflowVariant>;
    discard(conversationId: string, variantId: string): Promise<void>;
    saveAsWorkflow(
      conversationId: string,
      variantId: string,
      input: SaveVariantAsWorkflowInput,
    ): Promise<SaveAsWorkflowResult>;
    baseStatusOf(variant: WorkflowVariant): Promise<VariantBaseStatus>;
    appendUseEvent(event: VariantUseEvent): Promise<void>;
    listUseEvents(filter?: { baseId?: string; limit?: number }): Promise<VariantUseEvent[]>;
  };
}

const START_RECEIPT_TTL_MS = 10 * 60 * 1000;

const LIBRARY_KINDS: LibraryKind[] = [
  'skills',
  'agents',
  'workflows',
  'blueprints',
  'mcp-servers',
];
const RESOURCE_KINDS: ResourceKind[] = [...LIBRARY_KINDS, 'projects'];

const KIND_SCHEMA = {
  type: 'string',
  enum: LIBRARY_KINDS,
  description: 'Library resource kind.',
};

const RESOURCE_KIND_SCHEMA = {
  type: 'string',
  enum: RESOURCE_KINDS,
  description: 'Resource kind.',
};

const STRING = { type: 'string' };
const OPTIONAL_STRING = { type: 'string' };
const REVISION = {
  type: 'integer',
  minimum: 0,
  description: 'Revision returned by brook_get / brook_list.',
};
const VALUE = {
  type: 'object',
  description: 'The complete resource object (not a partial patch), including its schema, id and revision where applicable.',
  additionalProperties: true,
};

const TRIGGER_ID = {
  type: 'string',
  description: 'Trigger id (lowercase letters, digits and hyphens), as returned by brook_trigger_list / brook_trigger_get.',
};
const TRIGGER_REVISION = {
  type: 'integer',
  minimum: 1,
  description:
    'Trigger revision returned by brook_trigger_get / brook_trigger_list / brook_trigger_create.',
};
const TRIGGER_VALUE = {
  type: 'object',
  description:
    'The complete trigger request body, same shape as /api/triggers (not a partial patch). For create: { name, description?, kind, kind_config, target, enabled? }. For update: { name, description?, kind, kind_config, target } — enabled is not changed by update.',
  additionalProperties: true,
};

const EMPTY_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): JsonRecord {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export const BROOK_TOOL_DEFINITIONS: BrookToolDefinition[] = [
  {
    name: 'brook_overview',
    description:
      'List Brook library objects, projects, Triggers and available runtime ids in one compact overview. Start here when you do not know an id.',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'brook_list',
    description:
      'List summaries for a kind. Use brook_get to read one full object before editing it. Workflow/blueprint summaries include their validation state.',
    inputSchema: schema({ kind: RESOURCE_KIND_SCHEMA }, ['kind']),
  },
  {
    name: 'brook_get',
    description:
      'Read one full resource. Skill and Agent values are the object itself. Workflow and Blueprint return detail wrappers (workflow/blueprint plus resolved workflows and agents); use the wrapper’s workflow or blueprint field as the update value. Project returns the project, compiled workflow, agent state map (with each agent revision) and questions.',
    inputSchema: schema(
      {
        kind: RESOURCE_KIND_SCHEMA,
        id: { type: 'string', description: 'Resource id.' },
      },
      ['kind', 'id'],
    ),
  },
  {
    name: 'brook_validate',
    description:
      'Validate a complete Skill, Agent, Workflow or Blueprint draft using the same rules as the UI/API. Returns {valid, errors, warnings} and does not write anything.',
    inputSchema: schema({ kind: KIND_SCHEMA, value: VALUE }, ['kind', 'value']),
  },
  {
    name: 'brook_create',
    description:
      'Create a library resource from a complete value. The server generates an id when value.id is omitted. Returns the created object with its id/revision.',
    inputSchema: schema({ kind: KIND_SCHEMA, value: VALUE }, ['kind', 'value']),
  },
  {
    name: 'brook_update',
    description:
      'Replace a library resource. Pass the revision you read with brook_get: if someone changed the resource in the meantime the call fails with revision_conflict; read again instead of retrying blindly. For Workflow/Blueprint, value is the workflow/blueprint object (not the get wrapper).',
    inputSchema: schema(
      {
        kind: KIND_SCHEMA,
        id: STRING,
        revision: REVISION,
        value: VALUE,
      },
      ['kind', 'id', 'revision', 'value'],
    ),
  },
  {
    name: 'brook_duplicate',
    description:
      'Duplicate a library resource, optionally with a new unique name. Returns the new object; its id is generated by the server.',
    inputSchema: schema(
      {
        kind: KIND_SCHEMA,
        id: STRING,
        name: OPTIONAL_STRING,
      },
      ['kind', 'id'],
    ),
  },
  {
    name: 'brook_delete',
    description:
      'Delete a library resource. Referenced agents/workflows/skills/MCP servers may be protected by the service. The revision must be the one you read. Ask the owner before deleting. Projects cannot be deleted from a conversation: no permission; ask the owner to delete the project on the project page.',
    inputSchema: schema(
      { kind: KIND_SCHEMA, id: STRING, revision: REVISION },
      ['kind', 'id', 'revision'],
    ),
  },
  {
    name: 'brook_probe_mcp_server',
    description:
      'Validate an MCP server draft and connect once to list its tools without calling them or saving anything. A stdio command is executed on this host: ask the owner before probing a new command. Use this before selecting raw tool names in an Agent binding.',
    inputSchema: schema({ value: VALUE }, ['value']),
  },
  {
    name: 'brook_load_skill',
    description:
      'Load the complete instructions for one of Brook’s built-in operator skills. Call this before editing each resource type or operating a project.',
    inputSchema: schema(
      {
        id: {
          type: 'string',
          enum: AGENT_SKILLS.map((skill) => skill.id),
        },
      },
      ['id'],
    ),
  },
  {
    name: 'brook_agent_skills',
    description: 'List the built-in Brook operator skills and their descriptions.',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'brook_create_project',
    description:
      'Create a project from exactly one of workflowId, blueprintId or variantId. Creation snapshots the library (or the temporary variant); it does not start the project. A variant (from this conversation, based on the bound workflow) is validated by the same validator; its gate/pass/loop changes require confirmGateChange=true. Returns the project snapshot with its initial project revision.',
    inputSchema: schema(
      {
        name: STRING,
        workflowId: OPTIONAL_STRING,
        blueprintId: OPTIONAL_STRING,
        variantId: {
          type: 'string',
          description:
            'Create the project from a temporary workflow variant of THIS conversation instead of workflowId/blueprintId. The variant must be based on the conversation bound workflow.',
        },
        confirmGateChange: {
          type: 'boolean',
          description:
            "Required (true) when the variant's diff.gate_affected is true (it changes pass_method, coordinator.gate, coordinator.budget, loop, or ai.ask_user_level). Only pass it after explaining the gate impact to the owner and getting an explicit yes.",
        },
      },
      ['name'],
    ),
  },
  {
    name: 'brook_project_action',
    description:
      'Run one project owner action. For start, stop-loop, pause and resume, revision is project.revision from the project snapshot. For every agent action, revision is that agent’s revision from the agents map. Project actions: start, pause (interrupt every running agent immediately; the project enters the paused state), resume (continue paused agents in the same round; no-op when the project is not paused), stop-loop (requires segment). Agent actions: submit, approve, reject, retry (optional note), trigger-coordinator, stop-agent, cancel-waiting, answer-question (questionId + answer), accept-gate, reopen-gate, stop-gate. The three gate actions apply only to an agent blocked at the coordinator gate (phase awaiting_gate with a blocked reason): accept-gate lets it pass and unlocks downstream, reopen-gate grants one more return and asks the coordinator again, stop-gate fails it as aborted_by_owner. Retry restarts the named agent and all affected downstream agents. Pause and resume are idempotent and return the latest project status. Deleting a project is NOT permitted from a conversation: no permission, the owner deletes projects on the project page.',
    inputSchema: schema(
      {
        projectId: STRING,
        action: {
          type: 'string',
          enum: [
            'start',
            'pause',
            'resume',
            'submit',
            'approve',
            'reject',
            'retry',
            'trigger-coordinator',
            'stop-agent',
            'cancel-waiting',
            'answer-question',
            'stop-loop',
            'accept-gate',
            'reopen-gate',
            'stop-gate',
          ],
        },
        revision: REVISION,
        agentId: OPTIONAL_STRING,
        comment: OPTIONAL_STRING,
        note: OPTIONAL_STRING,
        questionId: OPTIONAL_STRING,
        answer: OPTIONAL_STRING,
        segment: OPTIONAL_STRING,
      },
      ['projectId', 'action', 'revision'],
    ),
  },
  {
    name: 'brook_comment',
    description:
      'Add a comment to a project agent (action=add, body), or set an existing comment open/resolved. Comments do not advance workflow state.',
    inputSchema: schema(
      {
        projectId: STRING,
        agentId: STRING,
        action: { type: 'string', enum: ['add', 'resolve', 'reopen'] },
        body: OPTIONAL_STRING,
        commentId: OPTIONAL_STRING,
      },
      ['projectId', 'agentId', 'action'],
    ),
  },
  {
    name: 'brook_file_list',
    description:
      'List a directory inside a project workspace through the same guarded path as the Files page. The path defaults to the workspace root.',
    inputSchema: schema(
      {
        projectId: STRING,
        path: { type: 'string', description: 'Workspace-relative directory. Omit for the root.' },
      },
      ['projectId'],
    ),
  },
  {
    name: 'brook_file_read',
    description:
      'Read a file inside a project workspace. Returns binary/tooLarge markers for non-text files. records/ is readable here but never writable.',
    inputSchema: schema({ projectId: STRING, path: STRING }, ['projectId', 'path']),
  },
  {
    name: 'brook_file_write',
    description:
      'Create or overwrite a file inside a project workspace. Directories are created as needed. This never advances workflow state and cannot write records/. Ask the owner before overwriting existing content.',
    inputSchema: schema(
      { projectId: STRING, path: STRING, content: STRING },
      ['projectId', 'path', 'content'],
    ),
  },
  {
    name: 'brook_workflow_candidates',
    description:
      'List Workflows and Blueprints that can be started from this conversation, with the server-side validation state and the entry agent’s required inputs (path, required flag, description). Read-only. Never infer validity or required inputs yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keywords matched against id, name and description.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum candidates to return. Default 10.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'brook_recommend_workflow',
    description:
      'Submit a structured recommendation for this conversation so the owner can accept or dismiss it. Pass only kind/id/reason per candidate: the server fills name, revision, validation and required entry inputs from the library. Rejects unknown or invalid targets. At most three candidates; the first one is your primary recommendation.',
    inputSchema: {
      type: 'object',
      properties: {
        candidates: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          description:
            'Up to 3 candidates: the first is the primary recommendation. Each gives only kind/id/reason; name, revision, validation and entry inputs are filled by the server.',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['workflow', 'blueprint'] },
              id: { type: 'string' },
              reason: {
                type: 'string',
                description:
                  '1–2 sentences explaining why this target fits the owner’s request.',
              },
            },
            required: ['kind', 'id', 'reason'],
            additionalProperties: false,
          },
        },
        note: {
          type: 'string',
          description: 'Optional short note (for example what is missing).',
        },
      },
      required: ['candidates'],
      additionalProperties: false,
    },
  },
  {
    name: 'brook_bind_target',
    description:
      'Bind this conversation to a Workflow or Blueprint (replacing the current target). Call it only after the owner explicitly confirmed the target. Validates that the target exists and is valid; records the binding and its history.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['workflow', 'blueprint'] },
        id: { type: 'string' },
        source: {
          type: 'string',
          enum: ['generated', 'manual'],
          description:
            'generated: you created or changed this Workflow/Blueprint in this turn; manual: the owner just wants a different target. Default generated.',
        },
      },
      required: ['kind', 'id'],
      additionalProperties: false,
    },
  },
  {
    name: 'brook_workflow_variant',
    description:
      'Create, update, read, list or discard a temporary workflow variant in THIS conversation. A variant is based on one concrete revision of a library workflow; it is NOT written to the library and creates no library revision. It supports adding/removing agents and edges, patching coordinator/loop/worker, and per-agent field overrides (inputs, outputs, pass_method, ai.prompt, ai.ask_user_level). The server validates with the same validator as the library and computes the diff; an invalid variant is rejected and nothing is saved. Use it only when the owner needs a change that is special for this one project; otherwise offer to save as a new workflow (brook_save_variant_as_workflow). Always report the server diff.summary to the owner.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'get', 'list', 'discard'] },
        variantId: { type: 'string' },
        baseWorkflowId: { type: 'string' },
        baseRevision: { type: 'integer' },
        patch: {
          type: 'object',
          properties: {
            add_agents: { type: 'array', items: { type: 'string' } },
            remove_agents: { type: 'array', items: { type: 'string' } },
            add_edges: {
              type: 'array',
              items: {
                type: 'object',
                properties: { from: { type: 'string' }, to: { type: 'string' } },
                required: ['from', 'to'],
              },
            },
            remove_edges: {
              type: 'array',
              items: {
                type: 'object',
                properties: { from: { type: 'string' }, to: { type: 'string' } },
                required: ['from', 'to'],
              },
            },
            coordinator: { type: 'object' },
            loop: { type: ['object', 'null'] },
            worker: { type: ['string', 'null'] },
            description: { type: 'string' },
            agent_overrides: { type: 'array', items: { type: 'object' } },
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'brook_save_variant_as_workflow',
    description:
      'Save a temporary workflow variant from THIS conversation as a new library workflow (revision 1). Creates a new library Agent (revision 1) for every overridden agent; the base workflow and its agents are never modified. Validates everything before writing and does nothing on failure. Idempotent: saving an already saved variant returns the existing workflow. This is an explicit owner action: call it only after the owner asked to keep this variant, or clicked Save as new workflow.',
    inputSchema: schema(
      {
        variantId: STRING,
        name: {
          type: 'string',
          description: 'New workflow name. Defaults to a free name derived from the base name.',
        },
        description: STRING,
      },
      ['variantId'],
    ),
  },
  {
    name: 'brook_variant_events',
    description:
      'List recent temporary-variant usage events (read-only) from the workspace event log: base workflow, revision, variant id, project id or saved workflow, gate_affected, summary. Use it to see whether the same kind of temporary change already happened twice (a sign that the change should be saved as a new workflow).',
    inputSchema: {
      type: 'object',
      properties: {
        baseWorkflowId: { type: 'string' },
        limit: {
          type: 'integer',
          description: '1..100, default 50',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'brook_project_start',
    description:
      'Create a project from a Workflow/Blueprint or a temporary variant of this conversation (snapshot), write the input files you pass, then start it — in one call. Or, with projectId, append inputs to an existing project and start it / retry its failed entry agent. Pre-checks run first and cause NO side effects when they fail. It never calls submit/approve/reject and never starts a project that is already running. Pass overwrite=true only when the owner explicitly agreed to overwrite an existing file in this turn.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        blueprintId: { type: 'string' },
        variantId: {
          type: 'string',
          description:
            'Create the project from a temporary workflow variant of THIS conversation instead of workflowId/blueprintId. The variant must be based on the conversation bound workflow. Pre-checks (required entry inputs, declared paths, runtime health) run on the variant-resolved definition.',
        },
        confirmGateChange: {
          type: 'boolean',
          description:
            "Required (true) when the variant's diff.gate_affected is true (it changes pass_method, coordinator.gate, coordinator.budget, loop, or ai.ask_user_level). Only pass it after explaining the gate impact to the owner and getting an explicit yes.",
        },
        projectId: { type: 'string' },
        name: { type: 'string', description: 'Project name. Required in create mode.' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
        params: {
          type: 'array',
          description:
            'Values for declared string_params. Merged into the parameter JSON file; other entries are preserved.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              name: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['path', 'name', 'value'],
            additionalProperties: false,
          },
        },
        mode: {
          type: 'string',
          enum: ['auto', 'start', 'retry'],
          description: 'Existing-project branch. Default auto.',
        },
        agentId: {
          type: 'string',
          description:
            'Retry target when the existing project has more than one failed entry agent.',
        },
        note: {
          type: 'string',
          description: 'Retry note passed to the target agent (retryAgent note).',
        },
        overwrite: {
          type: 'boolean',
          description:
            'Allow overwriting an existing file whose content differs. Default false.',
        },
        acceptUndeclaredPaths: {
          type: 'boolean',
          description:
            'Allow file paths that are neither declared by the target workflow/blueprint nor under inputs/. Only when the owner named the path. Default false.',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Stable key for one logical start request. Optional.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'brook_trigger_list',
    description:
      'List every Trigger in this workspace (same data as GET /api/triggers): id, name, kind, target, enabled, revision, next_fire_at, schedule summary and last activity. Read-only; use brook_trigger_get to read one Trigger in full before changing it.',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'brook_trigger_get',
    description:
      'Read one Trigger in this workspace, including its kind_config, target, enabled state, revision, next_fire_at and last activity. Use the returned revision for brook_trigger_update, brook_trigger_set_enabled, brook_trigger_run_now and brook_trigger_delete.',
    inputSchema: schema({ id: TRIGGER_ID }, ['id']),
  },
  {
    name: 'brook_trigger_create',
    description:
      'Create a Trigger in this workspace from the same request body as POST /api/triggers: { name, description?, kind, kind_config, target, enabled? }. Validation, target checks, id generation and next_fire_at are computed by ProductService exactly like the Triggers page. Returns the created Trigger with its id, revision and next_fire_at.',
    inputSchema: schema({ value: TRIGGER_VALUE }, ['value']),
  },
  {
    name: 'brook_trigger_update',
    description:
      'Replace a Trigger definition with the same request body as PUT /api/triggers/:id: { name, description?, kind, kind_config, target }. Pass the revision you read with brook_trigger_get: if the Trigger changed in the meantime the call fails with revision_conflict — read it again with brook_trigger_get and retry with the current revision instead of guessing. enabled is not changed here (use brook_trigger_set_enabled). Returns the updated Trigger with its new revision and next_fire_at.',
    inputSchema: schema(
      { id: TRIGGER_ID, revision: TRIGGER_REVISION, value: TRIGGER_VALUE },
      ['id', 'revision', 'value'],
    ),
  },
  {
    name: 'brook_trigger_delete',
    description:
      'Delete a Trigger in this workspace. The deletion cannot be undone: the Trigger will never fire again and its activity history is removed. This tool is destructive and is gated on the server: it never applies without an owner confirmation. A call without an approval for this exact id and revision changes nothing and returns { needs_confirmation: true, tool, summary, expires_at } — show that summary to the owner, ask them to approve it in Brook, and then call brook_trigger_delete again with the same arguments. One approval covers one call and expires. The revision must be the one you read with brook_trigger_get; a stale revision fails with revision_conflict (read the Trigger again).',
    inputSchema: schema({ id: TRIGGER_ID, revision: TRIGGER_REVISION }, ['id', 'revision']),
  },
  {
    name: 'brook_trigger_set_enabled',
    description:
      'Pause (enabled=false) or resume (enabled=true) a Trigger in this workspace, same effect as POST /api/triggers/:id/pause and /resume. A paused Trigger will not fire (schedule runs stop and next_fire_at is cleared) until it is enabled again; both directions take effect immediately and this tool has no built-in confirmation step (the call applies right away), so follow the core rule and ask the owner in the conversation before pausing. The revision must be the one you read with brook_trigger_get; a stale revision fails with revision_conflict (read the Trigger again). Returns the updated Trigger with its new revision and next_fire_at.',
    inputSchema: schema(
      {
        id: TRIGGER_ID,
        revision: TRIGGER_REVISION,
        enabled: {
          type: 'boolean',
          description: 'true to enable/resume the Trigger; false to pause/disable it.',
        },
      },
      ['id', 'revision', 'enabled'],
    ),
  },
  {
    name: 'brook_trigger_run_now',
    description:
      'Run a Trigger immediately outside its schedule or events, same path as POST /api/triggers/:id/run-now: creates and starts a project from the Trigger target. The enabled state and next_fire_at are unchanged. The revision must be the one you read with brook_trigger_get; a stale revision fails with revision_conflict (read the Trigger again). Returns { project_id, activity }.',
    inputSchema: schema({ id: TRIGGER_ID, revision: TRIGGER_REVISION }, ['id', 'revision']),
  },
  {
    name: 'brook_trigger_activity',
    description:
      'Read the activity log of one Trigger in this workspace (what ran, what was skipped and why), same filters as GET /api/triggers/:id/activity. view: all, created or not_run; order: desc (default) or asc; limit defaults to 50; offset defaults to 0.',
    inputSchema: schema(
      {
        id: TRIGGER_ID,
        view: { type: 'string', enum: ['all', 'created', 'not_run'] },
        order: { type: 'string', enum: ['asc', 'desc'] },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Maximum rows to return. Default 50.',
        },
        offset: { type: 'integer', minimum: 0, description: 'Rows to skip. Default 0.' },
      },
      ['id'],
    ),
  },
];

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArgs(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new AppError('bad_request', 'tool arguments must be an object');
  return value;
}

/** Error code recorded in the action log: the AppError code, else `tool_error`. */
function errorCode(error: unknown): string {
  return error instanceof AppError ? error.code : 'tool_error';
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

function requiredString(args: JsonRecord, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('bad_request', `${key} must be a non-empty string`);
  }
  return value;
}

function optionalString(args: JsonRecord, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new AppError('bad_request', `${key} must be a string when provided`);
  }
  return value;
}

function requiredInteger(args: JsonRecord, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new AppError('bad_request', `${key} must be a non-negative integer`);
  }
  return value;
}

function requiredObject(args: JsonRecord, key: string): JsonRecord {
  const value = args[key];
  if (!isRecord(value)) {
    throw new AppError('bad_request', `${key} must be an object`);
  }
  return value;
}

function requiredBoolean(args: JsonRecord, key: string): boolean {
  const value = args[key];
  if (typeof value !== 'boolean') {
    throw new AppError('bad_request', `${key} must be a boolean`);
  }
  return value;
}

function optionalBooleanArg(args: JsonRecord, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new AppError('bad_request', `${key} must be a boolean`);
  }
  return value;
}

function optionalInteger(args: JsonRecord, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new AppError('bad_request', `${key} must be an integer`);
  }
  return value;
}

function requiredTriggerId(args: JsonRecord): string {
  const id = requiredString(args, 'id');
  // Same guard as the /api/triggers/:id routes: ids outside the alphabet are
  // rejected before any service call or path is built.
  if (!TRIGGER_ID_PATTERN.test(id)) {
    throw new AppError('bad_request', 'invalid trigger id', undefined, 400);
  }
  return id;
}

function requireKind(args: JsonRecord, key: string, kinds: readonly string[]): string {
  const value = requiredString(args, key);
  if (!kinds.includes(value)) {
    throw new AppError('bad_request', `${key} must be one of: ${kinds.join(', ')}`);
  }
  return value;
}

function libraryKind(args: JsonRecord): LibraryKind {
  return requireKind(args, 'kind', LIBRARY_KINDS) as LibraryKind;
}

function resourceKind(args: JsonRecord): ResourceKind {
  return requireKind(args, 'kind', RESOURCE_KINDS) as ResourceKind;
}

function unwrapResourceValue(kind: LibraryKind, value: JsonRecord): JsonRecord {
  if (kind === 'workflows' && isRecord(value.workflow)) return value.workflow as JsonRecord;
  if (kind === 'blueprints' && isRecord(value.blueprint)) return value.blueprint as JsonRecord;
  return value;
}

async function projectView(service: ProductService, snapshot: ProjectSnapshot) {
  return {
    project: snapshot.project,
    status: snapshot.status,
    corrupt: snapshot.corrupt,
    workflow: snapshot.workflow,
    agents: snapshot.agents,
    loops: snapshot.loops,
    questions: snapshot.questions,
    pending: deriveOwnerPending(snapshot),
    missing_inputs: await computeProjectMissingInputs(service, snapshot),
  };
}

function projectActionView(snapshot: ProjectSnapshot) {
  return {
    project_id: snapshot.project.id,
    project_revision: snapshot.project.revision,
    status: snapshot.status,
    paused: snapshot.project.paused_at !== null,
    paused_at: snapshot.project.paused_at,
    agents: snapshot.agents,
    loops: snapshot.loops,
  };
}

export class ConversationToolbox {
  private readonly startReceipts = new Map<
    string,
    { at: number; expiresAt: number; result: unknown }
  >();
  private readonly startInFlight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly service: ProductService,
    private readonly appDataDir: string,
    private readonly logger?: (
      message: string,
      details?: Record<string, unknown>,
    ) => void,
    private readonly hooks?: ConversationToolboxHooks,
  ) {}

  definitions(): BrookToolDefinition[] {
    return BROOK_TOOL_DEFINITIONS;
  }

  async overview(): Promise<JsonRecord> {
    const [skills, agents, workflows, blueprints, projects, mcpServers, triggers] = await Promise.all([
      this.service.listSkills(),
      this.service.listAgents(),
      this.service.listWorkflows(),
      this.service.listBlueprints(),
      this.service.listProjects(),
      this.service.listMcpServers(),
      this.service.listTriggers(),
    ]);
    const config = this.service.getConfig();
    const runtimeInfos = await this.service.runtimeInfos();
    const runtimeDetails = runtimeInfos.map((info) => {
      const runtimeConfig = config.agentRuntimes[info.id];
      const options = isRecord(runtimeConfig?.options) ? runtimeConfig.options : {};
      return {
        id: info.id,
        adapter: info.adapter,
        registered: info.registered,
        ...(info.displayName ? { displayName: info.displayName } : {}),
        ...(info.capabilities ? { capabilities: info.capabilities } : {}),
        ...(info.health ? { health: info.health } : {}),
        ...(typeof options.defaultProvider === 'string'
          ? { defaultProvider: options.defaultProvider }
          : {}),
        ...(typeof options.defaultModel === 'string'
          ? { defaultModel: options.defaultModel }
          : {}),
      };
    });
    const workerPresets = await this.service.listWorkerPresets();
    const compact = <T extends { id: string; name: string; revision: number }>(item: T) => ({
      id: item.id,
      name: item.name,
      revision: item.revision,
    });
    return {
      runtimes: Object.keys(config.agentRuntimes),
      runtimeDetails,
      agentProfiles: this.service.profileInfos(),
      contextEnv: Object.keys(config.environment),
      workers: this.service.workers.list().map((worker) => ({
        name: worker.name,
        local: worker.local,
        online: worker.online,
        runtimes: worker.runtimes,
        concurrency: worker.concurrency,
        activeAttempts: worker.activeAttempts,
      })),
      workerPresets: workerPresets.map((preset) => preset.name),
      counts: {
        skills: skills.length,
        agents: agents.length,
        workflows: workflows.length,
        blueprints: blueprints.length,
        projects: projects.length,
        mcpServers: mcpServers.length,
        triggers: triggers.length,
      },
      skills: skills.map((skill) => ({ ...compact(skill), usedByAgents: skill.usedByAgents })),
      agents: agents.map((agent) => ({
        ...compact(agent),
        usedByWorkflows: agent.usedByWorkflows ?? 0,
        defaultAgent: agent.defaultAgent,
        valid: agent.validation.valid,
      })),
      workflows: workflows.map((workflow) => ({
        ...compact(workflow),
        valid: workflow.validation.valid,
        usedByBlueprints: workflow.usedByBlueprints,
      })),
      blueprints: blueprints.map((blueprint) => ({
        ...compact(blueprint),
        valid: blueprint.validation.valid,
      })),
      mcpServers: mcpServers.map((server) => ({
        id: server.id,
        name: server.name,
        revision: server.revision,
        transport: server.transport,
        usedByAgents: server.usedByAgents,
      })),
      triggers: triggers.map((trigger) => ({
        id: trigger.id,
        name: trigger.name,
        revision: trigger.revision,
        kind: trigger.kind,
        target: trigger.target,
        enabled: trigger.enabled,
        next_fire_at: trigger.next_fire_at,
      })),
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        status: project.status,
        revision: project.revision,
      })),
      agentSkills: agentSkillCatalog(),
    };
  }

  private async list(kind: ResourceKind): Promise<unknown> {
    switch (kind) {
      case 'skills':
        return this.service.listSkills();
      case 'agents':
        return this.service.listAgents();
      case 'workflows':
        return this.service.listWorkflows();
      case 'blueprints':
        return this.service.listBlueprints();
      case 'mcp-servers':
        return this.service.listMcpServers();
      case 'projects':
        return this.service.listProjects();
    }
  }

  private async get(kind: ResourceKind, id: string): Promise<unknown> {
    switch (kind) {
      case 'skills':
        return this.service.getSkill(id);
      case 'agents':
        return this.service.getAgent(id);
      case 'workflows':
        return this.service.getWorkflow(id);
      case 'blueprints':
        return this.service.getBlueprint(id);
      case 'mcp-servers':
        return this.service.getMcpServer(id);
      case 'projects':
        return projectView(this.service, this.service.getProjectSnapshot(id));
    }
  }

  private validate(kind: LibraryKind, value: JsonRecord): unknown {
    const unwrapped = unwrapResourceValue(kind, value);
    switch (kind) {
      case 'skills':
        return this.service.validateSkill(unwrapped);
      case 'agents':
        return this.service.validateAgent(unwrapped);
      case 'workflows':
        return this.service.validateWorkflow(unwrapped);
      case 'blueprints':
        return this.service.validateBlueprint(unwrapped);
      case 'mcp-servers':
        return this.service.validateMcpServer(unwrapped);
    }
  }

  private async create(kind: LibraryKind, value: JsonRecord): Promise<unknown> {
    const unwrapped = unwrapResourceValue(kind, value);
    switch (kind) {
      case 'skills':
        return this.service.createSkill(unwrapped);
      case 'agents':
        return this.service.createAgent(unwrapped);
      case 'workflows':
        return this.service.createWorkflow(unwrapped);
      case 'blueprints':
        return this.service.createBlueprint(unwrapped);
      case 'mcp-servers':
        return this.service.createMcpServer(unwrapped);
    }
  }

  private async update(
    kind: LibraryKind,
    id: string,
    revision: number,
    value: JsonRecord,
  ): Promise<unknown> {
    const unwrapped = unwrapResourceValue(kind, value);
    switch (kind) {
      case 'skills':
        return this.service.updateSkill(id, unwrapped, revision);
      case 'agents':
        return this.service.updateAgent(id, unwrapped, revision);
      case 'workflows':
        return this.service.updateWorkflow(id, unwrapped, revision);
      case 'blueprints':
        return this.service.updateBlueprint(id, unwrapped, revision);
      case 'mcp-servers':
        return this.service.updateMcpServer(id, unwrapped, revision);
    }
  }

  private async duplicate(kind: LibraryKind, id: string, name?: string): Promise<unknown> {
    switch (kind) {
      case 'skills':
        return this.service.duplicateSkill(id, undefined, name);
      case 'agents':
        return this.service.duplicateAgent(id, undefined, name);
      case 'workflows':
        return this.service.duplicateWorkflow(id, undefined, name);
      case 'blueprints':
        return this.service.duplicateBlueprint(id, undefined, name);
      case 'mcp-servers':
        return this.service.duplicateMcpServer(id, undefined, name);
    }
  }

  private async delete(kind: LibraryKind, id: string, revision: number): Promise<unknown> {
    switch (kind) {
      case 'skills':
        await this.service.deleteSkill(id, revision);
        return { deleted: true, kind, id };
      case 'agents':
        await this.service.deleteAgent(id, revision);
        return { deleted: true, kind, id };
      case 'workflows':
        await this.service.deleteWorkflow(id, revision);
        return { deleted: true, kind, id };
      case 'blueprints':
        await this.service.deleteBlueprint(id, revision);
        return { deleted: true, kind, id };
      case 'mcp-servers':
        await this.service.deleteMcpServer(id, revision);
        return { deleted: true, kind, id };
    }
  }

  /**
   * The single conversation tool entry point. Every call — success, error or
   * refusal — appends one line to `conversations/<id>/actions.jsonl`, and a
   * tool in `DESTRUCTIVE_CONVERSATION_TOOLS` only runs after the owner
   * approved this exact tool + arguments (see executeDestructive).
   */
  async execute(
    name: string,
    rawArgs: unknown,
    context: ToolExecutionContext = {},
  ): Promise<unknown> {
    const conversationId = context.conversationId;
    const digest = actionArgsDigest(rawArgs ?? {});
    const base = {
      at: new Date().toISOString(),
      tool: name,
      args_digest: digest,
      ...(context.turnId ? { turn_id: context.turnId } : {}),
    };

    let args: JsonRecord;
    try {
      args = asArgs(rawArgs ?? {});
    } catch (error) {
      await this.recordAction(
        conversationId,
        { ...base, decision: 'error', result_status: 'error', error_code: errorCode(error) },
        false,
      );
      throw error;
    }

    if (DESTRUCTIVE_CONVERSATION_TOOLS.has(name)) {
      return this.executeDestructive(name, args, context, base);
    }

    try {
      const result = await this.dispatch(name, args, context);
      await this.recordAction(
        conversationId,
        { ...base, decision: 'allowed', result_status: 'ok' },
        false,
      );
      return result;
    } catch (error) {
      await this.recordAction(
        conversationId,
        { ...base, decision: 'error', result_status: 'error', error_code: errorCode(error) },
        false,
      );
      throw error;
    }
  }

  /**
   * Destructive tools never run on the model's word: they need an owner
   * confirmation bound to this tool + arguments, spent once and expiring.
   * Without one the call changes nothing and returns a structured
   * `{ needs_confirmation: true, ... }` result for the owner to decide on.
   */
  private async executeDestructive(
    name: string,
    args: JsonRecord,
    context: ToolExecutionContext,
    base: Pick<ConversationActionLogEntry, 'at' | 'tool' | 'args_digest' | 'turn_id'>,
  ): Promise<unknown> {
    const conversationId = context.conversationId;
    const confirmations = this.hooks?.confirmations;
    const scoped =
      conversationId !== undefined && conversationIdSchema.safeParse(conversationId).success;
    if (!confirmations || !scoped) {
      // No conversation means no owner-side confirmation channel: fail closed.
      await this.recordAction(
        conversationId,
        {
          ...base,
          decision: 'denied',
          result_status: 'error',
          error_code: 'owner_confirmation_unavailable',
        },
        false,
      );
      throw new AppError(
        'business_precondition',
        `${name} needs the owner's confirmation and only runs inside a conversation turn`,
        { reason: 'owner_confirmation_required' },
        422,
      );
    }

    // Validate the arguments before opening (or spending) a confirmation, so an
    // invalid call fails as bad_request and never leaves the owner an
    // approvable confirmation for a call that could never succeed (CR-5).
    try {
      this.validateDestructiveArgs(name, args);
    } catch (error) {
      await this.recordAction(
        conversationId,
        { ...base, decision: 'error', result_status: 'error', error_code: errorCode(error) },
        false,
      );
      throw error;
    }

    const lookup = await confirmations.lookup(conversationId, name, base.args_digest);
    if (lookup.state === 'approved' && lookup.confirmation) {
      // The approval is spent before the side effect, and it is only spent
      // once: a concurrent or repeated call has no approval left.
      const consumed = await confirmations.consume(conversationId, lookup.confirmation.id);
      if (consumed) {
        // Fail closed: the allowed line is on disk before the action runs. It
        // is an intent line (`allowed`/`ok`); if the action then fails, a
        // correction line (`error`/`error`, same confirmation_id) is appended.
        // Readers must take the last line for a confirmation_id as the outcome.
        await this.recordAction(
          conversationId,
          {
            ...base,
            decision: 'allowed',
            result_status: 'ok',
            confirmation_id: consumed.id,
          },
          true,
        );
        try {
          return await this.dispatch(name, args, context);
        } catch (error) {
          await this.recordAction(
            conversationId,
            {
              ...base,
              decision: 'error',
              result_status: 'error',
              error_code: errorCode(error),
              confirmation_id: consumed.id,
            },
            false,
          );
          throw error;
        }
      }
    }

    if (lookup.state === 'rejected' && lookup.confirmation) {
      await this.recordAction(
        conversationId,
        {
          ...base,
          decision: 'denied',
          result_status: 'error',
          error_code: 'confirmation_rejected',
          confirmation_id: lookup.confirmation.id,
        },
        false,
      );
      throw new AppError(
        'business_precondition',
        `the owner rejected this ${name} call; do not repeat it unless the owner asks you to`,
        { reason: 'confirmation_rejected' },
        422,
      );
    }

    let request: OwnerConfirmation;
    try {
      request = await confirmations.request(conversationId, {
        tool: name,
        args_digest: base.args_digest,
        summary: summarizeDestructiveToolCall(name, args),
      });
    } catch (error) {
      // A missing conversation directory (the owner deleted the conversation
      // while this call was in flight) must not be recreated. Fail closed
      // without a side effect and without any file on disk (CR-3).
      await this.recordAction(
        conversationId,
        { ...base, decision: 'error', result_status: 'error', error_code: errorCode(error) },
        false,
      );
      if (isEnoent(error)) {
        throw new AppError(
          'not_found',
          `conversation not found: ${conversationId}`,
          { reason: 'conversation_not_found' },
          404,
        );
      }
      throw error;
    }
    await this.recordAction(
      conversationId,
      {
        ...base,
        decision: 'needs_confirmation',
        result_status: 'ok',
        confirmation_id: request.id,
      },
      true,
    );
    const result: ToolNeedsConfirmation = {
      needs_confirmation: true,
      tool: name,
      summary: request.summary,
      expires_at: request.expires_at,
      note: 'Nothing was changed. Ask the owner to approve this action in Brook, then repeat the same call with the same arguments; one approval covers one call and expires.',
    };
    return result;
  }

  /** Argument checks the destructive gate runs before creating a confirmation. */
  private validateDestructiveArgs(name: string, args: JsonRecord): void {
    if (name === 'brook_trigger_delete') {
      requiredTriggerId(args);
      requiredInteger(args, 'revision');
    }
  }

  /**
   * Append one line to the conversation action log. Losing an audit line never
   * drops a read-only result; a destructive path passes `required` so the call
   * fails closed before any side effect when the line cannot be persisted.
   */
  private async recordAction(
    conversationId: string | undefined,
    entry: ConversationActionLogEntry,
    required: boolean,
  ): Promise<void> {
    if (!conversationId || !conversationIdSchema.safeParse(conversationId).success) {
      if (required) {
        throw new AppError(
          'internal_error',
          'the action log needs a conversation context; nothing was executed',
          { reason: 'action_log_unavailable' },
          500,
        );
      }
      return;
    }
    try {
      await appendConversationAction(this.appDataDir, conversationId, entry);
    } catch (error) {
      this.logger?.(
        isEnoent(error)
          ? 'conversation action log skipped: conversation directory is missing'
          : 'conversation action log write failed',
        {
          conversationId,
          tool: entry.tool,
          error: String((error as Error).message ?? error),
        },
      );
      if (required) {
        throw new AppError(
          'internal_error',
          'the action log could not be written; nothing was executed',
          { reason: 'action_log_unavailable' },
          500,
        );
      }
    }
  }

  private async dispatch(
    name: string,
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    switch (name) {
      case 'brook_overview':
        return this.overview();
      case 'brook_list':
        return this.list(resourceKind(args));
      case 'brook_get': {
        const kind = resourceKind(args);
        return this.get(kind, requiredString(args, 'id'));
      }
      case 'brook_validate': {
        const kind = libraryKind(args);
        const value = requiredObject(args, 'value');
        return this.validate(kind, value);
      }
      case 'brook_create': {
        const kind = libraryKind(args);
        return this.create(kind, requiredObject(args, 'value'));
      }
      case 'brook_update': {
        const kind = libraryKind(args);
        return this.update(
          kind,
          requiredString(args, 'id'),
          requiredInteger(args, 'revision'),
          requiredObject(args, 'value'),
        );
      }
      case 'brook_duplicate': {
        const kind = libraryKind(args);
        return this.duplicate(
          kind,
          requiredString(args, 'id'),
          optionalString(args, 'name'),
        );
      }
      case 'brook_delete': {
        if (args.kind === 'projects') {
          throw new AppError(
            'business_precondition',
            'no permission to delete projects from a conversation; ask the owner to delete the project on the project page',
            { reason: 'project_delete_forbidden' },
            422,
          );
        }
        const kind = libraryKind(args);
        return this.delete(kind, requiredString(args, 'id'), requiredInteger(args, 'revision'));
      }
      case 'brook_agent_skills':
        return agentSkillCatalog();
      case 'brook_load_skill': {
        const id = requiredString(args, 'id');
        const known = AGENT_SKILLS.find((skill) => skill.id === id);
        if (!known) throw new AppError('not_found', `unknown operator skill: ${id}`, undefined, 404);
        const file = path.join(agentSkillsDir(this.appDataDir), `${id}.md`);
        return fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return `Operator skill file is missing on disk: ${file}`;
          }
          throw error;
        });
      }
      case 'brook_probe_mcp_server': {
        return this.service.probeMcpServer(requiredObject(args, 'value'));
      }
      case 'brook_create_project': {
        const workflowId = optionalString(args, 'workflowId');
        const blueprintId = optionalString(args, 'blueprintId');
        const variantId = optionalString(args, 'variantId');
        if (variantId) {
          if (workflowId || blueprintId) {
            throw new AppError(
              'bad_request',
              'provide exactly one of workflowId, blueprintId or variantId',
            );
          }
          return this.createProjectFromVariantTool(args, context, variantId);
        }
        const parsed = createProjectSchema.safeParse({
          name: requiredString(args, 'name'),
          ...(workflowId ? { workflowId } : {}),
          ...(blueprintId ? { blueprintId } : {}),
        });
        if (!parsed.success) {
          throw new AppError('bad_request', 'invalid project input', {
            errors: parsed.error.issues,
          });
        }
        await this.assertTargetForStart(
          context,
          parsed.data.workflowId
            ? { kind: 'workflow', id: parsed.data.workflowId }
            : parsed.data.blueprintId
              ? { kind: 'blueprint', id: parsed.data.blueprintId }
              : undefined,
        );
        const snapshot = await this.service.createProject(parsed.data);
        await this.recordProjectRef(context.conversationId, snapshot.project.id);
        return projectView(this.service, snapshot);
      }
      case 'brook_project_action':
        return this.projectAction(args, context);
      case 'brook_comment':
        return this.comment(args);
      case 'brook_file_list': {
        const projectId = requiredString(args, 'projectId');
        return this.service.getProjectFiles(projectId).list(optionalString(args, 'path') ?? '');
      }
      case 'brook_file_read': {
        const projectId = requiredString(args, 'projectId');
        return this.service
          .getProjectFiles(projectId)
          .read(requiredString(args, 'path'));
      }
      case 'brook_file_write': {
        const projectId = requiredString(args, 'projectId');
        const filePath = requiredString(args, 'path');
        const content = args.content;
        if (typeof content !== 'string') {
          throw new AppError('bad_request', 'content must be a string');
        }
        await this.service.getProjectFiles(projectId).writeText(filePath, content);
        return { written: true, projectId, path: filePath, bytes: Buffer.byteLength(content) };
      }
      case 'brook_workflow_candidates': {
        const query = optionalString(args, 'query');
        const rawLimit = args.limit;
        let limit: number | undefined;
        if (rawLimit !== undefined) {
          if (
            typeof rawLimit !== 'number' ||
            !Number.isInteger(rawLimit) ||
            rawLimit < 1 ||
            rawLimit > 20
          ) {
            throw new AppError('bad_request', 'limit must be an integer between 1 and 20');
          }
          limit = rawLimit;
        }
        return this.service.startCandidates({
          ...(query !== undefined ? { query } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
      }
      case 'brook_project_start':
        return this.projectStart(args, context);
      case 'brook_workflow_variant':
        return this.workflowVariantTool(args, context);
      case 'brook_save_variant_as_workflow':
        return this.saveVariantAsWorkflowTool(args, context);
      case 'brook_variant_events':
        return this.variantEventsTool(args);
      case 'brook_recommend_workflow':
        return this.recommendWorkflow(args, context);
      case 'brook_bind_target':
        return this.bindTarget(args, context);
      case 'brook_trigger_list':
        return this.triggerList();
      case 'brook_trigger_get':
        return this.service.getTrigger(requiredTriggerId(args));
      case 'brook_trigger_create':
        return this.createTrigger(requiredObject(args, 'value'));
      case 'brook_trigger_update':
        return this.updateTrigger(
          requiredTriggerId(args),
          requiredInteger(args, 'revision'),
          requiredObject(args, 'value'),
        );
      case 'brook_trigger_delete':
        return this.deleteTrigger(requiredTriggerId(args), requiredInteger(args, 'revision'));
      case 'brook_trigger_set_enabled':
        return this.setTriggerEnabled(
          requiredTriggerId(args),
          requiredInteger(args, 'revision'),
          requiredBoolean(args, 'enabled'),
        );
      case 'brook_trigger_run_now':
        return this.runTriggerNow(requiredTriggerId(args), requiredInteger(args, 'revision'));
      case 'brook_trigger_activity':
        return this.triggerActivity(args);
      default:
        throw new AppError('bad_request', `unknown Brook tool: ${name}`);
    }
  }

  private async triggerList(): Promise<unknown> {
    const triggers = await this.service.listTriggers();
    return { triggers, meta: this.service.triggerListMeta() };
  }

  private async createTrigger(value: JsonRecord): Promise<TriggerDetailView> {
    const parsed = triggerCreateSchema.safeParse(value);
    if (!parsed.success) {
      // Mirror the /api/triggers route error shape for the same schema.
      throw new AppError('bad_request', 'request validation failed', {
        issues: parsed.error.issues,
      });
    }
    return this.service.createTrigger(parsed.data);
  }

  private async updateTrigger(
    id: string,
    revision: number,
    value: JsonRecord,
  ): Promise<TriggerDetailView> {
    const parsed = triggerUpdateSchema.safeParse(value);
    if (!parsed.success) {
      throw new AppError('bad_request', 'request validation failed', {
        issues: parsed.error.issues,
      });
    }
    return this.withTriggerRevisionHint(() =>
      this.service.updateTrigger(id, parsed.data, revision),
    );
  }

  private async deleteTrigger(
    id: string,
    revision: number,
  ): Promise<{ deleted: true; id: string }> {
    await this.withTriggerRevisionHint(() => this.service.deleteTrigger(id, revision));
    return { deleted: true, id };
  }

  private async setTriggerEnabled(
    id: string,
    revision: number,
    enabled: boolean,
  ): Promise<TriggerDetailView> {
    return this.withTriggerRevisionHint(() =>
      this.service.setTriggerEnabled(id, enabled, revision),
    );
  }

  private async runTriggerNow(id: string, revision: number): Promise<unknown> {
    return this.withTriggerRevisionHint(() => this.service.runTriggerNow(id, revision));
  }

  private async triggerActivity(args: JsonRecord): Promise<unknown> {
    const id = requiredTriggerId(args);
    let view: TriggerActivityViewFilter | undefined;
    if (args.view !== undefined) {
      const parsed = triggerActivityViewSchema.safeParse(args.view);
      if (!parsed.success) {
        throw new AppError('bad_request', 'view must be one of all, created, not_run', undefined, 400);
      }
      view = parsed.data;
    }
    let order: TriggerActivityOrder | undefined;
    if (args.order !== undefined) {
      const parsed = triggerActivityOrderSchema.safeParse(args.order);
      if (!parsed.success) {
        throw new AppError('bad_request', 'order must be asc or desc', undefined, 400);
      }
      order = parsed.data;
    }
    const limit = optionalInteger(args, 'limit');
    const offset = optionalInteger(args, 'offset');
    return this.service.listTriggerActivity(id, {
      ...(view !== undefined ? { view } : {}),
      ...(order !== undefined ? { order } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
  }

  /**
   * ProductService raises the same revision_conflict as /api/triggers; add a
   * re-read hint for the conversation agent without changing the error code,
   * message, details or status.
   */
  private async withTriggerRevisionHint<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AppError && error.code === 'revision_conflict') {
        throw new AppError(
          error.code,
          error.message,
          {
            ...(error.details ?? {}),
            hint: 'The trigger changed since it was read. Call brook_trigger_get for the current revision and retry.',
          },
          error.httpStatus,
        );
      }
      throw error;
    }
  }

  private variantHooks(): NonNullable<ConversationToolboxHooks['variants']> {
    const variants = this.hooks?.variants;
    if (!variants) {
      throw new AppError(
        'internal_error',
        'conversation hooks are not configured for workflow variants',
        undefined,
        500,
      );
    }
    return variants;
  }

  /** Normalize VariantService 404s into the tool-layer 422 business_precondition shape. */
  private async callVariant<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (
        err instanceof AppError &&
        err.code === 'not_found' &&
        (err.details?.reason === 'variant_not_found' ||
          err.details?.reason === 'conversation_not_found')
      ) {
        throw new AppError(
          'business_precondition',
          err.message,
          { ...(err.details ?? {}), reason: 'variant_not_found' },
          422,
        );
      }
      throw err;
    }
  }

  private variantConversationId(context: ToolExecutionContext): string {
    const conversationId = context.conversationId;
    if (!conversationId) {
      throw new AppError(
        'business_precondition',
        'this action needs a conversation context for a workflow variant',
        { reason: 'variant_not_found' },
        422,
      );
    }
    return conversationId;
  }

  private parseVariantPatch(raw: unknown): WorkflowVariantPatch {
    const parsed = workflowVariantPatchSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      throw new AppError('bad_request', 'invalid variant patch', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  private async loadVariant(
    conversationId: string,
    variantId: string,
  ): Promise<WorkflowVariant> {
    const variants = this.variantHooks();
    return this.callVariant(() => variants.get(conversationId, variantId));
  }

  private async appendVariantProjectEvent(
    variant: WorkflowVariant,
    projectId: string,
  ): Promise<void> {
    const variants = this.hooks?.variants;
    if (!variants) return;
    try {
      await variants.appendUseEvent({
        schema: 'variant-event/v1',
        at: new Date().toISOString(),
        type: 'variant_project_created',
        base: variant.base,
        variant_id: variant.id,
        variant_sha256: variant.content_sha256,
        conversation_id: variant.conversation_id,
        project_id: projectId,
        gate_affected: variant.diff.gate_affected,
        summary: variant.diff.summary,
      });
    } catch (error) {
      this.logger?.('variant event append failed', {
        conversationId: variant.conversation_id,
        variantId: variant.id,
        error: String((error as Error).message ?? error),
      });
    }
  }

  private async workflowVariantTool(
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const action = requiredString(args, 'action');
    const conversationId = this.variantConversationId(context);
    const variants = this.variantHooks();
    const optionalVariantId = optionalString(args, 'variantId');
    switch (action) {
      case 'create': {
        if (optionalVariantId) {
          throw new AppError('bad_request', 'variantId is not allowed with action create');
        }
        const baseWorkflowId = requiredString(args, 'baseWorkflowId');
        const baseRevision = optionalInteger(args, 'baseRevision');
        const patch =
          args.patch !== undefined ? this.parseVariantPatch(args.patch) : undefined;
        const variant = await this.callVariant(() =>
          variants.create(conversationId, {
            baseWorkflowId,
            ...(baseRevision !== undefined ? { baseRevision } : {}),
            ...(patch ? { patch } : {}),
          }),
        );
        const base_status = await variants.baseStatusOf(variant);
        this.logger?.('variant create', { conversationId, variantId: variant.id, ok: true });
        return { variant, base_status };
      }
      case 'update': {
        if (!optionalVariantId) {
          throw new AppError('bad_request', 'update requires variantId');
        }
        if (args.patch === undefined) {
          throw new AppError('bad_request', 'update requires patch');
        }
        const patch = this.parseVariantPatch(args.patch);
        const variant = await this.callVariant(() =>
          variants.update(conversationId, optionalVariantId, { patch }),
        );
        const base_status = await variants.baseStatusOf(variant);
        this.logger?.('variant update', {
          conversationId,
          variantId: optionalVariantId,
          ok: true,
        });
        return { variant, base_status };
      }
      case 'get': {
        if (!optionalVariantId) {
          throw new AppError('bad_request', 'get requires variantId');
        }
        const variant = await this.loadVariant(conversationId, optionalVariantId);
        const base_status = await variants.baseStatusOf(variant);
        return { variant, base_status };
      }
      case 'list': {
        const list = await this.callVariant(() => variants.list(conversationId));
        return { variants: list };
      }
      case 'discard': {
        if (!optionalVariantId) {
          throw new AppError('bad_request', 'discard requires variantId');
        }
        await this.callVariant(() => variants.discard(conversationId, optionalVariantId));
        this.logger?.('variant discard', {
          conversationId,
          variantId: optionalVariantId,
          ok: true,
        });
        return { deleted: true, variant_id: optionalVariantId };
      }
      default:
        throw new AppError(
          'bad_request',
          'action must be one of create, update, get, list, discard',
        );
    }
  }

  private async saveVariantAsWorkflowTool(
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const variantId = requiredString(args, 'variantId');
    const conversationId = this.variantConversationId(context);
    const variants = this.variantHooks();
    const name = optionalString(args, 'name');
    const description = optionalString(args, 'description');
    const result = await this.callVariant(() =>
      variants.saveAsWorkflow(conversationId, variantId, {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
      }),
    );
    this.logger?.('variant save', { conversationId, variantId, ok: true });
    return result;
  }

  private async variantEventsTool(args: JsonRecord): Promise<unknown> {
    const variants = this.variantHooks();
    const baseWorkflowId = optionalString(args, 'baseWorkflowId');
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 100
      ) {
        throw new AppError('bad_request', 'limit must be an integer between 1 and 100');
      }
      limit = args.limit;
    }
    const events = await variants.listUseEvents({
      ...(baseWorkflowId ? { baseId: baseWorkflowId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return { events };
  }

  private async createProjectFromVariantTool(
    args: JsonRecord,
    context: ToolExecutionContext,
    variantId: string,
  ): Promise<unknown> {
    const conversationId = this.variantConversationId(context);
    const confirmGateChange = optionalBooleanArg(args, 'confirmGateChange') === true;
    const variant = await this.loadVariant(conversationId, variantId);
    await this.assertTargetForStart(context, { kind: 'workflow', id: variant.base.id });
    if (variant.diff.gate_affected && !confirmGateChange) {
      throw new AppError(
        'business_precondition',
        'this variant changes gate / pass / loop semantics; explain the impact to the owner and confirm first',
        { reason: 'variant_gate_change_unconfirmed', gate_affected: true, diff: variant.diff },
        422,
      );
    }
    const name = requiredString(args, 'name');
    const snapshot = await this.service.createProjectFromVariant({
      name,
      variant: {
        base: variant.base,
        base_definition: variant.base_definition,
        base_agents: variant.base_agents,
        definition: variant.definition,
        agent_overrides: variant.agent_overrides,
        conversation_id: variant.conversation_id,
        variant_id: variant.id,
        diff: variant.diff,
        validation: variant.validation,
        owner_confirmed: confirmGateChange,
        created_at: variant.created_at,
      },
    });
    await this.recordProjectRef(context.conversationId, snapshot.project.id);
    await this.appendVariantProjectEvent(variant, snapshot.project.id);
    return projectView(this.service, snapshot);
  }

  private async projectStart(
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const request = parseProjectStartRequest(args);
    let variant: WorkflowVariant | undefined;
    if (request.variantId) {
      const conversationId = this.variantConversationId(context);
      variant = await this.loadVariant(conversationId, request.variantId);
      request.variantSha256 = variant.content_sha256;
    }
    const requestedTarget = variant
      ? { kind: 'workflow' as const, id: variant.base.id }
      : request.workflowId
        ? { kind: 'workflow' as const, id: request.workflowId }
        : request.blueprintId
          ? { kind: 'blueprint' as const, id: request.blueprintId }
          : undefined;
    await this.assertTargetForStart(context, requestedTarget);
    const key = projectStartIdempotencyKey(request);
    const conversationId = context.conversationId;
    if (!conversationId) {
      // Without a conversation scope, do not share receipts across callers.
      return runProjectStart(this.service, request);
    }
    const mapKey = `${conversationId}\u0000${key}`;
    const now = Date.now();
    for (const [entryKey, receipt] of this.startReceipts) {
      if (receipt.expiresAt <= now) this.startReceipts.delete(entryKey);
    }
    const receipt = this.startReceipts.get(mapKey);
    if (receipt) {
      this.logger?.('project start replayed from receipt', { key, conversationId });
      return receipt.result;
    }
    const inFlight = this.startInFlight.get(mapKey);
    if (inFlight) {
      this.logger?.('project start coalesced', { key, conversationId });
      return inFlight;
    }
    const task = Promise.resolve()
      .then(() => runProjectStart(this.service, request, variant ? { variant } : {}))
      .then(
        async (result) => {
          this.startReceipts.set(mapKey, {
            at: Date.now(),
            expiresAt: Date.now() + START_RECEIPT_TTL_MS,
            result,
          });
          const projectId = (result as { project_id?: unknown } | undefined)?.project_id;
          if (typeof projectId === 'string') {
            await this.recordProjectRef(conversationId, projectId);
            if (variant) await this.appendVariantProjectEvent(variant, projectId);
          }
          return result;
        },
        (error: unknown) => {
          this.logger?.('project start failed', {
            conversationId,
            tool: 'brook_project_start',
            reason:
              error instanceof AppError
                ? (error.details?.reason ?? error.code)
                : 'internal_error',
            ...(error instanceof AppError && typeof error.details?.project_id === 'string'
              ? { projectId: error.details.project_id }
              : {}),
          });
          throw error;
        },
      );
    this.startInFlight.set(mapKey, task);
    void task
      .finally(() => {
        if (this.startInFlight.get(mapKey) === task) this.startInFlight.delete(mapKey);
      })
      .catch(() => undefined);
    return task;
  }

  /**
   * Enforce that conversation-scoped project creation / start uses the bound
   * target. No conversation id (or a conversation whose metadata does not
   * exist) keeps the previous behavior; corrupt metadata fails closed.
   */
  private async assertTargetForStart(
    context: ToolExecutionContext,
    requested: { kind: 'workflow' | 'blueprint'; id: string } | undefined,
  ): Promise<void> {
    if (!requested) return;
    const conversationId = context.conversationId;
    if (!conversationId || !this.hooks) return;
    const resolved = await this.hooks.resolveTarget(conversationId);
    if (!resolved.exists) {
      this.logger?.('conversation metadata missing for target check', { conversationId });
      return;
    }
    const target = resolved.target;
    if (!target) {
      throw new AppError(
        'business_precondition',
        'no Workflow or Blueprint is bound to this conversation; recommend or bind one first (brook_bind_target)',
        { reason: 'target_unbound', conversationId },
        422,
      );
    }
    if (target.kind !== requested.kind || target.id !== requested.id) {
      throw new AppError(
        'business_precondition',
        `this conversation is bound to ${target.kind} "${target.id}"; ask the owner to confirm a different target and call brook_bind_target first`,
        {
          reason: 'target_mismatch',
          bound: { kind: target.kind, id: target.id },
          requested,
        },
        422,
      );
    }
    const resolvedTarget = await this.service.startCandidates({
      targets: [{ kind: target.kind, id: target.id }],
      limit: 1,
    });
    const candidate = resolvedTarget.candidates[0];
    if (!candidate) {
      throw new AppError(
        'business_precondition',
        `the bound ${target.kind} "${target.id}" is no longer available; ask the owner to pick another target`,
        {
          reason: 'target_unavailable',
          bound: { kind: target.kind, id: target.id },
          detail: 'not_found',
        },
        422,
      );
    }
    if (!candidate.valid) {
      throw new AppError(
        'business_precondition',
        `the bound ${target.kind} "${target.id}" is no longer valid; ask the owner to fix it or pick another target`,
        {
          reason: 'target_unavailable',
          bound: { kind: target.kind, id: target.id },
          validation: candidate.validation,
        },
        422,
      );
    }
  }

  private async recordProjectRef(
    conversationId: string | undefined,
    projectId: string | undefined,
  ): Promise<void> {
    if (!conversationId || !projectId || !this.hooks?.recordProject) return;
    try {
      await this.hooks.recordProject(conversationId, projectId);
    } catch (error) {
      this.logger?.('failed to record conversation project reference', {
        conversationId,
        projectId,
        error: String((error as Error).message ?? error),
      });
    }
  }

  private async recommendWorkflow(
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const conversationId = context.conversationId;
    if (!conversationId) {
      throw new AppError(
        'business_precondition',
        'brook_recommend_workflow needs a conversation context',
        { reason: 'no_conversation' },
        422,
      );
    }
    if (!this.hooks) {
      throw new AppError(
        'internal_error',
        'conversation hooks are not configured for recommendations',
        undefined,
        500,
      );
    }
    const raw = args.candidates;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 3) {
      throw new AppError('bad_request', 'candidates must contain 1 to 3 items');
    }
    const candidates: Array<{ kind: ConversationTargetKind; id: string; reason: string }> = [];
    for (const item of raw) {
      if (!isRecord(item)) {
        throw new AppError('bad_request', 'each candidate must be an object');
      }
      const kind = item.kind;
      if (kind !== 'workflow' && kind !== 'blueprint') {
        throw new AppError('bad_request', 'candidate kind must be workflow or blueprint');
      }
      const id = optionalString(item as JsonRecord, 'id');
      const reason = optionalString(item as JsonRecord, 'reason');
      if (!id) throw new AppError('bad_request', 'candidate id is required');
      if (!reason) throw new AppError('bad_request', 'candidate reason is required');
      candidates.push({ kind, id, reason });
    }
    const note = optionalString(args, 'note');
    const recommendation = await this.hooks.submitRecommendation(conversationId, {
      candidates,
      ...(note !== undefined ? { note } : {}),
    });
    return { recommendation };
  }

  private async bindTarget(
    args: JsonRecord,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const conversationId = context.conversationId;
    if (!conversationId) {
      throw new AppError(
        'business_precondition',
        'brook_bind_target needs a conversation context',
        { reason: 'no_conversation' },
        422,
      );
    }
    if (!this.hooks) {
      throw new AppError(
        'internal_error',
        'conversation hooks are not configured for target binding',
        undefined,
        500,
      );
    }
    const kind = args.kind;
    if (kind !== 'workflow' && kind !== 'blueprint') {
      throw new AppError('bad_request', 'kind must be workflow or blueprint');
    }
    const id = requiredString(args, 'id');
    const rawSource = args.source;
    if (rawSource !== undefined && rawSource !== 'generated' && rawSource !== 'manual') {
      throw new AppError('bad_request', 'source must be generated or manual');
    }
    const source = rawSource === 'manual' ? 'manual' : 'generated';
    const before = await this.hooks.resolveTarget(conversationId);
    if (!before.exists) {
      throw new AppError('not_found', `conversation not found: ${conversationId}`, undefined, 404);
    }
    const target = await this.hooks.bindTarget(conversationId, { kind, id, source });
    const changed =
      !before.target ||
      before.target.kind !== target.kind ||
      before.target.id !== target.id ||
      before.target.revision !== target.revision;
    return { target, changed };
  }

  /**
   * A conversation may operate a project only when the project exists and is
   * readable and the conversation itself still exists. Brook is a single-owner
   * local instance and `project_id` is context, not a permission scope, so any
   * loaded project is accessible; a missing or corrupt project fails loudly.
   */
  private async assertProjectAccess(
    projectId: string,
    context: ToolExecutionContext,
  ): Promise<void> {
    if (context.conversationId && this.hooks) {
      const resolved = await this.hooks.resolveTarget(context.conversationId);
      if (!resolved.exists) {
        // Same convention as the target check: a conversation whose metadata
        // does not exist keeps the previous behavior; corrupt metadata throws
        // from resolveTarget and fails closed.
        this.logger?.('conversation metadata missing for project access check', {
          conversationId: context.conversationId,
          projectId,
        });
      }
    }
    const projects = await this.service.listProjects();
    const project = projects.find((candidate) => candidate.id === projectId);
    if (!project) {
      throw new AppError('not_found', `project not found: ${projectId}`, {
        reason: 'project_not_found',
        projectId,
      }, 404);
    }
    if (project.corrupt) {
      throw new AppError(
        'state_conflict',
        `project ${projectId} is read-only: its workflow copy is corrupt`,
        { reason: 'project_corrupt', projectId },
        409,
      );
    }
  }

  private async projectAction(
    args: JsonRecord,
    context: ToolExecutionContext = {},
  ): Promise<unknown> {
    const projectId = requiredString(args, 'projectId');
    const action = requiredString(args, 'action');
    const revision = requiredInteger(args, 'revision');
    const agentId = optionalString(args, 'agentId');
    const comment = optionalString(args, 'comment');
    const note = optionalString(args, 'note');
    const segment = optionalString(args, 'segment');

    const requireAgent = (): string => {
      if (!agentId) throw new AppError('bad_request', `${action} requires agentId`);
      return agentId;
    };

    let snapshot: ProjectSnapshot;
    switch (action) {
      case 'start':
        await this.assertProjectAccess(projectId, context);
        snapshot = await this.service.startProject(projectId, revision);
        break;
      case 'pause':
        await this.assertProjectAccess(projectId, context);
        snapshot = await this.service.pauseProject(projectId, revision);
        break;
      case 'resume':
        await this.assertProjectAccess(projectId, context);
        snapshot = await this.service.resumeProject(projectId, revision);
        break;
      case 'submit':
        snapshot = await this.service.submitAgent(projectId, requireAgent(), revision);
        break;
      case 'approve':
        snapshot = await this.service.approveAgent(projectId, requireAgent(), revision, comment);
        break;
      case 'reject':
        snapshot = await this.service.rejectAgent(projectId, requireAgent(), revision, comment);
        break;
      case 'retry':
        snapshot = await this.service.retryAgent(projectId, requireAgent(), revision, note);
        break;
      case 'trigger-coordinator':
        snapshot = await this.service.triggerCoordinator(projectId, requireAgent(), revision);
        break;
      case 'stop-agent':
        snapshot = await this.service.stopAgent(projectId, requireAgent(), revision);
        break;
      case 'accept-gate':
        snapshot = await this.service.acceptGate(projectId, requireAgent(), revision);
        break;
      case 'reopen-gate':
        snapshot = await this.service.reopenGate(projectId, requireAgent(), revision);
        break;
      case 'stop-gate':
        snapshot = await this.service.stopGate(projectId, requireAgent(), revision);
        break;
      case 'cancel-waiting':
        snapshot = await this.service.cancelWaiting(projectId, requireAgent(), revision);
        break;
      case 'answer-question': {
        const questionId = requiredString(args, 'questionId');
        const answer = requiredString(args, 'answer');
        snapshot = await this.service.answerQuestion(
          projectId,
          requireAgent(),
          questionId,
          revision,
          answer,
        );
        break;
      }
      case 'stop-loop':
        if (!segment) throw new AppError('bad_request', 'stop-loop requires segment');
        snapshot = await this.service.stopLoop(projectId, segment, revision);
        break;
      default:
        throw new AppError('bad_request', `unknown project action: ${action}`);
    }
    return projectActionView(snapshot);
  }

  private async comment(args: JsonRecord): Promise<unknown> {
    const projectId = requiredString(args, 'projectId');
    const agentId = requiredString(args, 'agentId');
    const action = requiredString(args, 'action');
    switch (action) {
      case 'add':
        return {
          comment: await this.service.addComment(
            projectId,
            agentId,
            requiredString(args, 'body'),
          ),
        };
      case 'resolve':
      case 'reopen': {
        const commentId = requiredString(args, 'commentId');
        return {
          comment: await this.service.setCommentStatus(
            projectId,
            agentId,
            commentId,
            action === 'resolve' ? 'resolved' : 'open',
          ),
        };
      }
      default:
        throw new AppError('bad_request', 'comment action must be add, resolve or reopen');
    }
  }
}
