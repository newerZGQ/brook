import { useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  McpBinding,
  McpProbeResult,
  McpServer,
  McpServerSummary,
} from '@brook/contracts';
import { api, errorMessage } from './api';

interface LoadedTools {
  loading?: boolean;
  error?: string;
  result?: McpProbeResult;
}

export function McpBindingEditor({
  bindings,
  servers,
  onChange,
}: {
  bindings: McpBinding[];
  servers: McpServerSummary[];
  onChange: (bindings: McpBinding[]) => void;
}) {
  const [loaded, setLoaded] = useState<Record<string, LoadedTools>>({});

  const updateBinding = (index: number, next: McpBinding) => {
    onChange(bindings.map((binding, current) => (current === index ? next : binding)));
  };

  const loadTools = async (serverId: string) => {
    setLoaded((current) => ({ ...current, [serverId]: { loading: true } }));
    try {
      const server = await api<McpServer>(`/api/mcp-servers/${encodeURIComponent(serverId)}`);
      const result = await api<McpProbeResult>('/api/mcp-servers/probe', {
        method: 'POST',
        body: { server },
      });
      setLoaded((current) => ({ ...current, [serverId]: { result } }));
    } catch (err) {
      setLoaded((current) => ({
        ...current,
        [serverId]: { error: errorMessage(err) },
      }));
    }
  };

  if (servers.length === 0) {
    return (
      <p className="muted small">
        No MCP servers yet. Create a connection in the <Link to="/mcp">MCP library</Link>.
      </p>
    );
  }

  return (
    <div>
      <div className="skill-checklist">
        {servers.map((server) => {
          const index = bindings.findIndex((binding) => binding.server === server.id);
          const checked = index >= 0;
          return (
            <label className="checkbox skill-checklist-row" key={server.id}>
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => {
                  if (event.target.checked) {
                    onChange([...bindings, { server: server.id, tools: [] }]);
                  } else {
                    onChange(bindings.filter((binding) => binding.server !== server.id));
                  }
                }}
              />
              <span>
                <strong>{server.name}</strong>{' '}
                <span className="muted small">
                  ({server.id}, {server.transport})
                </span>
                {server.description ? (
                  <span className="muted small"> — {server.description}</span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>

      {bindings.map((binding, index) => {
        const server = servers.find((item) => item.id === binding.server);
        const probe = loaded[binding.server];
        const selected = binding.tools === 'all' ? [] : binding.tools;
        return (
          <div className="card" key={binding.server}>
            <div className="project-card-head">
              <div>
                <span className="card-title">{server?.name ?? binding.server}</span>
                <div className="muted small">
                  {binding.server}
                  {server ? ` · ${server.transport}` : ' · server no longer in the library'}
                </div>
              </div>
              <button
                type="button"
                className="button small"
                onClick={() => onChange(bindings.filter((_item, current) => current !== index))}
              >
                Remove
              </button>
            </div>
            <div className="button-row">
              <label className="checkbox">
                <input
                  type="radio"
                  name={`mcp-tools-${binding.server}`}
                  checked={binding.tools === 'all'}
                  onChange={() => updateBinding(index, { ...binding, tools: 'all' })}
                />
                All tools
              </label>
              <label className="checkbox">
                <input
                  type="radio"
                  name={`mcp-tools-${binding.server}`}
                  checked={binding.tools !== 'all'}
                  onChange={() => updateBinding(index, { ...binding, tools: [] })}
                />
                Selected tools
              </label>
            </div>
            {binding.tools === 'all' ? (
              <p className="muted small">
                All tools currently offered by this server, plus any tools it adds later, are
                available to the model. Calls execute without a per-call confirmation.
              </p>
            ) : (
              <>
                <p className="muted small">
                  Raw tool names, comma-separated. At least one is required.{' '}
                  <button
                    type="button"
                    className="link-button"
                    disabled={probe?.loading}
                    onClick={() => void loadTools(binding.server)}
                  >
                    {probe?.loading ? 'Loading tools…' : 'Load tools'}
                  </button>
                </p>
                <input
                  value={selected.join(', ')}
                  placeholder="search_issues, get_issue"
                  onChange={(event) =>
                    updateBinding(index, {
                      ...binding,
                      tools: event.target.value
                        .split(',')
                        .map((value) => value.trim())
                        .filter(Boolean),
                    })
                  }
                />
                {probe?.error && <p className="field-error">{probe.error}</p>}
                {probe?.result && (
                  <div className="skill-checklist">
                    {probe.result.tools.length === 0 ? (
                      <p className="muted small">The server listed no tools.</p>
                    ) : (
                      probe.result.tools.map((tool) => (
                        <label className="checkbox skill-checklist-row" key={tool.name}>
                          <input
                            type="checkbox"
                            checked={selected.includes(tool.name)}
                            onChange={(event) => {
                              const next = event.target.checked
                                ? [...selected, tool.name]
                                : selected.filter((name) => name !== tool.name);
                              updateBinding(index, { ...binding, tools: next });
                            }}
                          />
                          <span>
                            <strong>{tool.name}</strong>
                            {tool.description ? (
                              <span className="muted small"> — {tool.description}</span>
                            ) : null}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                )}
                {selected.length === 0 && (
                  <p className="field-error">Select at least one tool before saving.</p>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
