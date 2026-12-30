import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { McpProbeResult, McpServer, McpServerSummary } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useEnvironment, useMcpServers } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  Modal,
  PageHeader,
} from '../components';

interface McpDraft {
  id?: string;
  revision?: number;
  name: string;
  description: string;
  transport: 'stdio' | 'streamable-http';
  command: string;
  argsText: string;
  envText: string;
  url: string;
  headersText: string;
  credentialsText: string;
}

function emptyDraft(): McpDraft {
  return {
    name: '',
    description: '',
    transport: 'stdio',
    command: '',
    argsText: '',
    envText: '',
    url: '',
    headersText: '',
    credentialsText: '',
  };
}

function fromServer(server: McpServer): McpDraft {
  return {
    id: server.id,
    revision: server.revision,
    name: server.name,
    description: server.description ?? '',
    transport: server.transport,
    command: server.transport === 'stdio' ? server.command : '',
    argsText: server.transport === 'stdio' ? server.args.join('\n') : '',
    envText:
      server.transport === 'stdio'
        ? Object.entries(server.env)
            .map(([child, source]) => (child === source ? child : `${child}=${source}`))
            .join('\n')
        : '',
    url: server.transport === 'streamable-http' ? server.url : '',
    headersText:
      server.transport === 'streamable-http'
        ? Object.entries(server.headers)
            .map(([name, value]) => `${name}: ${value}`)
            .join('\n')
        : '',
    credentialsText:
      server.transport === 'streamable-http'
        ? Object.entries(server.credentials)
            .map(
              ([name, credential]) =>
                `${name}=${credential.env}${credential.prefix ? `|${credential.prefix}` : ''}`,
            )
            .join('\n')
        : '',
  };
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals < 0) out[line] = line;
    else out[line.slice(0, equals).trim()] = line.slice(equals + 1).trim();
  }
  return out;
}

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`Header line "${line}" must look like Name: value`);
    out[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return out;
}

function parseCredentials(text: string): Record<string, { env: string; prefix?: string }> {
  const out: Record<string, { env: string; prefix?: string }> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) {
      throw new Error(`Credential line "${line}" must look like Header=ENV_NAME or Header=ENV_NAME|prefix`);
    }
    const header = line.slice(0, equals).trim();
    const rest = line.slice(equals + 1);
    const bar = rest.indexOf('|');
    if (bar < 0) {
      out[header] = { env: rest.trim() };
    } else {
      out[header] = {
        env: rest.slice(0, bar).trim(),
        prefix: rest.slice(bar + 1),
      };
    }
  }
  return out;
}

function draftPayload(draft: McpDraft): Record<string, unknown> {
  return {
    schema: 'mcp-server/v1',
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name.trim(),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    ...(draft.transport === 'stdio'
      ? {
          transport: 'stdio',
          command: draft.command.trim(),
          args: draft.argsText
            .split(/\r?\n/)
            .map((value) => value.trim())
            .filter(Boolean),
          env: parseEnv(draft.envText),
        }
      : {
          transport: 'streamable-http',
          url: draft.url.trim(),
          headers: parseHeaders(draft.headersText),
          credentials: parseCredentials(draft.credentialsText),
        }),
    revision: draft.revision ?? 1,
  };
}

