import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  mcpServerEnvKeys,
  mcpServerSchema,
  isReservedMcpSourceEnvName,
  type McpServer,
  type McpServerSummary,
  type ValidationIssue,
  type ValidationResult,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { badRequest, notFound, revisionConflict } from './errors.js';
import {
  assertUniqueName,
  generateLibraryId,
  nextCopyName,
  trimNameInput,
  withGeneratedId,
} from './library-ids.js';

const RESERVED_ID = /^brook(?:$|[-_])/;
const SENSITIVE_STATIC_HEADER =
  /(authorization|api[-_]?key|token|cookie|secret|credential)/i;

export interface ValidateMcpServerOutcome {
  server?: McpServer;
  result: ValidationResult;
}

function issue(
  path: string,
  code: string,
  message: string,
  severity: 'error' | 'warning' = 'error',
): ValidationIssue {
  return { code, message, path, severity };
}

function hasUnsafeCharacters(value: string): boolean {
  return value.includes('\0') || value.includes('\r') || value.includes('\n');
}

/**
 * Validate one MCP server definition. Schema errors are reported alongside
 * the secret-boundary rules the browser cannot enforce: authentication
 * material belongs in `credentials` / `env` references, never literals.
 */
export function validateMcpServer(input: unknown): ValidateMcpServerOutcome {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const parsed = mcpServerSchema.safeParse(input);
  if (!parsed.success) {
    for (const item of parsed.error.issues) {
      errors.push(
        issue(
          item.path.join('.'),
          'schema',
          `${item.path.join('.') || '(root)'}: ${item.message}`,
        ),
      );
    }
    return { result: { valid: false, errors, warnings } };
  }
  const server = parsed.data;

  if (RESERVED_ID.test(server.id)) {
    errors.push(
      issue(
        'id',
        'reserved_mcp_id',
        `MCP server id "${server.id}" is reserved for Brook's built-in tool bridges`,
      ),
    );
  }
  if (hasUnsafeCharacters(server.name) || (server.description ?? '').includes('\0')) {
    errors.push(issue('name', 'invalid_text', 'MCP server text must not contain control characters'));
  }

  if (server.transport === 'stdio') {
    if (hasUnsafeCharacters(server.command)) {
      errors.push(issue('command', 'invalid_command', 'MCP command must be one executable name or path'));
    }
    for (const [index, arg] of server.args.entries()) {
      if (arg.includes('\0')) {
        errors.push(issue(`args.${index}`, 'invalid_argument', 'MCP arguments must not contain NUL'));
      }
    }
    for (const [child, source] of Object.entries(server.env)) {
      if (isReservedMcpSourceEnvName(source)) {
        errors.push(
          issue(
            `env.${child}`,
            'reserved_mcp_env',
            `environment variable "${source}" is reserved by the runtime or bridge and cannot be referenced by an MCP server`,
          ),
        );
      }
    }
  } else {
    let url: URL | undefined;
    try {
      url = new URL(server.url);
    } catch {
      errors.push(issue('url', 'invalid_url', 'MCP URL is invalid'));
    }
    if (url) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        errors.push(issue('url', 'invalid_url_scheme', 'MCP URL must use http or https'));
      }
      if (url.username || url.password) {
        errors.push(
          issue('url', 'url_contains_credentials', 'MCP URL must not embed a username or password'),
        );
      }
      if (
        url.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
      ) {
        warnings.push(
          issue(
            'url',
            'insecure_mcp_url',
            'MCP URL uses plain HTTP outside loopback; use HTTPS when credentials are sent',
            'warning',
          ),
        );
      }
    }

    for (const [header, value] of Object.entries(server.headers)) {
      if (SENSITIVE_STATIC_HEADER.test(header)) {
        errors.push(
          issue(
            `headers.${header}`,
            'credential_header_literal',
            `header "${header}" looks credential-bearing; define it under credentials with an environment variable`,
          ),
        );
      }
      if (hasUnsafeCharacters(value)) {
        errors.push(
          issue(`headers.${header}`, 'invalid_header_value', `header "${header}" contains control characters`),
        );
      }
    }
    const staticHeaderNames = new Set(
      Object.keys(server.headers).map((header) => header.toLowerCase()),
    );
    for (const [header, credential] of Object.entries(server.credentials)) {
      if (staticHeaderNames.has(header.toLowerCase())) {
        errors.push(
          issue(
            `credentials.${header}`,
            'duplicate_header',
            `header "${header}" is defined in both headers and credentials`,
          ),
        );
      }
      if (hasUnsafeCharacters(credential.env) || hasUnsafeCharacters(credential.prefix ?? '')) {
        errors.push(
          issue(`credentials.${header}`, 'invalid_credential', `credential "${header}" contains control characters`),
        );
      }
      if (isReservedMcpSourceEnvName(credential.env)) {
        errors.push(
          issue(
            `credentials.${header}`,
            'reserved_mcp_env',
            `environment variable "${credential.env}" is reserved by the runtime or bridge and cannot be referenced by an MCP server`,
          ),
        );
      }
    }
  }

  return {
    server,
    result: { valid: errors.length === 0, errors, warnings },
  };
}

