import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

// Playwright owns this process. Start a fresh app-data directory with the
// default fake-agent profiles so UI tests are deterministic and isolated.
const appData = path.resolve('tmp/e2e-app-data');
rmSync(appData, { recursive: true, force: true });
mkdirSync(appData, { recursive: true });

const child = spawn(process.execPath, [path.resolve('apps/server/dist/main.js')], {
  env: {
    ...process.env,
    BROOK_APP_DATA: appData,
    BROOK_PORT: '8790',
    BROOK_HOST: '127.0.0.1',
    BROOK_WEB_DIST: path.resolve('apps/web/dist'),
  },
  stdio: 'inherit',
});

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
