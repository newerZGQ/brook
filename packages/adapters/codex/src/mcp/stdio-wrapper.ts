/**
 * Safe stdio launcher for one Codex MCP server. Codex supplies this wrapper
 * with a small allowlisted set of parent environment variables; this process
 * then starts the real MCP server with a scrubbed baseline plus the exact
 * environment variables the binding requested.
 */
import { spawn } from 'node:child_process';

const SAFE_BASELINE = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'PATHEXT',
] as const;

function parseMapping(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('BROOK_MCP_ENV_MAP must be an object');
  }
  const out: Record<string, string> = {};
  for (const [child, source] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof source !== 'string') throw new Error('BROOK_MCP_ENV_MAP values must be strings');
    out[child] = source;
  }
  return out;
}

const separator = process.argv.indexOf('--');
const command = separator >= 0 ? process.argv[separator + 1] : undefined;
if (!command) {
  process.stderr.write('MCP stdio launcher: missing command after --\n');
  process.exit(2);
}

let mapping: Record<string, string>;
try {
  mapping = parseMapping(process.env.BROOK_MCP_ENV_MAP);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(2);
}

const env: NodeJS.ProcessEnv = {};
for (const key of SAFE_BASELINE) {
  if (process.env[key] !== undefined) env[key] = process.env[key];
}
for (const [child, source] of Object.entries(mapping)) {
  if (process.env[source] !== undefined) env[child] = process.env[source];
}

const args = separator >= 0 ? process.argv.slice(separator + 2) : [];
const child = spawn(command, args, {
  cwd: process.env.BROOK_MCP_CWD || process.cwd(),
  env,
  stdio: 'inherit',
});

const forward = (signal: NodeJS.Signals) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGTERM', () => forward('SIGTERM'));
process.on('SIGINT', () => forward('SIGINT'));
child.on('error', (error) => {
  process.stderr.write(`MCP stdio launcher: ${error.message}\n`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