export function mcpServerToSummary(
  server: McpServer,
  usedByAgents = 0,
): McpServerSummary {
  return {
    id: server.id,
    name: server.name,
    revision: server.revision,
    ...(server.description ? { description: server.description } : {}),
    transport: server.transport,
    envKeys: mcpServerEnvKeys(server),
    usedByAgents,
  };
}

/**
 * Application-level library of MCP server connection definitions. The
 * library stores only non-secret transport configuration, commands, URLs,
 * static headers, and shared environment references.
 */
export class McpServerLibrary {
  constructor(private readonly options: { dir: string }) {}

  private get dir(): string {
    return this.options.dir;
  }

  private fileFor(id: string): string {
    return path.join(this.dir, `${id}.yaml`);
  }

  private async exists(id: string): Promise<boolean> {
    return fs.access(this.fileFor(id)).then(() => true).catch(() => false);
  }

  async init(): Promise<void> {
    await ensureDir(this.dir);
  }

  async list(): Promise<McpServer[]> {
    await ensureDir(this.dir);
    const files = (await fs.readdir(this.dir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    const out: McpServer[] = [];
    for (const file of files.sort()) {
      try {
        const parsed = mcpServerSchema.safeParse(
          YAML.parse(await fs.readFile(path.join(this.dir, file), 'utf8')),
        );
        if (parsed.success && validateMcpServer(parsed.data).result.valid) out.push(parsed.data);
      } catch {
        // A malformed library entry is skipped and remains on disk.
      }
    }
    return out;
  }

  async get(id: string): Promise<McpServer> {
    const raw = await fs.readFile(this.fileFor(id), 'utf8').catch(() => null);
    if (raw === null) throw notFound(`MCP server not found: ${id}`);
    let parsed;
    try {
      parsed = mcpServerSchema.safeParse(YAML.parse(raw));
    } catch (err) {
      throw badRequest(`MCP server "${id}" is not valid YAML: ${(err as Error).message}`);
    }
    if (!parsed.success) {
      throw badRequest(`MCP server "${id}" is invalid`, { errors: parsed.error.issues });
    }
    const validation = validateMcpServer(parsed.data);
    if (!validation.result.valid) {
      throw badRequest(`MCP server "${id}" is invalid`, { errors: validation.result.errors });
    }
    return parsed.data;
  }

  validateEntry(input: unknown): ValidationResult {
    return validateMcpServer(input).result;
  }

  validateForWrite(input: unknown): McpServer {
    const outcome = validateMcpServer(input);
    if (!outcome.server || !outcome.result.valid) {
      throw badRequest('MCP server validation failed', { errors: outcome.result.errors });
    }
    return outcome.server;
  }

  async create(input: unknown): Promise<McpServer> {
    const prepared = await withGeneratedId(input, {
      prefix: 'mcp',
      exists: (id) => this.exists(id),
      maxLength: 32,
    });
    const server = this.validateForWrite(prepared);
    assertUniqueName('MCP server', server.name, await this.list(), server.id);
    if (await this.exists(server.id)) throw badRequest(`MCP server already exists: ${server.id}`);
    await atomicWrite(this.fileFor(server.id), toYaml(server));
    return server;
  }

  async update(id: string, input: unknown, expectedRevision?: number): Promise<McpServer> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('MCP server revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    const incoming = trimNameInput(input) as Partial<McpServer>;
    const server = this.validateForWrite({
      ...incoming,
      id,
      revision: current.revision + 1,
    });
    assertUniqueName('MCP server', server.name, await this.list(), id);
    await atomicWrite(this.fileFor(id), toYaml(server));
    return server;
  }

  async duplicate(id: string, newId?: string, name?: string): Promise<McpServer> {
    const source = await this.get(id);
    const existing = await this.list();
    const targetName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : nextCopyName(source.name, existing.map((item) => item.name));
    const targetId =
      (typeof newId === 'string' ? newId.trim() : '') ||
      (await generateLibraryId({
        prefix: 'mcp',
        name: targetName,
        exists: (candidate) => this.exists(candidate),
        maxLength: 32,
      }));
    if (await this.exists(targetId)) throw badRequest(`MCP server already exists: ${targetId}`);
    assertUniqueName('MCP server', targetName, existing, targetId);
    const server = this.validateForWrite({
      ...source,
      id: targetId,
      name: targetName,
      revision: 1,
    });
    await atomicWrite(this.fileFor(targetId), toYaml(server));
    return server;
  }

  async delete(id: string, expectedRevision?: number): Promise<void> {
    const current = await this.get(id);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw revisionConflict('MCP server revision mismatch', {
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    await fs.unlink(this.fileFor(id)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw notFound(`MCP server not found: ${id}`);
      throw err;
    });
  }
}
