import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import {
  AGENT_PROTOCOL_VERSION,
  AgentRuntimeRegistry,
  type AgentRuntime,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type WorkerToolset,
} from '@brook/agent-runtime';
import {
  WORKER_PROTOCOL_VERSION,
  createAttemptTools,
  type WorkerCompletionPayload,
  type WorkerJobPayload,
  type WorkerReturnedFile,
  SCRIPT_RUNTIME_ID,
  ScriptRuntime,
} from '@brook/core';
import { loadAppConfig, resolveAppDataLocation } from '@brook/core';
import type { AppConfig } from '@brook/contracts';
import { agentAdapterCatalog } from './agent-adapters.js';

const log = (message: string, details?: Record<string, unknown>) => {
  if (details) console.log(`[brook-worker] ${message}`, details);
  else console.log(`[brook-worker] ${message}`);
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function workerName(): string {
  const name = process.env.BROOK_WORKER_NAME?.trim() ?? '';
  if (!name) throw new Error('BROOK_WORKER_NAME is required when BROOK_ROLE=worker');
  if (name === 'local') throw new Error('BROOK_WORKER_NAME=local is reserved for the coordinator');
  if (name.length > 80 || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error('BROOK_WORKER_NAME must be at most 80 characters and match ^[a-z0-9][a-z0-9-]*$');
  }
  return name;
}

function coordinatorUrl(): string {
  const raw = process.env.BROOK_COORDINATOR_URL?.trim() ?? '';
  if (!raw) throw new Error('BROOK_COORDINATOR_URL is required when BROOK_ROLE=worker');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid BROOK_COORDINATOR_URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BROOK_COORDINATOR_URL must use http or https');
  }
  return url.toString().replace(/\/$/, '');
}

function workerConcurrency(): number {
  const raw = process.env.BROOK_WORKER_CONCURRENCY;
  if (raw === undefined || raw.trim() === '') return 1;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 64) {
    throw new Error('BROOK_WORKER_CONCURRENCY must be an integer between 1 and 64');
  }
  return value;
}

async function createRuntimes(config: AppConfig): Promise<AgentRuntimeRegistry> {
  const registry = new AgentRuntimeRegistry();
  for (const [id, runtimeConfig] of Object.entries(config.agentRuntimes)) {
    try {
      const adapter = await agentAdapterCatalog.load(runtimeConfig.adapter);
      if (!adapter) {
        log('unsupported agent adapter, skipping runtime', {
          runtime: id,
          adapter: runtimeConfig.adapter,
        });
        continue;
      }
      registry.register(id, await adapter.createRuntime(runtimeConfig.options));
    } catch (err) {
      log('failed to register agent runtime', {
        runtime: id,
        error: String((err as Error).message ?? err),
      });
    }
  }
  if (!registry.get(SCRIPT_RUNTIME_ID)) {
    registry.register(SCRIPT_RUNTIME_ID, new ScriptRuntime());
  }
  return registry;
}

function bearer(token: string): string {
  return token;
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 32 * 1024 * 1024) throw new Error('tool request body too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: http.ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function toolError(error: unknown): { code: string; message: string } {
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return {
      code: String((error as { code: unknown }).code),
      message: String((error as { message: unknown }).message),
    };
  }
  return { code: 'tool_error', message: String((error as Error)?.message ?? error) };
}

