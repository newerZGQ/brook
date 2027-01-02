import { timingSafeEqual } from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import {
  AGENT_PROTOCOL_VERSION,
  WorkerToolError,
} from '@brook/agent-runtime';
import {
  actionBodySchema,
  aiSettingsUpdateSchema,
  agentSettingsUpdateSchema,
  assistantSettingsUpdateSchema,
  componentListQuerySchema,
  componentTypeSchema,
  COMPONENT_TYPES,
  contextUpdateSchema,
  createWorkspaceBodySchema,
  environmentSettingsUpdateSchema,
  answerQuestionBodySchema,
  approveBodySchema,
  commentBodySchema,
  createConversationBodySchema,
  createFileBodySchema,
  createProjectSchema,
  coordinatorDecisionSchema,
  decideOwnerConfirmationBodySchema,
  deleteProjectBodySchema,
  sendConversationMessageBodySchema,
  setConversationTargetBodySchema,
  setCurrentWorkspaceBodySchema,
  rejectBodySchema,
  retryBodySchema,
  saveVariantAsWorkflowBodySchema,
  updateCommentBodySchema,
  updateAppDataLocationSchema,
  writeFileBodySchema,
  triggerCreateSchema,
  triggerPreviewRequestSchema,
  triggerUpdateSchema,
  triggerActivityViewSchema,
  triggerActivityOrderSchema,
  type SseEvent,
  type ProjectVariantBaseStatusMap,
} from '@brook/contracts';
import {
  AppError,
  TRIGGER_ID_PATTERN,
  appDataLocationInfo,
  listTransfer,
  readTransfer,
  readAppDataLocationState,
  safeResolve,
  updateAppDataLocation,
  writeTransfer,
  type AppDataLocationState,
  type ProductService,
  type ProjectSnapshot,
} from '@brook/core';
import { SseHub, type SseScope } from './sse.js';
import { buildAgentDetail } from './agent-detail.js';
import { buildAgentSettings, updateAgentSettings } from './agent-settings.js';
import { buildContext, updateContext } from './context-settings.js';
import { buildEnvironment, updateEnvironment } from './environment-settings.js';
import {
  buildNotificationSettings,
  parseNotificationDeliveriesLimit,
  sendNotificationChannelTest,
  updateNotificationSettings,
} from './notification-settings.js';
import { listAgentModels } from './agent-models.js';
import { getComponent, listComponents } from './components.js';
import type { ConversationManager } from './conversations.js';
import {
  createLegacyWorkspaceDirectory,
  type WorkspaceDirectory,
  type WorkspaceRuntimeRef,
} from './workspace-manager.js';

declare module 'fastify' {
  interface FastifyRequest {
    brookWorkspace?: WorkspaceRuntimeRef;
  }
}