export function McpPage() {
  const serversQuery = useMcpServers();
  const environmentQuery = useEnvironment();
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<McpDraft | null>(null);
  const [probe, setProbe] = useState<McpProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; revision: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingServer, setLoadingServer] = useState(false);

  const configuredEnv = environmentQuery.data?.env ?? {};
  const markChanged = () => {
    void queryClient.invalidateQueries({ queryKey: ['mcp-servers'] });
    void queryClient.invalidateQueries({ queryKey: ['agents'] });
    void queryClient.invalidateQueries({ queryKey: ['environment'] });
  };

  const save = useMutation({
    mutationFn: async (draft: McpDraft) => {
      const payload = draftPayload(draft);
      if (!draft.id) {
        return api<McpServer>('/api/mcp-servers', { method: 'POST', body: payload });
      }
      return api<McpServer>(`/api/mcp-servers/${encodeURIComponent(draft.id)}`, {
        method: 'PUT',
        body: payload,
        ifMatch: draft.revision,
      });
    },
    onSuccess: () => {
      setEditor(null);
      setProbe(null);
      markChanged();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: async (target: { id: string; revision: number }) =>
      api<{ ok: boolean }>(`/api/mcp-servers/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        body: {},
        ifMatch: target.revision,
      }),
    onSuccess: () => {
      setDeleteTarget(null);
      markChanged();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: async (server: McpServerSummary) =>
      api<McpServer>(`/api/mcp-servers/${encodeURIComponent(server.id)}/duplicate`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: markChanged,
    onError: (err) => setError(errorMessage(err)),
  });

  const openServer = async (id: string) => {
    setError(null);
    setProbe(null);
    setLoadingServer(true);
    try {
      const server = await api<McpServer>(`/api/mcp-servers/${encodeURIComponent(id)}`);
      setEditor(fromServer(server));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingServer(false);
    }
  };

  const runProbe = async () => {
    if (!editor) return;
    setError(null);
    setProbe(null);
    setProbing(true);
    try {
      const payload = draftPayload(editor);
      if (!payload.id) payload.id = 'probe';
      const result = await api<McpProbeResult>('/api/mcp-servers/probe', {
        method: 'POST',
        body: { server: payload },
      });
      setProbe(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="MCP servers"
        subtitle="Reusable MCP connection definitions. Agents bind servers and grant specific tools; existing projects keep the server definitions they were created with."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setProbe(null);
              setEditor(emptyDraft());
            }}
          >
            New MCP server
          </button>
        }
      />
      <InfoBanner>
        MCP servers add external tools to AI Agents. Credentials stay in the shared environment
        variables: definitions store variable names only. Existing projects freeze their MCP
        definitions and tool grants; library edits apply to future projects.
      </InfoBanner>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {loadingServer && <Loading label="Loading MCP server…" />}
      {serversQuery.isLoading || environmentQuery.isLoading ? (
        <Loading label="Loading MCP servers…" />
      ) : (serversQuery.data ?? []).length === 0 ? (
        <EmptyState title="No MCP servers">
          <p>Create an MCP server definition, then grant its tools in an Agent.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(serversQuery.data ?? []).map((server) => (
            <div className="card" key={server.id}>
              <div className="project-card-head">
                <div>
                  <span className="card-title">{server.name}</span>
                  <div className="muted small">
                    {server.id} · rev {server.revision} · {server.transport}
                    {server.usedByAgents > 0
                      ? ` · used by ${server.usedByAgents} agent${server.usedByAgents === 1 ? '' : 's'}`
                      : ''}
                  </div>
                </div>
              </div>
              {server.description && <p className="muted small">{server.description}</p>}
              {server.envKeys.length > 0 && (
                <p className="muted small">
                  Environment variables:{' '}
                  {server.envKeys.map((key) => (
                    <code key={key} title={key in configuredEnv ? 'configured' : 'missing'}>
                      {key}
                      {key in configuredEnv ? '' : ' (missing)'}
                    </code>
                  ))}
                </p>
              )}
              <div className="button-row">
                <button
                  type="button"
                  className="button"
                  disabled={loadingServer}
                  onClick={() => void openServer(server.id)}
                >
                  Edit server
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={duplicate.isPending}
                  onClick={() => duplicate.mutate(server)}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setDeleteTarget({ id: server.id, name: server.name, revision: server.revision });
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editor && (
        <Modal
          wide
          title={editor.id ? `Edit MCP server “${editor.name}”` : 'New MCP server'}
          onClose={() => {
            setEditor(null);
            setProbe(null);
            setError(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="button"
                disabled={probing}
                onClick={() => void runProbe()}
              >
                {probing ? 'Probing…' : 'Probe and list tools'}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setEditor(null);
                  setProbe(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!editor.name.trim() || save.isPending || probing}
                onClick={() => save.mutate(editor)}
              >
                {save.isPending ? 'Saving…' : 'Save MCP server'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          <Field label="Name" hint="Names must be unique in the MCP library.">
            <input
              value={editor.name}
              onChange={(event) => setEditor({ ...editor, name: event.target.value })}
              autoFocus
            />
          </Field>
          <Field label="Description" hint="Shown in the library and Agent editor.">
            <input
              value={editor.description}
              onChange={(event) => setEditor({ ...editor, description: event.target.value })}
            />
          </Field>
          <Field label="Transport">
            <select
              value={editor.transport}
              onChange={(event) =>
                setEditor({
                  ...editor,
                  transport: event.target.value as McpDraft['transport'],
                })
              }
            >
              <option value="stdio">stdio (local command)</option>
              <option value="streamable-http">Streamable HTTP</option>
            </select>
          </Field>
          {editor.transport === 'stdio' ? (
            <>
              <Field label="Command" hint="Executed directly without a shell on the machine running the attempt.">
                <input
                  value={editor.command}
                  placeholder="e.g. npx"
                  onChange={(event) => setEditor({ ...editor, command: event.target.value })}
                />
              </Field>
              <Field label="Arguments" hint="One argument per line.">
                <textarea
                  className="mono-textarea"
                  rows={4}
                  value={editor.argsText}
                  onChange={(event) => setEditor({ ...editor, argsText: event.target.value })}
                />
              </Field>
              <Field
                label="Environment"
                hint="One CHILD_ENV=ENV_NAME per line, or just ENV_NAME when the names match. Values are read from the shared environment at attempt time. Do not reference runtime-reserved names such as BROOK_*, DSH_*, CODEX_*, OPENAI_*, DEEPSEEK_*, PATH, or HOME."
              >
                <textarea
                  className="mono-textarea"
                  rows={4}
                  value={editor.envText}
                  placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=GITHUB_MCP_TOKEN"
                  onChange={(event) => setEditor({ ...editor, envText: event.target.value })}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="URL">
                <input
                  value={editor.url}
                  placeholder="https://mcp.example.com/mcp"
                  onChange={(event) => setEditor({ ...editor, url: event.target.value })}
                />
              </Field>
              <Field
                label="Headers"
                hint="Non-secret request headers, one Name: value per line. Put credentials under credential headers instead."
              >
                <textarea
                  className="mono-textarea"
                  rows={3}
                  value={editor.headersText}
                  placeholder="X-Brook-Client: 1"
                  onChange={(event) => setEditor({ ...editor, headersText: event.target.value })}
                />
              </Field>
              <Field
                label="Credential headers"
                hint="One Header=ENV_NAME per line. Add |prefix when needed, for example Authorization=DOCS_TOKEN|Bearer . Environment variable names cannot be runtime-reserved names such as BROOK_* or OPENAI_*."
              >
                <textarea
                  className="mono-textarea"
                  rows={3}
                  value={editor.credentialsText}
                  placeholder="Authorization=DOCS_TOKEN|Bearer "
                  onChange={(event) =>
                    setEditor({ ...editor, credentialsText: event.target.value })
                  }
                />
              </Field>
            </>
          )}
          {probe && (
            <div className="card">
              <div className="card-head">
                <h3>
                  Tools
                  {probe.serverInfo?.name
                    ? ` — ${probe.serverInfo.name}${probe.serverInfo.version ? ` ${probe.serverInfo.version}` : ''}`
                    : ''}
                </h3>
              </div>
              {probe.tools.length === 0 ? (
                <p className="muted small">The server returned no tools.</p>
              ) : (
                <ul className="issue-list">
                  {probe.tools.map((tool) => (
                    <li key={tool.name}>
                      <strong>{tool.name}</strong>
                      {tool.description ? (
                        <span className="muted small"> — {tool.description}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="muted small">
            Probing starts a local stdio process or contacts the HTTP endpoint, lists tools, and
            closes. It never calls a tool. Local credentials resolve on this coordinator; remote
            workers use their own environment.
          </p>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title={`Delete “${deleteTarget.name}”?`}
          onClose={() => {
            setDeleteTarget(null);
            setError(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget)}
              >
                {remove.isPending ? 'Deleting…' : 'Delete MCP server'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          <p>
            A server still bound by an Agent cannot be deleted. Existing projects keep their own
            MCP server snapshots.
          </p>
        </Modal>
      )}
    </div>
  );
}
