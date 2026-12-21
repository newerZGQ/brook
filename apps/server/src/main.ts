import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadAppConfig,
  readAppDataLocationState,
  resolveAppDataLocation,
} from '@brook/core';
import { buildApp } from './app.js';
import { createService } from './bootstrap.js';
import { SseHub } from './sse.js';
import { WorkspaceWatcher } from './watcher.js';
import { runWorker } from './worker.js';

const log = (message: string, details?: Record<string, unknown>) => {
  if (details) console.log(`[brook] ${message}`, details);
  else console.log(`[brook] ${message}`);
};

async function main(): Promise<void> {
  const role = process.env.BROOK_ROLE?.trim() || 'coordinator';
  if (role === 'worker') {
    await runWorker();
    return;
  }
  if (role !== 'coordinator') {
    throw new Error(`BROOK_ROLE must be "coordinator" or "worker", received "${role}"`);
  }
  const launchDir = path.resolve(
    process.env.BROOK_APP_DATA ?? path.resolve(process.cwd(), 'app-data'),
  );
  const resolvedLocation = await resolveAppDataLocation(launchDir);
  const appDataDir = resolvedLocation.appDataDir;
  const config = await loadAppConfig(appDataDir);
  const host = process.env.BROOK_HOST ?? config.server.host;
  const port = Number(process.env.BROOK_PORT ?? config.server.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`invalid port: ${process.env.BROOK_PORT ?? config.server.port}`);
  }
  const hub = new SseHub();
  const { service, conversations } = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: `http://127.0.0.1:${port}`,
    deferScheduling: true,
    log,
  });
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = process.env.BROOK_WEB_DIST ?? path.resolve(here, '../../web/dist');
  const appDataLocation = await readAppDataLocationState(launchDir, appDataDir);
  const { app } = await buildApp({
    service,
    hub,
    conversations,
    webDist,
    logger: false,
    appDataLocation,
  });
  await app.listen({ host, port });
  service.startScheduling();
  const projectRoot = config.paths.projects ?? path.join(appDataDir, 'projects');
  const watcher = new WorkspaceWatcher(projectRoot, service, hub, log);
  await watcher.start();
  console.log(`Brook is listening on http://${host}:${port}`);
  console.log(`App data: ${appDataDir}`);
  if (launchDir !== appDataDir) console.log(`App data launch directory: ${launchDir}`);
  console.log(`Serving web UI: ${webDist}`);

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    log(`shutting down (${signal})`);
    watcher.close();
    await conversations.shutdown().catch(() => undefined);
    hub.closeAll();
    await app.close().catch(() => undefined);
    await service.shutdown().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[brook] fatal startup error', err);
  process.exit(1);
});