export interface BuildAppOptions {
  /** Deployment workspace directory (multi-workspace coordinator). */
  workspaceManager?: WorkspaceDirectory;
  /** Legacy single-workspace embedding. Required when `workspaceManager` is absent. */
  service?: ProductService;
  conversations?: ConversationManager;
  hub: SseHub;
  webDist?: string | null;
  logger?: boolean;
  bodyLimit?: number;
  appDataLocation?: AppDataLocationState;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

function parseIfMatch(req: FastifyRequest): number {
  const raw = req.headers['if-match'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) {
    throw new AppError('bad_request', 'If-Match header is required for this action', undefined, 400);
  }
  const stripped = value.trim().replace(/^W\//, '').replace(/^"|"$/g, '');
  if (!/^\d+$/.test(stripped)) {
    throw new AppError('bad_request', 'If-Match must be a numeric revision', undefined, 400);
  }
  return Number(stripped);
}

function workerRegistrationId(req: FastifyRequest): string | undefined {
  const header = req.headers['x-brook-worker-id'];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  if (typeof fromHeader === 'string' && fromHeader.trim()) return fromHeader.trim();
  const query = req.query as { workerId?: unknown } | undefined;
  return typeof query?.workerId === 'string' && query.workerId.trim()
    ? query.workerId.trim()
    : undefined;
}

function projectResponse(snapshot: ProjectSnapshot) {
  return {
    project: snapshot.project,
    workflow: snapshot.workflow,
    agents: snapshot.agents,
    loops: snapshot.loops,
    comments: snapshot.comments,
    questions: snapshot.questions,
    ownerRequests: snapshot.ownerRequests,
    inbox: snapshot.inbox,
    status: snapshot.status,
    corrupt: snapshot.corrupt,
  };
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function buildApp(options: BuildAppOptions): Promise<{
  app: FastifyInstance;
  hub: SseHub;
}> {
  const hub = options.hub;
  const directory: WorkspaceDirectory =
    options.workspaceManager ??
    createLegacyWorkspaceDirectory({
      service: options.service as ProductService,
      conversations: options.conversations as ConversationManager,
    });
  const initialRuntime = await directory.current();
  const deploymentDir = initialRuntime.service.systemInfo().appDataDir;
  const locationState =
    options.appDataLocation ?? (await readAppDataLocationState(deploymentDir, deploymentDir));
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimit ?? 32 * 1024 * 1024,
  });

  app.decorateRequest('brookWorkspace', undefined);

  /** The workspace runtime bound to this request by the preHandler hook. */
  const rt = (req: FastifyRequest): WorkspaceRuntimeRef => {
    const workspace = req.brookWorkspace;
    if (!workspace) {
      throw new AppError('internal_error', 'request workspace context is missing', undefined, 500);
    }
    return workspace;
  };

  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin) {
      let originUrl: URL | undefined;
      try {
        originUrl = new URL(origin);
      } catch {
        originUrl = undefined;
      }
      const hostname = originUrl?.hostname ?? '';
      const local =
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '[::1]';
      // A host port mapping or reverse proxy may expose the app under a
      // non-loopback authority. Same-origin browser requests are still safe:
      // the browser-visible Host must match the Origin exactly. Cross-origin
      // requests from other hosts remain rejected.
      const sameOrigin =
        originUrl !== undefined &&
        typeof req.headers.host === 'string' &&
        originUrl.host === req.headers.host;
      if (!originUrl || (!local && !sameOrigin)) {
        reply.code(403).send({
          error: {
            code: 'bad_request',
            message: 'cross-origin requests from non-local or mismatched origins are not allowed',
          },
        });
        return;
      }
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        reply.code(415).send({
          error: { code: 'bad_request', message: 'Content-Type must be application/json' },
        });
      }
    }
  });

  // Bind every data API request to the server-held current workspace. Workspace
  // ids are never read from the request: extra `workspaceId` / `workspace`
  // fields or an `X-Brook-Workspace` header are ignored and audited only.
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.url.startsWith('/api/deployment') || req.url.startsWith('/api/health')) return;
    const workspace = await directory.current();
    req.brookWorkspace = workspace;
    const candidates: unknown[] = [];
    if (isRecordValue(req.body)) {
      candidates.push(req.body.workspaceId, req.body.workspace);
    }
    if (isRecordValue(req.query)) {
      candidates.push(req.query.workspaceId, req.query.workspace);
    }
    candidates.push(req.headers['x-brook-workspace']);
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') continue;
      const target = candidate.trim();
      if (!target || target === workspace.workspaceId) continue;
      directory.recordBoundaryDenied({
        action: 'extra_field',
        method: req.method,
        url: req.url.split('?')[0],
        requestWorkspaceId: workspace.workspaceId,
        targetWorkspaceId: target,
      });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      // A data object that is absent from the request workspace may exist in
      // another workspace: audit it (best effort) but keep the same 404.
      if (err.code === 'not_found' && req.brookWorkspace) {
        const params = req.params as { id?: string } | undefined;
        const id = typeof params?.id === 'string' ? params.id : undefined;
        if (id) {
          const kind = req.url.startsWith('/api/projects')
            ? 'project'
            : req.url.startsWith('/api/conversations')
              ? 'conversation'
              : null;
          if (kind) {
            void directory.auditOtherWorkspaceLookup(kind, id).catch(() => undefined);
          }
        }
      }
      return reply.code(err.httpStatus ?? 400).send({
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'bad_request',
          message: 'request validation failed',
          details: { issues: err.issues },
        },
      });
    }
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode && statusCode < 500) {
      return reply.code(statusCode).send({
        error: {
          code: statusCode === 404 ? 'not_found' : 'bad_request',
          message: (err as Error).message,
        },
      });
    }
    return reply.code(500).send({
      error: { code: 'internal_error', message: (err as Error).message },
    });
  });

  // ---------------------------------------------------------------------------
  // Deployment: workspace registry, current workspace, switching and creation
  // ---------------------------------------------------------------------------

  app.get('/api/deployment/workspaces', async () => ({
    current: directory.currentId(),
    workspaces: await directory.listSummaries(),
  }));

  app.get('/api/deployment/current-workspace', async () => ({
    workspace: await directory.currentSummary(),
    workspaces: await directory.listSummaries(),
  }));

  app.post('/api/deployment/current-workspace', async (req) => {
    const body = setCurrentWorkspaceBodySchema.parse(req.body ?? {});
    await directory.switchCurrent(body.workspaceId.trim());
    return {
      workspace: await directory.currentSummary(),
      workspaces: await directory.listSummaries(),
    };
  });

  app.post('/api/deployment/workspaces', async (req, reply) => {
    const body = createWorkspaceBodySchema.parse(req.body ?? {});
    const workspace = await directory.createWorkspace({
      name: body.name,
      ...(body.copyAssetsFrom ? { copyAssetsFrom: body.copyAssetsFrom } : {}),
    });
    reply.code(201);
    return {
      workspace,
      workspaces: await directory.listSummaries(),
    };
  });

  app.delete('/api/deployment/workspaces/:workspaceId', async (req) => {
    const { workspaceId } = req.params as { workspaceId: string };
    await directory.deleteWorkspace(workspaceId.trim());
    return {
      current: directory.currentId(),
      workspaces: await directory.listSummaries(),
    };
  });

  // ---------------------------------------------------------------------------
  // Reusable agents, workflows, and runtime introspection
  // ---------------------------------------------------------------------------

  app.get('/api/agents', async (req) => {
    const { service } = rt(req);
    return { agents: await service.listAgents() };
  });

  app.post('/api/agents', async (req) => {
    const { service } = rt(req);
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.createAgent(input);
  });

  app.get('/api/agents/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.getAgent(id);
  });

  app.put('/api/agents/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.updateAgent(id, input, revision);
  });

  app.post('/api/agents/:id/duplicate', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateAgent(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/agents/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteAgent(id, revision);
    return { ok: true };
  });

  app.post('/api/agents/validate', async (req) => {
    const { service } = rt(req);
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.validateAgent(input);
  });

  // Skills are application-level instruction blocks referenced by AI agents.
  app.get('/api/skills', async (req) => {
    const { service } = rt(req);
    return { skills: await service.listSkills() };
  });

  app.post('/api/skills', async (req) => {
    const { service } = rt(req);
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.createSkill(input);
  });

  app.get('/api/skills/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.getSkill(id);
  });

  app.put('/api/skills/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.updateSkill(id, input, revision);
  });

  app.post('/api/skills/:id/duplicate', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateSkill(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/skills/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteSkill(id, revision);
    return { ok: true };
  });

  app.post('/api/skills/validate', async (req) => {
    const { service } = rt(req);
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.validateSkill(input);
  });

  // MCP server definitions are application-level connection assets; agents
  // bind them and grant tools without copying connection configuration.
  app.get('/api/mcp-servers', async (req) => {
    const { service } = rt(req);
    return { servers: await service.listMcpServers() };
  });

  app.post('/api/mcp-servers', async (req) => {
    const { service } = rt(req);
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.createMcpServer(input);
  });

  app.get('/api/mcp-servers/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.getMcpServer(id);
  });

  app.put('/api/mcp-servers/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.updateMcpServer(id, input, revision);
  });

  app.post('/api/mcp-servers/:id/duplicate', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateMcpServer(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/mcp-servers/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteMcpServer(id, revision);
    return { ok: true };
  });

  app.post('/api/mcp-servers/validate', async (req) => {
    const { service } = rt(req);
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.validateMcpServer(input);
  });

  app.post('/api/mcp-servers/probe', async (req) => {
    const { service } = rt(req);
    const body = (req.body ?? {}) as { server?: unknown; id?: unknown };
    if (typeof body.id === 'string' && body.id.trim()) {
      return service.probeMcpServer(await service.getMcpServer(body.id.trim()));
    }
    const input =
      body.server && typeof body.server === 'object' ? body.server : body;
    return service.probeMcpServer(input);
  });

  app.get('/api/workflows', async (req) => {
    const { service } = rt(req);
    return { workflows: await service.listWorkflows() };
  });

  app.post('/api/workflows', async (req) => {
    const { service } = rt(req);
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.createWorkflow(input);
  });

  app.get('/api/workflows/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.getWorkflow(id);
  });

  app.put('/api/workflows/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.updateWorkflow(id, input, revision);
  });

  app.post('/api/workflows/:id/duplicate', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateWorkflow(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/workflows/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteWorkflow(id, revision);
    return { ok: true };
  });

  app.post('/api/workflows/validate', async (req) => {
    const { service } = rt(req);
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.validateWorkflow(input);
  });

  // Blueprints reference workflows from the application libraries.
  app.get('/api/blueprints', async (req) => {
    const { service } = rt(req);
    return { blueprints: await service.listBlueprints() };
  });

  app.post('/api/blueprints', async (req) => {
    const { service } = rt(req);
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.createBlueprint(input);
  });

  app.get('/api/blueprints/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.getBlueprint(id);
  });

  app.put('/api/blueprints/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.updateBlueprint(id, input, revision);
  });

  app.post('/api/blueprints/:id/duplicate', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateBlueprint(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/blueprints/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteBlueprint(id, revision);
    return { ok: true };
  });

  app.post('/api/blueprints/validate', async (req) => {
    const { service } = rt(req);
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.validateBlueprint(input);
  });

  app.get('/api/agent-runtimes', async (req) => {
    const { service } = rt(req);
    return { runtimes: await service.runtimeInfos() };
  });
  app.get('/api/agent-runtimes/:id/models', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return listAgentModels(service, id);
  });
  app.get('/api/agent-profiles', async (req) => {
    const { service } = rt(req);
    return { profiles: service.profileInfos() };
  });
  const listWorkerPresets = async (req: FastifyRequest) => {
    const { service } = rt(req);
    return { presets: await service.listWorkerPresets() };
  };
  const createWorkerPreset = async (req: FastifyRequest) => {
    const { service } = rt(req);
    const body = (req.body ?? {}) as {
      name?: unknown;
      preset?: { name?: unknown };
      worker?: { name?: unknown };
    };
    const input =
      body && typeof body === 'object' && 'preset' in body && body.preset !== undefined
        ? body.preset
        : body && typeof body === 'object' && 'worker' in body && body.worker !== undefined
          ? body.worker
          : body;
    return service.createWorkerPreset(input);
  };
  const deleteWorkerPreset = async (req: FastifyRequest) => {
    const { service } = rt(req);
    const { name } = req.params as { name: string };
    await service.deleteWorkerPreset(name);
    return { ok: true };
  };
  app.get('/api/workers', async (req) => {
    const { service } = rt(req);
    return {
      workers: service.workers.list(),
      presets: await service.listWorkerPresets(),
    };
  });
  app.get('/api/worker-presets', listWorkerPresets);
  app.get('/api/workers/presets', listWorkerPresets);
  app.post('/api/worker-presets', createWorkerPreset);
  app.post('/api/workers/presets', createWorkerPreset);
  app.post('/api/workers', createWorkerPreset);
  app.delete('/api/worker-presets/:name', deleteWorkerPreset);
  app.delete('/api/workers/presets/:name', deleteWorkerPreset);
  app.get('/api/agent-settings', async (req) => {
    const { service } = rt(req);
    return buildAgentSettings(service);
  });
  app.put('/api/agent-settings', async (req) => {
    const { service } = rt(req);
    const body = agentSettingsUpdateSchema.parse(req.body ?? {});
    return updateAgentSettings(service, body);
  });

  app.get('/api/context', async (req) => {
    const { service } = rt(req);
    return buildContext(service);
  });

  app.put('/api/context', async (req) => {
    const { service } = rt(req);
    const body = contextUpdateSchema.parse(req.body ?? {});
    return updateContext(service, body, deploymentDir);
  });

  app.get('/api/environment', async (req) => {
    const { service } = rt(req);
    return buildEnvironment(service);
  });

  app.put('/api/environment', async (req) => {
    const { service } = rt(req);
    const body = environmentSettingsUpdateSchema.parse(req.body ?? {});
    return updateEnvironment(service, body);
  });

  // ---------------------------------------------------------------------------
  // Notifications: settings (credentials masked), recent deliveries, test send
  // ---------------------------------------------------------------------------

  app.get('/api/notifications/settings', async (req) => {
    const { service } = rt(req);
    return buildNotificationSettings(service);
  });

  app.put('/api/notifications/settings', async (req) => {
    const { service } = rt(req);
    return updateNotificationSettings(service, req.body);
  });

  app.get('/api/notifications/deliveries', async (req) => {
    const { service } = rt(req);
    return {
      deliveries: service.listNotificationDeliveries(
        parseNotificationDeliveriesLimit(req.query),
      ),
    };
  });

  app.post('/api/notifications/channels/:id/test', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return sendNotificationChannelTest(service, id);
  });

  // ---------------------------------------------------------------------------
  // Components: read-only projection of libraries and shared configuration
  // ---------------------------------------------------------------------------

  app.get('/api/components', async (req) => {
    const { service } = rt(req);
    const raw = (req.query ?? {}) as Record<string, unknown>;
    const pick = (value: unknown) =>
      value === '' || value === undefined ? undefined : value;
    const parsed = componentListQuerySchema.safeParse({
      type: pick(raw.type),
      q: pick(raw.q),
      limit: pick(raw.limit),
    });
    if (!parsed.success) {
      throw new AppError('bad_request', 'invalid component query', {
        errors: parsed.error.issues,
      });
    }
    return listComponents(service, { ...parsed.data, log: options.log });
  });

  app.get('/api/components/:type/:id', async (req) => {
    const { service } = rt(req);
    const params = req.params as { type: string; id: string };
    const type = componentTypeSchema.safeParse(params.type);
    if (!type.success) {
      throw new AppError('bad_request', `unknown component type: ${params.type}`, {
        allowed: [...COMPONENT_TYPES],
      });
    }
    return getComponent(service, type.data, params.id);
  });

  app.get('/api/assistant-settings', async (req) => {
    const { service } = rt(req);
    return service.getAssistantSettings();
  });

  app.put('/api/assistant-settings', async (req) => {
    const { service } = rt(req);
    const body = assistantSettingsUpdateSchema.parse(req.body ?? {});
    return service.updateAssistantSettings(body);
  });

  app.get('/api/ai-settings', async (req) => {
    const { service } = rt(req);
    return service.getAiSettings();
  });

  app.put('/api/ai-settings', async (req) => {
    const { service } = rt(req);
    const body = aiSettingsUpdateSchema.parse(req.body ?? {});
    return service.updateAiSettings(body);
  });

  // ---------------------------------------------------------------------------
  // Agent conversations (lightweight: session pointer + UI message mirror)
  // ---------------------------------------------------------------------------

  app.get('/api/conversations', async (req) => {
    const { conversations } = rt(req);
    return { conversations: await conversations.listConversations() };
  });

  app.post('/api/conversations', async (req) => {
    const { conversations } = rt(req);
    const body = createConversationBodySchema.parse(req.body ?? {});
    return conversations.createConversation(body);
  });

  app.get('/api/conversations/:id', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    return conversations.getConversation(id);
  });

  app.post('/api/conversations/:id/messages', async (req, reply) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    const body = sendConversationMessageBodySchema.parse(req.body ?? {});
    const result = await conversations.sendMessage(id, body.text);
    return reply.code(202).send({ ok: true, ...result });
  });

  app.post('/api/conversations/:id/cancel', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    return conversations.cancel(id);
  });

  app.delete('/api/conversations/:id', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    return conversations.deleteConversation(id);
  });

  app.post('/api/conversations/:id/target', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    const body = setConversationTargetBodySchema.parse(req.body ?? {});
    return conversations.setTarget(id, {
      kind: body.kind,
      id: body.id,
      source: body.source ?? 'manual',
      ...(body.recommendationId ? { recommendationId: body.recommendationId } : {}),
    });
  });

  app.delete('/api/conversations/:id/target', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    return conversations.clearTarget(id, { source: 'manual' });
  });

  app.post('/api/conversations/:id/recommendations/:recommendationId/dismiss', async (req) => {
    const { conversations } = rt(req);
    const { id, recommendationId } = req.params as { id: string; recommendationId: string };
    return conversations.dismissRecommendation(id, recommendationId);
  });

  // Owner-side confirmation for a destructive conversation tool call (D-2):
  // approving here is what lets the next identical call run.
  app.post(
    '/api/conversations/:id/confirmations/:confirmationId/decision',
    async (req) => {
      const { conversations } = rt(req);
      const { id, confirmationId } = req.params as { id: string; confirmationId: string };
      const body = decideOwnerConfirmationBodySchema.parse(req.body ?? {});
      return {
        confirmation: await conversations.decideConfirmation(id, confirmationId, body.decision),
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Temporary workflow variants (session-scoped; never written to the library)
  // ---------------------------------------------------------------------------

  app.get('/api/conversations/:id/variants', async (req) => {
    const { conversations } = rt(req);
    const { id } = req.params as { id: string };
    return { conversation_id: id, variants: await conversations.variants.list(id) };
  });

  app.get('/api/conversations/:id/variants/:variantId', async (req) => {
    const { conversations } = rt(req);
    const { id, variantId } = req.params as { id: string; variantId: string };
    const variant = await conversations.variants.get(id, variantId);
    const base_status = await conversations.variants.baseStatusOf(variant);
    return { variant, base_status };
  });

  app.post(
    '/api/conversations/:id/variants/:variantId/save-as-workflow',
    async (req) => {
      const { conversations } = rt(req);
      const { id, variantId } = req.params as { id: string; variantId: string };
      const body = saveVariantAsWorkflowBodySchema.parse(req.body ?? {});
      return conversations.variants.saveAsWorkflow(id, variantId, body);
    },
  );

  app.delete('/api/conversations/:id/variants/:variantId', async (req) => {
    const { conversations } = rt(req);
    const { id, variantId } = req.params as { id: string; variantId: string };
    await conversations.variants.discard(id, variantId);
    return { deleted: true, variant_id: variantId };
  });

  app.get('/api/variant-events', async (req) => {
    const { conversations } = rt(req);
    const query = (req.query ?? {}) as Record<string, unknown>;
    const baseId =
      typeof query.baseId === 'string' && query.baseId.trim()
        ? query.baseId.trim()
        : undefined;
    let limit: number | undefined;
    if (query.limit !== undefined && query.limit !== '') {
      const parsed = Number(query.limit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        throw new AppError('bad_request', 'limit must be an integer between 1 and 100', undefined, 400);
      }
      limit = parsed;
    }
    return {
      events: await conversations.variants.listUseEvents({
        ...(baseId ? { baseId } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }),
    };
  });


  // ---------------------------------------------------------------------------
  // Triggers
  // ---------------------------------------------------------------------------

  /**
   * `:id` also names files under `triggers/` and `triggers-activity/`, and
   * Fastify URI-decodes route params (`%2F` becomes `/`). Reject anything
   * outside the trigger id alphabet before any service call.
   */
  const triggerIdParam = (req: FastifyRequest): string => {
    const { id } = req.params as { id: string };
    if (typeof id !== 'string' || !TRIGGER_ID_PATTERN.test(id)) {
      throw new AppError('bad_request', 'invalid trigger id', undefined, 400);
    }
    return id;
  };

  const parseTriggerActivityQuery = (req: FastifyRequest) => {
    const query = (req.query ?? {}) as Record<string, unknown>;
    const readInt = (key: string, fallback: number): number => {
      const raw = query[key];
      if (raw === undefined || raw === '') return fallback;
      const value = Number(raw);
      if (!Number.isFinite(value) || !Number.isInteger(value)) {
        throw new AppError('bad_request', `${key} must be an integer`, undefined, 400);
      }
      return value;
    };
    const view = query.view === undefined ? 'all' : triggerActivityViewSchema.safeParse(query.view);
    if (typeof view !== 'string' && !view.success) {
      throw new AppError('bad_request', 'view must be one of all, created, not_run', undefined, 400);
    }
    const order =
      query.order === undefined ? 'desc' : triggerActivityOrderSchema.safeParse(query.order);
    if (typeof order !== 'string' && !order.success) {
      throw new AppError('bad_request', 'order must be asc or desc', undefined, 400);
    }
    return {
      view: typeof view === 'string' ? view : view.data,
      order: typeof order === 'string' ? order : order.data,
      limit: readInt('limit', 50),
      offset: readInt('offset', 0),
    };
  };

  app.get('/api/triggers', async (req) => {
    const { service } = rt(req);
    return {
      triggers: await service.listTriggers(),
      meta: service.triggerListMeta(),
    };
  });

  app.post('/api/triggers/preview-schedule', async (req) => {
    const { service } = rt(req);
    const body = triggerPreviewRequestSchema.parse(req.body ?? {});
    return service.previewSchedule(body);
  });

  // Write routes emit their SSE events from ProductService (one broadcast per
  // mutation, timestamped by the service clock) — never also from the route.
  app.post('/api/triggers', async (req, reply) => {
    const { service } = rt(req);
    const body = triggerCreateSchema.parse(req.body ?? {});
    const view = await service.createTrigger(body);
    reply.code(201);
    return view;
  });

  app.get('/api/triggers/:id', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    return service.getTrigger(id);
  });

  app.put('/api/triggers/:id', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    const revision = parseIfMatch(req);
    const body = triggerUpdateSchema.parse(req.body ?? {});
    return service.updateTrigger(id, body, revision);
  });

  app.delete('/api/triggers/:id', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    const revision = parseIfMatch(req);
    await service.deleteTrigger(id, revision);
    return { ok: true };
  });

  app.post('/api/triggers/:id/pause', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return service.setTriggerEnabled(id, false, revision);
  });

  app.post('/api/triggers/:id/resume', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return service.setTriggerEnabled(id, true, revision);
  });

  app.post('/api/triggers/:id/run-now', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return service.runTriggerNow(id, revision);
  });

  app.get('/api/triggers/:id/activity', async (req) => {
    const { service } = rt(req);
    const id = triggerIdParam(req);
    return service.listTriggerActivity(id, parseTriggerActivityQuery(req));
  });

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  app.post('/api/projects', async (req) => {
    const workspace = rt(req);
    const { service } = workspace;
    const input = createProjectSchema.parse(req.body ?? {});
    const snapshot = await service.createProject(input);
    hub.broadcast(
      { type: 'project.changed', projectId: snapshot.project.id, at: new Date().toISOString() },
      workspace.workspaceId,
    );
    return projectResponse(snapshot);
  });

  app.get('/api/projects', async (req) => {
    const { service, conversations } = rt(req);
    const projects = await service.listProjects();
    const withVariants = projects.filter((project) =>
      project.source.segments.some((segment) => segment.variant),
    );
    if (withVariants.length === 0) return { projects };
    const refs = await service.listWorkflowRefs();
    const variant_base_status: ProjectVariantBaseStatusMap = {};
    for (const project of withVariants) {
      variant_base_status[project.id] =
        await conversations.variants.projectVariantBaseStatus(project.source, refs);
    }
    return { projects, variant_base_status };
  });

  app.get('/api/projects/:id', async (req) => {
    const { service, conversations } = rt(req);
    const { id } = req.params as { id: string };
    const snapshot = service.getProjectSnapshot(id);
    const response = projectResponse(snapshot);
    const variantSegments = snapshot.project.source.segments.filter(
      (segment) => segment.variant,
    );
    if (variantSegments.length === 0) return response;
    const refs = await service.listWorkflowRefs();
    return {
      ...response,
      variant_base_status: {
        [snapshot.project.id]: await conversations.variants.projectVariantBaseStatus(
          snapshot.project.source,
          refs,
        ),
      },
    };
  });

  app.post('/api/projects/:id/start', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.startProject(id, revision));
  });

  app.post('/api/projects/:id/pause', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.pauseProject(id, revision));
  });

  app.post('/api/projects/:id/resume', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.resumeProject(id, revision));
  });

  app.delete('/api/projects/:id', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const parsed = deleteProjectBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(
        'bad_request',
        'deleting a project requires explicit confirmation: send {"confirm": true} or {"confirm": "<projectId>"}',
        { reason: 'confirm_required', issues: parsed.error.issues },
        400,
      );
    }
    return service.deleteProject(id, parsed.data.confirm);
  });

  app.post('/api/projects/:id/loops/:segment/stop', async (req) => {
    const { service } = rt(req);
    const { id, segment } = req.params as { id: string; segment: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopLoop(id, segment, revision));
  });

  app.get('/api/projects/:id/events', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const query = req.query as { after?: string; limit?: string };
    const after = query.after ? Number(query.after) : 0;
    const limit = query.limit ? Number(query.limit) : 200;
    return { events: await service.getEvents(id, Number.isFinite(after) ? after : 0, Number.isFinite(limit) ? limit : 200) };
  });

  // ---------------------------------------------------------------------------
  // Agent details and actions
  // ---------------------------------------------------------------------------

  app.get('/api/projects/:id/agents/:agentId', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const actor = service.getActorOrThrow(id);
    return buildAgentDetail(actor.getSnapshot(), actor.getWorkspaceDir(), actor.getProjectDir(), agentId);
  });

  app.post('/api/projects/:id/agents/:agentId/submit', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.submitAgent(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/approve', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = approveBodySchema.parse(req.body ?? {});
    return projectResponse(await service.approveAgent(id, agentId, revision, body.comment));
  });

  app.post('/api/projects/:id/agents/:agentId/reject', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = rejectBodySchema.parse(req.body ?? {});
    return projectResponse(await service.rejectAgent(id, agentId, revision, body.comment));
  });

  app.post('/api/projects/:id/agents/:agentId/retry', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = retryBodySchema.parse(req.body ?? {});
    return projectResponse(await service.retryAgent(id, agentId, revision, body.note));
  });

  app.post('/api/projects/:id/agents/:agentId/coordinator', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.triggerCoordinator(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/stop-agent', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopAgent(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/accept-gate', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.acceptGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/reopen-gate', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.reopenGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/stop-gate', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/cancel-waiting', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.cancelWaiting(id, agentId, revision));
  });

  app.post(
    '/api/projects/:id/agents/:agentId/questions/:questionId/answer',
    async (req) => {
      const { service } = rt(req);
      const { id, agentId, questionId } = req.params as {
        id: string;
        agentId: string;
        questionId: string;
      };
      const revision = parseIfMatch(req);
      const body = answerQuestionBodySchema.parse(req.body ?? {});
      return projectResponse(
        await service.answerQuestion(id, agentId, questionId, revision, body.answer),
      );
    },
  );

  app.post('/api/projects/:id/agents/:agentId/comments', async (req) => {
    const { service } = rt(req);
    const { id, agentId } = req.params as { id: string; agentId: string };
    const body = commentBodySchema.parse(req.body ?? {});
    const comment = await service.addComment(id, agentId, body.body);
    return { comment };
  });

  app.patch('/api/projects/:id/agents/:agentId/comments/:commentId', async (req) => {
    const { service } = rt(req);
    const { id, agentId, commentId } = req.params as {
      id: string;
      agentId: string;
      commentId: string;
    };
    const body = updateCommentBodySchema.parse(req.body ?? {});
    const comment = await service.setCommentStatus(id, agentId, commentId, body.status);
    return { comment };
  });

  // ---------------------------------------------------------------------------
  // Files and inbox
  // ---------------------------------------------------------------------------

  app.get('/api/projects/:id/files', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const query = req.query as { path?: string };
    return service.getProjectFiles(id).list(query.path ?? '');
  });

  app.get('/api/projects/:id/files/content', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const query = req.query as { path?: string };
    if (!query.path) throw new AppError('bad_request', 'path query parameter is required', undefined, 400);
    return service.getProjectFiles(id).read(query.path);
  });

  app.get('/api/projects/:id/files/download', async (req, reply) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    const query = req.query as { path?: string };
    if (!query.path) throw new AppError('bad_request', 'path query parameter is required', undefined, 400);
    const actor = service.getActorOrThrow(id);
    let abs: string;
    try {
      abs = await safeResolve(actor.getWorkspaceDir(), query.path);
    } catch {
      throw new AppError('bad_request', 'path must stay inside the workspace', undefined, 400);
    }
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new AppError('not_found', `file not found: ${query.path}`, undefined, 404);
    }
    const name = path.basename(abs).replace(/["\r\n]/g, '_');
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .send(await fs.readFile(abs));
  });

  app.put('/api/projects/:id/files/content', async (req) => {
    const workspace = rt(req);
    const { service } = workspace;
    const { id } = req.params as { id: string };
    const body = writeFileBodySchema.parse(req.body ?? {});
    await service.getProjectFiles(id).writeText(body.path, body.content);
    hub.broadcast(
      { type: 'workspace.changed', projectId: id, at: new Date().toISOString() },
      workspace.workspaceId,
    );
    return { ok: true };
  });

  app.post('/api/projects/:id/files', async (req) => {
    const workspace = rt(req);
    const { service } = workspace;
    const { id } = req.params as { id: string };
    const body = createFileBodySchema.parse(req.body ?? {});
    const content =
      body.encoding === 'base64'
        ? Buffer.from(body.content ?? '', 'base64')
        : body.content ?? '';
    await service.getProjectFiles(id).create(body.path, content);
    hub.broadcast(
      { type: 'workspace.changed', projectId: id, at: new Date().toISOString() },
      workspace.workspaceId,
    );
    return { ok: true };
  });

  app.get('/api/inbox', async (req) => {
    const { service } = rt(req);
    return service.aggregateInbox();
  });
  app.get('/api/projects/:id/inbox', async (req) => {
    const { service } = rt(req);
    const { id } = req.params as { id: string };
    return service.aggregateInbox(id);
  });

  // ---------------------------------------------------------------------------
  // SSE invalidation streams (bound to the connection-time workspace)
  // ---------------------------------------------------------------------------

  const attachSse = (req: FastifyRequest, reply: FastifyReply, scope: SseScope) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    raw.write(': connected\n\n');
    hub.add(scope, raw);
    const timer = setInterval(() => {
      try {
        raw.write(': ping\n\n');
      } catch {
        // ignore
      }
    }, 15000);
    req.raw.on('close', () => {
      clearInterval(timer);
      hub.remove(scope, raw);
    });
  };

  app.get('/api/projects/:id/stream', async (req, reply) => {
    const workspace = rt(req);
    const { id } = req.params as { id: string };
    workspace.service.getProjectSnapshot(id);
    attachSse(req, reply, { workspaceId: workspace.workspaceId, projectId: id });
  });

  app.get('/api/stream', async (req, reply) => {
    const workspace = rt(req);
    attachSse(req, reply, { workspaceId: workspace.workspaceId });
  });

  // ---------------------------------------------------------------------------
  // Internal Worker API (workers are bound to one workspace)
  // ---------------------------------------------------------------------------

  const workerWorkspaceId = (req: FastifyRequest): string => {
    const header = req.headers['x-brook-workspace-id'];
    const fromHeader = Array.isArray(header) ? header[0] : header;
    if (typeof fromHeader === 'string' && fromHeader.trim()) return fromHeader.trim();
    const query = req.query as { workspaceId?: unknown } | undefined;
    if (typeof query?.workspaceId === 'string' && query.workspaceId.trim()) {
      return query.workspaceId.trim();
    }
    const body = req.body as { workspaceId?: unknown } | undefined;
    if (body && typeof body === 'object' && typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
      return body.workspaceId.trim();
    }
    return '';
  };

  /**
   * Resolve the workspace a worker request belongs to. Workers are bound to one
   * workspace through `BROOK_WORKSPACE_ID`; that binding is carried in the
   * request header/query and validated against the registry. Requests without a
   * binding fall back to the current workspace (single-workspace embeddings).
   */
  const workerRuntime = async (req: FastifyRequest): Promise<WorkspaceRuntimeRef> => {
    const workspaceId = workerWorkspaceId(req);
    if (!workspaceId) return directory.current();
    return directory.get(workspaceId);
  };

  app.post('/internal/workers/register', async (req) => {
    const workspace = await workerRuntime(req);
    const worker = workspace.service.workers.register(req.body as never);
    return { ok: true, worker };
  });

  app.post('/internal/workers/:name/heartbeat', async (req) => {
    const workspace = await workerRuntime(req);
    const { name } = req.params as { name: string };
    return {
      ok: true,
      worker: workspace.service.workers.heartbeat(name, workerRegistrationId(req)),
    };
  });

  app.get('/internal/workers/:name/jobs', async (req) => {
    const workspace = await workerRuntime(req);
    const { name } = req.params as { name: string };
    const query = req.query as { wait?: string };
    const wait = Math.min(30000, Math.max(0, Number(query.wait ?? 25000) || 0));
    return {
      job: await workspace.service.workers.poll(name, wait, workerRegistrationId(req)),
    };
  });

  app.get('/internal/workers/:name/jobs/:attemptId/status', async (req) => {
    const workspace = await workerRuntime(req);
    const { name, attemptId } = req.params as { name: string; attemptId: string };
    const auth = String(req.headers.authorization ?? '');
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    return workspace.service.workers.jobStatus(
      name,
      attemptId,
      token,
      workerRegistrationId(req),
    );
  });

  app.post('/internal/workers/:name/jobs/:attemptId/complete', async (req) => {
    const workspace = await workerRuntime(req);
    const { name, attemptId } = req.params as { name: string; attemptId: string };
    await workspace.service.workers.complete(
      name,
      attemptId,
      req.body as never,
      workerRegistrationId(req),
    );
    return { ok: true };
  });

  app.post('/internal/attempts/:attemptId/tool', async (req, reply) => {
    const { attemptId } = req.params as { attemptId: string };
    const auth = String(req.headers.authorization ?? '');
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    const protocol = Number(req.headers['x-agent-protocol-version']);
    if (!token || protocol !== AGENT_PROTOCOL_VERSION) {
      return reply.code(401).send({
        ok: false,
        error: { code: 'unauthorized', message: 'missing or invalid attempt credentials' },
      });
    }
    // The workspace comes from the attempt record, never from the tool call.
    const owner = directory.findAttemptOwner(attemptId);
    if (!owner) {
      return reply.code(404).send({ ok: false, error: { code: 'not_found', message: 'attempt not found' } });
    }
    const service = owner.service;
    const record = service.getAttemptRegistry().get(attemptId);
    if (!record) {
      return reply.code(404).send({ ok: false, error: { code: 'not_found', message: 'attempt not found' } });
    }
    const body = (req.body ?? {}) as {
      tool?: string;
      args?: Record<string, unknown>;
    };
    const tool = body.tool;
    const args = body.args ?? {};
    for (const key of ['workspaceId', 'workspace']) {
      const value = args[key];
      if (typeof value === 'string' && value.trim() && value.trim() !== owner.workspaceId) {
        directory.recordBoundaryDenied({
          action: 'tool_arg',
          attemptId,
          requestWorkspaceId: owner.workspaceId,
          targetWorkspaceId: value.trim(),
        });
      }
    }
    const isQuestionTool = tool === 'askUser' || tool === 'workflow_ask_user';
    const isCoordinatorTool =
      tool === 'coordinatorDecide' || tool === 'workflow_coordinator_decide';
    const snapshot = service.getProjectSnapshot(record.projectId);
    const agent = snapshot.agents[record.agentId];
    const coordinatorReadTool = new Set([
      'listInputs',
      'workflow_list_inputs',
      'readInput',
      'workflow_read_input',
      'readArtifact',
      'workflow_read_artifact',
    ]);
    const credentialOk =
      record.active &&
      safeEqual(record.token, token) &&
      !!agent &&
      agent.round === record.round &&
      (record.role === 'coordinator'
        ? (record.coordinatorTrigger === 'gate'
            ? agent.status === 'running' && agent.phase === 'awaiting_gate'
            : agent.status === 'failed') &&
          agent.coordinator.active_attempt_id === attemptId &&
          (isCoordinatorTool || coordinatorReadTool.has(String(tool)))
        : !isCoordinatorTool &&
          agent.ai.active_attempt_id === attemptId &&
          agent.status === 'running' &&
          (isQuestionTool
            ? agent.phase === 'ai_drafting' || agent.phase === 'awaiting_answer'
            : agent.phase === 'ai_drafting'));
    if (!credentialOk) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'attempt_inactive', message: 'attempt credentials are no longer valid' },
      });
    }
    try {
      let result: unknown;
      switch (tool) {
        case 'coordinatorDecide':
        case 'workflow_coordinator_decide': {
          const decision = coordinatorDecisionSchema.parse(args);
          if (!record.tools.coordinatorDecide) {
            throw new WorkerToolError(
              'forbidden',
              'coordinator decision tool is not available for this attempt',
            );
          }
          await record.tools.coordinatorDecide(decision);
          result = { recorded: true };
          break;
        }
        case 'askUser':
        case 'workflow_ask_user':
          result = await service.askQuestion(attemptId, String(args.question ?? ''));
          break;
        case 'notifyOwner':
        case 'workflow_notify_owner':
          result = await service.requestOwnerAction(attemptId, {
            id: args.id,
            title: args.title,
            message: args.message,
            url: args.url,
          });
          break;
        case 'resolveOwnerAction':
        case 'workflow_resolve_owner_action':
          result = await service.resolveOwnerAction(attemptId, String(args.id ?? ''));
          break;
        case 'listInputs':
        case 'workflow_list_inputs':
          result = await record.tools.listInputs();
          break;
        case 'readInput':
        case 'workflow_read_input':
          result = await record.tools.readInput(String(args.path ?? ''));
          break;
        case 'readArtifact':
        case 'workflow_read_artifact':
          result = await record.tools.readArtifact(String(args.path ?? ''));
          break;
        case 'writeArtifact':
        case 'workflow_write_artifact':
          result = await record.tools.writeArtifact(
            String(args.path ?? ''),
            typeof args.content === 'string' ? args.content : String(args.content ?? ''),
          );
          break;
        case 'transferList':
          if (!record.transfer) {
            throw new WorkerToolError('forbidden', 'attempt is not a transfer attempt');
          }
          result = await listTransfer(record.transfer);
          break;
        case 'transferRead':
          if (!record.transfer) {
            throw new WorkerToolError('forbidden', 'attempt is not a transfer attempt');
          }
          result = await readTransfer(record.transfer, {
            path: typeof args.path === 'string' ? args.path : '',
            offset: typeof args.offset === 'number' ? args.offset : 0,
            length: typeof args.length === 'number' ? args.length : undefined,
          });
          break;
        case 'transferWrite':
          if (!record.transfer) {
            throw new WorkerToolError('forbidden', 'attempt is not a transfer attempt');
          }
          result = await writeTransfer(record.transfer, {
            ...(typeof args.path === 'string' ? { path: args.path } : {}),
            ...(args.directory === true ? { directory: true } : {}),
            ...(typeof args.data === 'string' ? { data: args.data } : {}),
            ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
            ...(args.final === true ? { final: true } : {}),
            ...(typeof args.sha256 === 'string' ? { sha256: args.sha256 } : {}),
          });
          break;
        default:
          throw new WorkerToolError('unknown_tool', `unknown tool: ${String(tool)}`);
      }
      return reply.send({ ok: true, result: result ?? null });
    } catch (err) {
      if (err instanceof WorkerToolError) {
        return reply.send({ ok: false, error: { code: err.code, message: err.message } });
      }
      return reply.send({
        ok: false,
        error: { code: 'tool_error', message: String((err as Error).message ?? err) },
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Internal conversation tool bridge (turn-scoped bearer token, local only)
  // ---------------------------------------------------------------------------

  const conversationAuth = (req: FastifyRequest): string => {
    const auth = String(req.headers.authorization ?? '');
    return auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  };

  const conversationOwner = async (id: string): Promise<ConversationManager> => {
    const owner = await directory.findByConversationId(id);
    if (!owner) {
      throw new AppError('not_found', `conversation not found: ${id}`, undefined, 404);
    }
    return owner.conversations;
  };

  app.get('/internal/conversations/:id/tools', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = conversationAuth(req);
    const protocol = Number(req.headers['x-agent-protocol-version']);
    if (!token || protocol !== AGENT_PROTOCOL_VERSION) {
      return reply.code(401).send({
        ok: false,
        error: { code: 'unauthorized', message: 'missing or invalid conversation credentials' },
      });
    }
    const owner = await directory.findByConversationId(id);
    if (!owner) {
      return reply.code(404).send({
        ok: false,
        error: { code: 'not_found', message: `conversation not found: ${id}` },
      });
    }
    if (!owner.conversations.authorizeTool(id, token, protocol)) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'conversation_inactive', message: 'conversation tool credentials are no longer valid' },
      });
    }
    return reply.send({ ok: true, tools: owner.conversations.toolDefinitions() });
  });

  app.post('/internal/conversations/:id/tool', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = conversationAuth(req);
    const protocol = Number(req.headers['x-agent-protocol-version']);
    if (!token || protocol !== AGENT_PROTOCOL_VERSION) {
      return reply.code(401).send({
        ok: false,
        error: { code: 'unauthorized', message: 'missing or invalid conversation credentials' },
      });
    }
    const body = (req.body ?? {}) as {
      turnId?: unknown;
      tool?: unknown;
      args?: unknown;
    };
    const turnId = typeof body.turnId === 'string' ? body.turnId : '';
    const tool = typeof body.tool === 'string' ? body.tool : '';
    if (!turnId || !tool) {
      return reply.code(400).send({
        ok: false,
        error: { code: 'bad_request', message: 'turnId and tool are required' },
      });
    }
    const conversations = await conversationOwner(id);
    if (!conversations.authorizeTool(id, token, protocol, turnId)) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'conversation_inactive', message: 'conversation tool credentials are no longer valid' },
      });
    }
    const owner = await directory.findByConversationId(id);
    const args = (body.args ?? {}) as Record<string, unknown>;
    for (const key of ['workspaceId', 'workspace']) {
      const value = args[key];
      if (typeof value === 'string' && value.trim() && value.trim() !== owner?.workspaceId) {
        directory.recordBoundaryDenied({
          action: 'tool_arg',
          conversationId: id,
          requestWorkspaceId: owner?.workspaceId ?? '',
          targetWorkspaceId: value.trim(),
        });
      }
    }
    try {
      const result = await conversations.executeTool(tool, args, {
        conversationId: id,
        turnId,
      });
      return reply.send({ ok: true, result: result ?? null });
    } catch (err) {
      if (err instanceof AppError) {
        return reply.send({
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
      }
      return reply.send({
        ok: false,
        error: { code: 'tool_error', message: String((err as Error)?.message ?? err) },
      });
    }
  });

  // ---------------------------------------------------------------------------
  // System
  // ---------------------------------------------------------------------------

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/system', async (req) => {
    const workspace = rt(req);
    const info = workspace.service.systemInfo();
    const current = await directory.currentSummary();
    return {
      ...info,
      currentWorkspace: info.currentWorkspace ?? {
        id: current.id,
        name: current.name,
        dir: workspace.root,
      },
      workspaces: info.workspaces ?? (await directory.listSummaries()).length,
      workspaceBoundary: info.workspaceBoundary ?? { denied: directory.boundaryDeniedCount() },
      appDataLocation: appDataLocationInfo(locationState),
    };
  });

  app.put('/api/system/app-data', async (req) => {
    const body = updateAppDataLocationSchema.parse(req.body ?? {});
    const next = await updateAppDataLocation({
      launchDir: locationState.launchDir,
      activeDir: locationState.appDataDir,
      target: body.appDataDir,
      copy: body.copy,
    });
    Object.assign(locationState, next);
    return appDataLocationInfo(locationState);
  });

  // ---------------------------------------------------------------------------
  // Static SPA hosting
  // ---------------------------------------------------------------------------

  const webDist = options.webDist;
  if (webDist && existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (
        req.method === 'GET' &&
        !req.url.startsWith('/api') &&
        !req.url.startsWith('/internal')
      ) {
        return reply.type('text/html').sendFile('index.html');
      }
      return reply.code(404).send({
        error: { code: 'not_found', message: `route not found: ${req.method} ${req.url}` },
      });
    });
  } else {
    app.setNotFoundHandler((req, reply) => {
      return reply.code(404).send({
        error: { code: 'not_found', message: `route not found: ${req.method} ${req.url}` },
      });
    });
  }

  return { app, hub };
}

export type { SseEvent };
