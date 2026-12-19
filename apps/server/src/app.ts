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
  agentSettingsUpdateSchema,
  answerQuestionBodySchema,
  approveBodySchema,
  commentBodySchema,
  createFileBodySchema,
  createProjectSchema,
  rejectBodySchema,
  reopenBodySchema,
  requestChangesBodySchema,
  reworkBodySchema,
  updateCommentBodySchema,
  writeFileBodySchema,
  type SseEvent,
} from '@brook/contracts';
import { AppError, safeResolve, type ProductService, type ProjectSnapshot } from '@brook/core';
import { SseHub } from './sse.js';
import { buildNodeDetail } from './node-detail.js';
import { buildAgentSettings, updateAgentSettings } from './agent-settings.js';

export interface BuildAppOptions {
  service: ProductService;
  hub: SseHub;
  webDist?: string | null;
  logger?: boolean;
  bodyLimit?: number;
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

function projectResponse(snapshot: ProjectSnapshot) {
  return {
    project: snapshot.project,
    workflow: snapshot.workflow,
    nodes: snapshot.nodes,
    comments: snapshot.comments,
    changeRequests: snapshot.changeRequests,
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
  const { service, hub } = options;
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
  // Node card templates, workflow templates, and runtime introspection
  // ---------------------------------------------------------------------------

  app.get('/api/node-cards', async () => ({ cards: await service.listNodeCards() }));

  app.post('/api/node-cards', async (req) => {
    const body = req.body as { card?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'card' in body ? body.card : body;
    return service.createNodeCard(input);
  });

  app.get('/api/node-cards/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getNodeCard(id);
  });

  app.put('/api/node-cards/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { card?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'card' in body ? body.card : body;
    return service.updateNodeCard(id, input, revision);
  });

  app.post('/api/node-cards/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string };
    return service.duplicateNodeCard(id, typeof body.newId === 'string' ? body.newId : undefined);
  });

