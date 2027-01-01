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
  environmentSettingsUpdateSchema,
  answerQuestionBodySchema,
  approveBodySchema,
  commentBodySchema,
  createConversationBodySchema,
  createFileBodySchema,
  createProjectSchema,
  coordinatorDecisionSchema,
  deleteProjectBodySchema,
  sendConversationMessageBodySchema,
  setConversationTargetBodySchema,
  rejectBodySchema,
  retryBodySchema,
  updateCommentBodySchema,
  updateAppDataLocationSchema,
  writeFileBodySchema,
  type SseEvent,
} from '@brook/contracts';
import {
  AppError,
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
import { SseHub } from './sse.js';
import { buildAgentDetail } from './agent-detail.js';
import { buildAgentSettings, updateAgentSettings } from './agent-settings.js';
import { buildContext, updateContext } from './context-settings.js';
import { buildEnvironment, updateEnvironment } from './environment-settings.js';
import { listAgentModels } from './agent-models.js';
import { getComponent, listComponents } from './components.js';
import type { ConversationManager } from './conversations.js';

export interface BuildAppOptions {
  service: ProductService;
  hub: SseHub;
  conversations: ConversationManager;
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

export async function buildApp(options: BuildAppOptions): Promise<{
  app: FastifyInstance;
  hub: SseHub;
}> {
  const { service, hub, conversations } = options;
  const locationState =
    options.appDataLocation ??
    (await readAppDataLocationState(
      service.systemInfo().appDataDir,
      service.systemInfo().appDataDir,
    ));
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimit ?? 32 * 1024 * 1024,
  });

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

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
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
  // Reusable agents, workflows, and runtime introspection
  // ---------------------------------------------------------------------------

  app.get('/api/agents', async () => ({ agents: await service.listAgents() }));

  app.post('/api/agents', async (req) => {
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.createAgent(input);
  });

  app.get('/api/agents/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getAgent(id);
  });

  app.put('/api/agents/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.updateAgent(id, input, revision);
  });

  app.post('/api/agents/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateAgent(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/agents/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteAgent(id, revision);
    return { ok: true };
  });

  app.post('/api/agents/validate', async (req) => {
    const body = req.body as { agent?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'agent' in body ? body.agent : body;
    return service.validateAgent(input);
  });

  // Skills are application-level instruction blocks referenced by AI agents.
  app.get('/api/skills', async () => ({ skills: await service.listSkills() }));

  app.post('/api/skills', async (req) => {
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.createSkill(input);
  });

  app.get('/api/skills/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getSkill(id);
  });

  app.put('/api/skills/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.updateSkill(id, input, revision);
  });

  app.post('/api/skills/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateSkill(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/skills/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteSkill(id, revision);
    return { ok: true };
  });

  app.post('/api/skills/validate', async (req) => {
    const body = req.body as { skill?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'skill' in body ? body.skill : body;
    return service.validateSkill(input);
  });

  // MCP server definitions are application-level connection assets; agents
  // bind them and grant tools without copying connection configuration.
  app.get('/api/mcp-servers', async () => ({ servers: await service.listMcpServers() }));

  app.post('/api/mcp-servers', async (req) => {
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.createMcpServer(input);
  });

  app.get('/api/mcp-servers/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getMcpServer(id);
  });

  app.put('/api/mcp-servers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.updateMcpServer(id, input, revision);
  });

  app.post('/api/mcp-servers/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateMcpServer(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/mcp-servers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteMcpServer(id, revision);
    return { ok: true };
  });

  app.post('/api/mcp-servers/validate', async (req) => {
    const body = req.body as { server?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'server' in body ? body.server : body;
    return service.validateMcpServer(input);
  });

  app.post('/api/mcp-servers/probe', async (req) => {
    const body = (req.body ?? {}) as { server?: unknown; id?: unknown };
    if (typeof body.id === 'string' && body.id.trim()) {
      return service.probeMcpServer(await service.getMcpServer(body.id.trim()));
    }
    const input =
      body.server && typeof body.server === 'object' ? body.server : body;
    return service.probeMcpServer(input);
  });

  app.get('/api/workflows', async () => ({ workflows: await service.listWorkflows() }));

  app.post('/api/workflows', async (req) => {
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.createWorkflow(input);
  });

  app.get('/api/workflows/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getWorkflow(id);
  });

  app.put('/api/workflows/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.updateWorkflow(id, input, revision);
  });

  app.post('/api/workflows/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateWorkflow(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/workflows/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteWorkflow(id, revision);
    return { ok: true };
  });

  app.post('/api/workflows/validate', async (req) => {
    const body = req.body as { workflow?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'workflow' in body ? body.workflow : body;
    return service.validateWorkflow(input);
  });

  // Blueprints reference workflows from the application libraries.
  app.get('/api/blueprints', async () => ({ blueprints: await service.listBlueprints() }));

  app.post('/api/blueprints', async (req) => {
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.createBlueprint(input);
  });

  app.get('/api/blueprints/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getBlueprint(id);
  });

  app.put('/api/blueprints/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.updateBlueprint(id, input, revision);
  });

  app.post('/api/blueprints/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string; name?: string };
    return service.duplicateBlueprint(
      id,
      typeof body.newId === 'string' ? body.newId : undefined,
      typeof body.name === 'string' ? body.name : undefined,
    );
  });

  app.delete('/api/blueprints/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteBlueprint(id, revision);
    return { ok: true };
  });

  app.post('/api/blueprints/validate', async (req) => {
    const body = req.body as { blueprint?: unknown } | undefined;
    const input =
      body && typeof body === 'object' && 'blueprint' in body ? body.blueprint : body;
    return service.validateBlueprint(input);
  });

  app.get('/api/agent-runtimes', async () => ({ runtimes: await service.runtimeInfos() }));
  app.get('/api/agent-runtimes/:id/models', async (req) => {
    const { id } = req.params as { id: string };
    return listAgentModels(service, id);
  });
  app.get('/api/agent-profiles', async () => ({ profiles: service.profileInfos() }));
  const listWorkerPresets = async () => ({
    presets: await service.listWorkerPresets(),
  });
  const createWorkerPreset = async (req: FastifyRequest) => {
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
    const { name } = req.params as { name: string };
    await service.deleteWorkerPreset(name);
    return { ok: true };
  };
  app.get('/api/workers', async () => ({
    workers: service.workers.list(),
    presets: await service.listWorkerPresets(),
  }));
  app.get('/api/worker-presets', listWorkerPresets);
  app.get('/api/workers/presets', listWorkerPresets);
  app.post('/api/worker-presets', createWorkerPreset);
  app.post('/api/workers/presets', createWorkerPreset);
  app.post('/api/workers', createWorkerPreset);
  app.delete('/api/worker-presets/:name', deleteWorkerPreset);
  app.delete('/api/workers/presets/:name', deleteWorkerPreset);
  app.get('/api/agent-settings', async () => buildAgentSettings(service));
  app.put('/api/agent-settings', async (req) => {
    const body = agentSettingsUpdateSchema.parse(req.body ?? {});
    return updateAgentSettings(service, body);
  });

  app.get('/api/context', async () => buildContext(service));

  app.put('/api/context', async (req) => {
    const body = contextUpdateSchema.parse(req.body ?? {});
    return updateContext(service, body);
  });

  app.get('/api/environment', async () => buildEnvironment(service));

  app.put('/api/environment', async (req) => {
    const body = environmentSettingsUpdateSchema.parse(req.body ?? {});
    return updateEnvironment(service, body);
  });

  // ---------------------------------------------------------------------------
  // Components: read-only projection of libraries and shared configuration
  // ---------------------------------------------------------------------------

  app.get('/api/components', async (req) => {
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
    const params = req.params as { type: string; id: string };
    const type = componentTypeSchema.safeParse(params.type);
    if (!type.success) {
      throw new AppError('bad_request', `unknown component type: ${params.type}`, {
        allowed: [...COMPONENT_TYPES],
      });
    }
    return getComponent(service, type.data, params.id);
  });

  app.get('/api/assistant-settings', async () => service.getAssistantSettings());

  app.put('/api/assistant-settings', async (req) => {
    const body = assistantSettingsUpdateSchema.parse(req.body ?? {});
    return service.updateAssistantSettings(body);
  });

  app.get('/api/ai-settings', async () => service.getAiSettings());

  app.put('/api/ai-settings', async (req) => {
    const body = aiSettingsUpdateSchema.parse(req.body ?? {});
    return service.updateAiSettings(body);
  });

  // ---------------------------------------------------------------------------
  // Agent conversations (lightweight: session pointer + UI message mirror)
  // ---------------------------------------------------------------------------

  app.get('/api/conversations', async () => ({
    conversations: await conversations.listConversations(),
  }));

  app.post('/api/conversations', async (req) => {
    const body = createConversationBodySchema.parse(req.body ?? {});
    return conversations.createConversation(body);
  });

  app.get('/api/conversations/:id', async (req) => {
    const { id } = req.params as { id: string };
    return conversations.getConversation(id);
  });

  app.post('/api/conversations/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = sendConversationMessageBodySchema.parse(req.body ?? {});
    const result = await conversations.sendMessage(id, body.text);
    return reply.code(202).send({ ok: true, ...result });
  });

  app.post('/api/conversations/:id/cancel', async (req) => {
    const { id } = req.params as { id: string };
    return conversations.cancel(id);
  });

  app.delete('/api/conversations/:id', async (req) => {
    const { id } = req.params as { id: string };
    return conversations.deleteConversation(id);
  });

  app.post('/api/conversations/:id/target', async (req) => {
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
    const { id } = req.params as { id: string };
    return conversations.clearTarget(id, { source: 'manual' });
  });

  app.post('/api/conversations/:id/recommendations/:recommendationId/dismiss', async (req) => {
    const { id, recommendationId } = req.params as { id: string; recommendationId: string };
    return conversations.dismissRecommendation(id, recommendationId);
  });

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  app.post('/api/projects', async (req) => {
    const input = createProjectSchema.parse(req.body ?? {});
    const snapshot = await service.createProject(input);
    hub.broadcast({ type: 'project.changed', projectId: snapshot.project.id, at: new Date().toISOString() });
    return projectResponse(snapshot);
  });

  app.get('/api/projects', async () => ({ projects: await service.listProjects() }));

  app.get('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    return projectResponse(service.getProjectSnapshot(id));
  });

  app.post('/api/projects/:id/start', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.startProject(id, revision));
  });

  app.post('/api/projects/:id/pause', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.pauseProject(id, revision));
  });

  app.post('/api/projects/:id/resume', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.resumeProject(id, revision));
  });

  app.delete('/api/projects/:id', async (req) => {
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
    const { id, segment } = req.params as { id: string; segment: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopLoop(id, segment, revision));
  });

  app.get('/api/projects/:id/events', async (req) => {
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
    const { id, agentId } = req.params as { id: string; agentId: string };
    const actor = service.getActorOrThrow(id);
    return buildAgentDetail(actor.getSnapshot(), actor.getWorkspaceDir(), actor.getProjectDir(), agentId);
  });

  app.post('/api/projects/:id/agents/:agentId/submit', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.submitAgent(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/approve', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = approveBodySchema.parse(req.body ?? {});
    return projectResponse(await service.approveAgent(id, agentId, revision, body.comment));
  });

  app.post('/api/projects/:id/agents/:agentId/reject', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = rejectBodySchema.parse(req.body ?? {});
    return projectResponse(await service.rejectAgent(id, agentId, revision, body.comment));
  });

  app.post('/api/projects/:id/agents/:agentId/retry', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    const body = retryBodySchema.parse(req.body ?? {});
    return projectResponse(await service.retryAgent(id, agentId, revision, body.note));
  });

  app.post('/api/projects/:id/agents/:agentId/coordinator', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.triggerCoordinator(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/stop-agent', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopAgent(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/accept-gate', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.acceptGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/reopen-gate', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.reopenGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/stop-gate', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopGate(id, agentId, revision));
  });

  app.post('/api/projects/:id/agents/:agentId/cancel-waiting', async (req) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.cancelWaiting(id, agentId, revision));
  });

  app.post(
    '/api/projects/:id/agents/:agentId/questions/:questionId/answer',
    async (req) => {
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
    const { id, agentId } = req.params as { id: string; agentId: string };
    const body = commentBodySchema.parse(req.body ?? {});
    const comment = await service.addComment(id, agentId, body.body);
    return { comment };
  });

  app.patch('/api/projects/:id/agents/:agentId/comments/:commentId', async (req) => {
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
    const { id } = req.params as { id: string };
    const query = req.query as { path?: string };
    return service.getProjectFiles(id).list(query.path ?? '');
  });

  app.get('/api/projects/:id/files/content', async (req) => {
    const { id } = req.params as { id: string };
    const query = req.query as { path?: string };
    if (!query.path) throw new AppError('bad_request', 'path query parameter is required', undefined, 400);
    return service.getProjectFiles(id).read(query.path);
  });

  app.get('/api/projects/:id/files/download', async (req, reply) => {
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
    const { id } = req.params as { id: string };
    const body = writeFileBodySchema.parse(req.body ?? {});
    await service.getProjectFiles(id).writeText(body.path, body.content);
    hub.broadcast({ type: 'workspace.changed', projectId: id, at: new Date().toISOString() });
    return { ok: true };
  });

  app.post('/api/projects/:id/files', async (req) => {
    const { id } = req.params as { id: string };
    const body = createFileBodySchema.parse(req.body ?? {});
    const content =
      body.encoding === 'base64'
        ? Buffer.from(body.content ?? '', 'base64')
        : body.content ?? '';
    await service.getProjectFiles(id).create(body.path, content);
    hub.broadcast({ type: 'workspace.changed', projectId: id, at: new Date().toISOString() });
    return { ok: true };
  });

  app.get('/api/inbox', async () => service.aggregateInbox());
  app.get('/api/projects/:id/inbox', async (req) => {
    const { id } = req.params as { id: string };
    return service.aggregateInbox(id);
  });

  // ---------------------------------------------------------------------------
  // SSE invalidation streams
  // ---------------------------------------------------------------------------

  const attachSse = (req: FastifyRequest, reply: FastifyReply, scope: string | '*') => {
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
    const { id } = req.params as { id: string };
    service.getProjectSnapshot(id);
    attachSse(req, reply, id);
  });

  app.get('/api/stream', async (req, reply) => {
    attachSse(req, reply, '*');
  });

  // ---------------------------------------------------------------------------
  // Internal Worker Tool API
  // ---------------------------------------------------------------------------

  app.post('/internal/workers/register', async (req) => {
    const worker = service.workers.register(req.body as never);
    return { ok: true, worker };
  });

  app.post('/internal/workers/:name/heartbeat', async (req) => {
    const { name } = req.params as { name: string };
    return {
      ok: true,
      worker: service.workers.heartbeat(name, workerRegistrationId(req)),
    };
  });

  app.get('/internal/workers/:name/jobs', async (req) => {
    const { name } = req.params as { name: string };
    const query = req.query as { wait?: string };
    const wait = Math.min(30000, Math.max(0, Number(query.wait ?? 25000) || 0));
    return {
      job: await service.workers.poll(name, wait, workerRegistrationId(req)),
    };
  });

  app.get('/internal/workers/:name/jobs/:attemptId/status', async (req) => {
    const { name, attemptId } = req.params as { name: string; attemptId: string };
    const auth = String(req.headers.authorization ?? '');
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    return service.workers.jobStatus(
      name,
      attemptId,
      token,
      workerRegistrationId(req),
    );
  });

  app.post('/internal/workers/:name/jobs/:attemptId/complete', async (req) => {
    const { name, attemptId } = req.params as { name: string; attemptId: string };
    await service.workers.complete(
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
    if (!conversations.authorizeTool(id, token, protocol)) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'conversation_inactive', message: 'conversation tool credentials are no longer valid' },
      });
    }
    return reply.send({ ok: true, tools: conversations.toolDefinitions() });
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
    if (!conversations.authorizeTool(id, token, protocol, turnId)) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'conversation_inactive', message: 'conversation tool credentials are no longer valid' },
      });
    }
    try {
      const result = await conversations.executeTool(tool, body.args ?? {}, {
        conversationId: id,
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

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/system', async () => ({
    ...service.systemInfo(),
    appDataLocation: appDataLocationInfo(locationState),
  }));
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
