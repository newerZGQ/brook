import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const PLATFORM_PACKAGE: Record<string, string> = {
  'x86_64-unknown-linux-musl': '@openai/codex-linux-x64',
  'aarch64-unknown-linux-musl': '@openai/codex-linux-arm64',
  'x86_64-apple-darwin': '@openai/codex-darwin-x64',
  'aarch64-apple-darwin': '@openai/codex-darwin-arm64',
  'x86_64-pc-windows-msvc': '@openai/codex-win32-x64',
  'aarch64-pc-windows-msvc': '@openai/codex-win32-arm64',
};

function targetTriple(): string {
  const { platform, arch } = process;
  if ((platform === 'linux' || platform === 'android') && arch === 'x64') {
    return 'x86_64-unknown-linux-musl';
  }
  if ((platform === 'linux' || platform === 'android') && arch === 'arm64') {
    return 'aarch64-unknown-linux-musl';
  }
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  throw new Error(`Unsupported platform for Codex SDK: ${platform} (${arch})`);
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function bundledCodexBinary(): string {
  const triple = targetTriple();
  const platformPackage = PLATFORM_PACKAGE[triple];
  if (!platformPackage) throw new Error(`Unsupported Codex target triple: ${triple}`);
  const req = createRequire(import.meta.url);
  const codexPkgPath = req.resolve('@openai/codex/package.json');
  const platformPkgPath = createRequire(codexPkgPath).resolve(`${platformPackage}/package.json`);
  const vendorRoot = path.join(path.dirname(platformPkgPath), 'vendor');
  const binaryName = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const packageRoot = path.join(vendorRoot, triple);
  const candidates = [
    path.join(packageRoot, 'bin', binaryName),
    path.join(packageRoot, 'codex', binaryName),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  throw new Error(
    `Unable to locate the Codex CLI binary for ${triple}. Ensure @openai/codex is installed with its optional platform package.`,
  );
}

export function resolveExecutable(name: string): string | undefined {
  if (name.includes('/') || path.isAbsolute(name)) {
    const candidate = path.resolve(name);
    return existsSync(candidate) ? candidate : undefined;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return path.resolve(candidate);
  }
  return undefined;
}