  app.delete('/api/node-cards/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteNodeCard(id, revision);
    return { ok: true };
  });

  app.post('/api/node-cards/validate', async (req) => {
    const body = req.body as { card?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'card' in body ? body.card : body;
    return service.validateNodeCard(input);
  });

  app.get('/api/templates', async () => ({ templates: await service.listTemplates() }));

  app.post('/api/templates', async (req) => {
    const body = req.body as { template?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'template' in body ? body.template : body;
    return service.createTemplate(input);
  });

  app.get('/api/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    return service.getTemplate(id);
  });

  app.put('/api/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    const body = req.body as { template?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'template' in body ? body.template : body;
    return service.updateTemplate(id, input, revision);
  });

  app.post('/api/templates/:id/duplicate', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { newId?: string };
    return service.duplicateTemplate(id, typeof body.newId === 'string' ? body.newId : undefined);
  });

  app.delete('/api/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    const revision = parseIfMatch(req);
    await service.deleteTemplate(id, revision);
    return { ok: true };
  });

  app.post('/api/templates/validate', async (req) => {
    const body = req.body as { template?: unknown } | undefined;
    const input = body && typeof body === 'object' && 'template' in body ? body.template : body;
    return service.validateTemplate(input);
  });

  app.get('/api/agent-runtimes', async () => ({ runtimes: await service.runtimeInfos() }));
  app.get('/api/agent-profiles', async () => ({ profiles: service.profileInfos() }));
  app.get('/api/agent-settings', async () => buildAgentSettings(service));
  app.put('/api/agent-settings', async (req) => {
    const body = agentSettingsUpdateSchema.parse(req.body ?? {});
    return updateAgentSettings(service, body);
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

  app.get('/api/projects/:id/events', async (req) => {
    const { id } = req.params as { id: string };
    const query = req.query as { after?: string; limit?: string };
    const after = query.after ? Number(query.after) : 0;
    const limit = query.limit ? Number(query.limit) : 200;
    return { events: await service.getEvents(id, Number.isFinite(after) ? after : 0, Number.isFinite(limit) ? limit : 200) };
  });

  // ---------------------------------------------------------------------------
  // Node details and actions
  // ---------------------------------------------------------------------------

  app.get('/api/projects/:id/nodes/:nodeId', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const actor = service.getActorOrThrow(id);
    return buildNodeDetail(actor.getSnapshot(), actor.getWorkspaceDir(), actor.getProjectDir(), nodeId);
  });

  app.post('/api/projects/:id/nodes/:nodeId/submit', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.submitNode(id, nodeId, revision));
  });

  app.post('/api/projects/:id/nodes/:nodeId/approve', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    const body = approveBodySchema.parse(req.body ?? {});
    return projectResponse(await service.approveNode(id, nodeId, revision, body.comment));
  });

  app.post('/api/projects/:id/nodes/:nodeId/request-changes', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    const body = requestChangesBodySchema.parse(req.body ?? {});
    return projectResponse(await service.requestChanges(id, nodeId, revision, body.comment));
  });

  app.post('/api/projects/:id/nodes/:nodeId/reject', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    const body = rejectBodySchema.parse(req.body ?? {});
    return projectResponse(await service.rejectNode(id, nodeId, revision, body.comment));
  });

  app.post('/api/projects/:id/nodes/:nodeId/retry', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.retryNode(id, nodeId, revision));
  });

  app.post('/api/projects/:id/nodes/:nodeId/stop-agent', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    actionBodySchema.parse(req.body ?? {});
    return projectResponse(await service.stopAgent(id, nodeId, revision));
  });

  app.post(
    '/api/projects/:id/nodes/:nodeId/questions/:questionId/answer',
    async (req) => {
      const { id, nodeId, questionId } = req.params as {
        id: string;
        nodeId: string;
        questionId: string;
      };
      const revision = parseIfMatch(req);
      const body = answerQuestionBodySchema.parse(req.body ?? {});
      return projectResponse(
        await service.answerQuestion(id, nodeId, questionId, revision, body.answer),
      );
    },
  );

  app.get('/api/projects/:id/nodes/:nodeId/reopen-impact', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    return service.reopenImpact(id, nodeId);
  });

  app.post('/api/projects/:id/nodes/:nodeId/reopen', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    const body = reopenBodySchema.parse(req.body ?? {});
    return projectResponse(await service.reopenNode(id, nodeId, revision, body.impactToken));
  });

  app.get('/api/projects/:id/nodes/:nodeId/rework-impact', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    return service.reworkImpact(id, nodeId);
  });

  app.post('/api/projects/:id/nodes/:nodeId/rework', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const revision = parseIfMatch(req);
    const body = reworkBodySchema.parse(req.body ?? {});
    return projectResponse(
      await service.reworkNode(
        id,
        nodeId,
        revision,
        body.targetNodeId,
        body.impactToken,
        body.comment,
      ),
    );
  });

  app.post('/api/projects/:id/nodes/:nodeId/comments', async (req) => {
    const { id, nodeId } = req.params as { id: string; nodeId: string };
    const body = commentBodySchema.parse(req.body ?? {});
    const comment = await service.addComment(id, nodeId, body.body);
    return { comment };
  });

  app.patch('/api/projects/:id/nodes/:nodeId/comments/:commentId', async (req) => {
    const { id, nodeId, commentId } = req.params as {
      id: string;
      nodeId: string;
      commentId: string;
    };
    const body = updateCommentBodySchema.parse(req.body ?? {});
    const comment = await service.setCommentStatus(id, nodeId, commentId, body.status);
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
    const snapshot = service.getProjectSnapshot(record.projectId);
    const node = snapshot.nodes[record.nodeId];
    const credentialOk =
      record.active &&
      safeEqual(record.token, token) &&
      !!node &&
      node.ai.active_attempt_id === attemptId &&
      node.round === record.round &&
      node.status === 'running' &&
      (isQuestionTool
        ? node.phase === 'ai_drafting' || node.phase === 'awaiting_answer'
        : node.phase === 'ai_drafting');
    if (!credentialOk) {
      return reply.code(403).send({
        ok: false,
        error: { code: 'attempt_inactive', message: 'attempt credentials are no longer valid' },
      });
    }
    try {
      let result: unknown;
      switch (tool) {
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

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/system', async () => service.systemInfo());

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