async function callCoordinatorTool(
  coordinator: string,
  attemptId: string,
  token: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(
    `${coordinator}/internal/attempts/${encodeURIComponent(attemptId)}/tool`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bearer(token)}`,
        'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
      },
      body: JSON.stringify({ tool, args }),
    },
  );
  const payload = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: unknown;
    error?: { code?: string; message?: string };
  };
  if (!response.ok || !payload.ok) {
    const error = new Error(payload.error?.message ?? `coordinator tool request failed (${response.status})`);
    Object.assign(error, { code: payload.error?.code ?? 'coordinator_error' });
    throw error;
  }
  return payload.result ?? null;
}

function runtimeUnavailableResult(runtimeId: string): AttemptResult {
  return {
    status: 'failed',
    code: 'agent_unavailable',
    message: `agent runtime not registered on this worker: ${runtimeId}`,
  };
}

async function collectOutputs(
  stagingDir: string,
  request: AttemptRequest,
  returnPaths: string[],
): Promise<WorkerReturnedFile[]> {
  const out = new Map<string, WorkerReturnedFile>();
  const addFile = async (relativePath: string) => {
    const root = path.resolve(stagingDir);
    const abs = path.resolve(root, relativePath);
    if (!abs.startsWith(root + path.sep)) return;
    const st = await fs.lstat(abs).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) return;
    out.set(relativePath, {
      path: relativePath,
      data: (await fs.readFile(abs)).toString('base64'),
    });
  };
  for (const output of request.task.outputs) {
    if (output.required) await addFile(output.path);
  }
  for (const returnPath of returnPaths) {
    const normalized = returnPath.replace(/\/+$/, '');
    const abs = path.resolve(stagingDir, normalized);
    if (!abs.startsWith(path.resolve(stagingDir) + path.sep)) continue;
    const stat = await fs.lstat(abs).catch(() => null);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      await addFile(normalized);
    } else if (stat.isDirectory()) {
      const collected = await collectDirectory(abs);
      for (const file of collected) {
        out.set(`${normalized}/${file.path}`, {
          path: `${normalized}/${file.path}`,
          data: file.data,
        });
      }
    }
  }
  return [...out.values()];
}

async function collectDirectory(
  dir: string,
  prefix = '',
): Promise<WorkerReturnedFile[]> {
  const out: WorkerReturnedFile[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await collectDirectory(abs, rel)));
    } else if (entry.isFile()) {
      out.push({ path: rel, data: (await fs.readFile(abs)).toString('base64') });
    }
  }
  return out;
}

export async function runWorker(): Promise<void> {
  const name = workerName();
  const instanceId = randomUUID();
  const coordinator = coordinatorUrl();
  const concurrency = workerConcurrency();
  const launchDir = path.resolve(
    process.env.BROOK_APP_DATA ?? path.resolve(process.cwd(), 'app-data'),
  );
  const location = await resolveAppDataLocation(launchDir, { applyPendingCopy: false });
  if (location.pendingCopyFrom) {
    throw new Error(
      'Application data relocation is pending; start the coordinator to apply it before starting workers.',
    );
  }
  const appDataDir = location.appDataDir;
  const config = await loadAppConfig(appDataDir);
  const runtimes = await createRuntimes(config);
  const runtimeIds = [...runtimes.ids()];

  const active = new Map<
    string,
    { token: string; tools: WorkerToolset; coordinator: string; job: WorkerJobPayload }
  >();
  const toolServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const match = /^\/internal\/attempts\/([^/]+)\/tool$/.exec(url.pathname);
      if (!match || req.method !== 'POST') {
        sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'tool route not found' } });
        return;
      }
      const attemptId = decodeURIComponent(match[1]!);
      const attempt = active.get(attemptId);
      const auth = String(req.headers.authorization ?? '');
      const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
      const protocol = Number(req.headers['x-agent-protocol-version']);
      if (!attempt || token !== attempt.token || protocol !== AGENT_PROTOCOL_VERSION) {
        sendJson(res, 401, {
          ok: false,
          error: { code: 'unauthorized', message: 'missing or invalid attempt credentials' },
        });
        return;
      }
      const body = JSON.parse(await readBody(req)) as {
        tool?: string;
        args?: Record<string, unknown>;
      };
      const tool = body.tool;
      const args = body.args ?? {};
      const isQuestion = tool === 'askUser' || tool === 'workflow_ask_user';
      if (isQuestion) {
        const result = await callCoordinatorTool(
          attempt.coordinator,
          attemptId,
          attempt.token,
          tool!,
          args,
        );
        sendJson(res, 200, { ok: true, result });
        return;
      }
      let result: unknown;
      switch (tool) {
        case 'listInputs':
        case 'workflow_list_inputs':
          result = await attempt.tools.listInputs();
          break;
        case 'readInput':
        case 'workflow_read_input':
          result = await attempt.tools.readInput(String(args.path ?? ''));
          break;
        case 'readArtifact':
        case 'workflow_read_artifact':
          result = await attempt.tools.readArtifact(String(args.path ?? ''));
          break;
        case 'writeArtifact':
        case 'workflow_write_artifact':
          result = await attempt.tools.writeArtifact(
            String(args.path ?? ''),
            typeof args.content === 'string' ? args.content : String(args.content ?? ''),
          );
          break;
        default:
          throw Object.assign(new Error(`unknown tool: ${String(tool)}`), { code: 'unknown_tool' });
      }
      sendJson(res, 200, { ok: true, result: result ?? null });
    } catch (err) {
      sendJson(res, 200, { ok: false, error: toolError(err) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    toolServer.once('error', reject);
    toolServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = toolServer.address();
  if (!address || typeof address === 'string') throw new Error('worker tool server did not bind');
  const localToolBase = `http://127.0.0.1:${address.port}`;

  let stopping = false;
  let registered = false;
  let registerTask: Promise<void> | null = null;
  const register = async (): Promise<void> => {
    const response = await fetch(`${coordinator}/internal/workers/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        instanceId,
        name,
        protocolVersion: WORKER_PROTOCOL_VERSION,
        version: '0.6.0',
        runtimes: runtimeIds,
        concurrency,
      }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      throw new Error(payload.error?.message ?? `worker registration failed (${response.status})`);
    }
    registered = true;
    log('registered with coordinator', {
      name,
      instanceId,
      coordinator,
      runtimes: runtimeIds,
    });
  };
  const ensureRegistered = async (): Promise<void> => {
    if (registered) return;
    if (!registerTask) {
      registerTask = register().finally(() => {
        registerTask = null;
      });
    }
    await registerTask;
  };

  const pollJob = async (): Promise<WorkerJobPayload | null> => {
    const response = await fetch(
      `${coordinator}/internal/workers/${encodeURIComponent(name)}/jobs?wait=25000`,
      { headers: { 'x-brook-worker-id': instanceId } },
    );
    if (response.status === 404) {
      registered = false;
      throw new Error('worker registration is not available; reconnecting');
    }
    if (!response.ok) throw new Error(`worker job poll failed (${response.status})`);
    const payload = (await response.json()) as { job?: WorkerJobPayload | null };
    return payload.job ?? null;
  };

  const statusCheck = async (job: WorkerJobPayload) => {
    try {
      const response = await fetch(
        `${coordinator}/internal/workers/${encodeURIComponent(name)}/jobs/${encodeURIComponent(
          job.attemptId,
        )}/status`,
        {
          headers: {
            authorization: `Bearer ${bearer(job.token)}`,
            'x-brook-worker-id': instanceId,
          },
        },
      );
      if (response.status === 404) {
        return true;
      }
      if (!response.ok) return false;
      const payload = (await response.json()) as { cancel?: boolean };
      return payload.cancel === true;
    } catch {
      // Without a live coordinator there is nowhere to commit this attempt.
      return true;
    }
  };

  const runJob = async (job: WorkerJobPayload): Promise<void> => {
    const attemptDir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-worker-'));
    const inputsDir = path.join(attemptDir, 'inputs');
    const currentDir = path.join(attemptDir, 'current');
    const stagingDir = path.join(attemptDir, 'staging');
    const runtimeDir = path.join(attemptDir, 'runtime');
    await Promise.all([
      fs.mkdir(inputsDir, { recursive: true }),
      fs.mkdir(currentDir, { recursive: true }),
      fs.mkdir(stagingDir, { recursive: true }),
      fs.mkdir(runtimeDir, { recursive: true }),
    ]);

    try {
      for (const file of job.files) {
        const base = file.kind === 'input' ? inputsDir : currentDir;
        const abs = path.resolve(base, file.path);
        const root = path.resolve(base);
        if (!abs.startsWith(root + path.sep)) continue;
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, Buffer.from(file.data, 'base64'));
      }
      const request: AttemptRequest = {
        ...job.request,
        materials: {
          attemptDir,
          inputsDir,
          currentDir,
          stagingDir,
          workspaceDir: attemptDir,
        },
      };
      const { tools } = createAttemptTools({
        attemptDir,
        inputs: request.task.inputs,
        outputs: request.task.outputs,
      });
      active.set(job.attemptId, {
        token: job.token,
        tools,
        coordinator,
        job,
      });

      const controller = new AbortController();
      const statusTimer = setInterval(() => {
        void statusCheck(job).then((cancel) => {
          if (cancel) controller.abort();
        });
      }, 1000);
      statusTimer.unref?.();

      const runtime = runtimes.get(request.profile.runtimeId);
      let result: AttemptResult;
      if (!runtime) {
        result = runtimeUnavailableResult(request.profile.runtimeId);
      } else if (
        request.task.askUserLevel !== 'off' &&
        runtime.describe().capabilities.userQuestions !== true
      ) {
        result = {
          status: 'failed',
          code: 'agent_questions_unsupported',
          message: `agent runtime ${runtime.id} does not support owner questions required by ask_user_level ${request.task.askUserLevel}`,
        };
      } else {
        const host: AttemptHost = {
          signal: controller.signal,
          tools,
          askUser: async (question, signal) => {
            const answer = await callCoordinatorTool(
              coordinator,
              job.attemptId,
              job.token,
              'askUser',
              { question },
            );
            if (signal?.aborted) throw new Error('attempt aborted');
            return String(answer);
          },
          runtimeDir,
          report: () => undefined,
          toolBridge: {
            baseUrl: localToolBase,
            attemptId: job.attemptId,
            token: job.token,
            protocolVersion: AGENT_PROTOCOL_VERSION,
          },
        };
        try {
          result = await runtime.start(request, host);
        } catch (err) {
          result = {
            status: 'failed',
            code: 'adapter_error',
            message: String((err as Error)?.message ?? err),
          };
        }
      }
      clearInterval(statusTimer);

      const payload: WorkerCompletionPayload = {
        schema: 'worker-completion/v1',
        attemptId: job.attemptId,
        token: job.token,
        result,
        files:
          result.status === 'succeeded'
            ? await collectOutputs(stagingDir, request, job.returnPaths)
            : [],
        logs: [
                {
                  path: 'worker.json',
                  data: Buffer.from(
                    JSON.stringify(
                      {
                        worker: name,
                        attemptId: job.attemptId,
                        returnPaths: job.returnPaths,
                        status: result.status,
                        ...(result.status === 'failed' ? { code: result.code, message: result.message } : {}),
                        finishedAt: new Date().toISOString(),
                      },
                      null,
                      2,
                    ),
                  ).toString('base64'),
                },
              ],
        sessions: await collectDirectory(runtimeDir),
      };
      const completionResponse = await fetch(
        `${coordinator}/internal/workers/${encodeURIComponent(name)}/jobs/${encodeURIComponent(
          job.attemptId,
        )}/complete`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-brook-worker-id': instanceId,
          },
          body: JSON.stringify(payload),
        },
      )
        .then((response) => response)
        .catch((err) => {
          log('failed to send worker completion', {
            attemptId: job.attemptId,
            error: String((err as Error).message ?? err),
          });
          return null;
        });
      if (completionResponse && !completionResponse.ok && completionResponse.status < 500) {
        // Completion carries base64 files and can hit the coordinator's HTTP
        // body limit. Send a small, explicit failure so the attempt does not
        // hang until its execution timeout with no diagnostics.
        await fetch(
          `${coordinator}/internal/workers/${encodeURIComponent(name)}/jobs/${encodeURIComponent(
            job.attemptId,
          )}/complete`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-brook-worker-id': instanceId,
            },
            body: JSON.stringify({
              schema: 'worker-completion/v1',
              attemptId: job.attemptId,
              token: job.token,
              result: {
                status: 'failed',
                code: 'return_payload_rejected',
                message: `coordinator rejected the returned content with HTTP ${completionResponse.status}`,
              },
            }),
          },
        ).catch(() => undefined);
      }
    } finally {
      active.delete(job.attemptId);
      await fs.rm(attemptDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const slotLoop = async (): Promise<void> => {
    while (!stopping) {
      try {
        await ensureRegistered();
        const job = await pollJob();
        if (job) await runJob(job);
      } catch (err) {
        registered = false;
        log('worker loop retry', { error: String((err as Error).message ?? err) });
        await sleep(2000);
      }
    }
  };

  const heartbeat = setInterval(() => {
    if (!registered) return;
    void fetch(`${coordinator}/internal/workers/${encodeURIComponent(name)}/heartbeat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-brook-worker-id': instanceId,
      },
      body: '{}',
    })
      .then((response) => {
        if (response.status === 404) registered = false;
      })
      .catch(() => undefined);
  }, 10000);
  heartbeat.unref?.();

  log('starting worker mode', {
    name,
    instanceId,
    coordinator,
    concurrency,
    runtimes: runtimeIds,
  });
  const shutdown = () => {
    stopping = true;
    clearInterval(heartbeat);
    toolServer.close();
    setTimeout(() => process.exit(0), 100).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await Promise.all(Array.from({ length: concurrency }, () => slotLoop()));
}
