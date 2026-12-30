import type {
  AgentDefinition,
  IoSpec,
  OutputSpec,
  StringParameters,
  TransferSpec,
} from '@brook/contracts';
import { Field } from './components';

/**
 * Editor for every workspace file an agent may access. It is rendered under the
 * Context tab so paths, files, and environment resources live in one place.
 */
export function AgentFilesEditor({
  agent,
  onChange,
}: {
  agent: AgentDefinition;
  onChange: (next: AgentDefinition) => void;
}) {
  const patch = (next: Partial<AgentDefinition>) => onChange({ ...agent, ...next });

  const addInput = () =>
    patch({
      inputs: [...agent.inputs, { path: '', required: true, description: '' }],
    });

  const updateInput = (index: number, next: Partial<IoSpec>) =>
    patch({
      inputs: agent.inputs.map((entry, current) =>
        current === index ? { ...entry, ...next } : entry,
      ),
    });

  const removeInput = (index: number) =>
    patch({ inputs: agent.inputs.filter((_entry, current) => current !== index) });

  const addOutput = () =>
    patch({
      outputs: [...agent.outputs, { path: '', description: '' }],
    });

  const updateOutput = (index: number, next: Partial<OutputSpec>) =>
    patch({
      outputs: agent.outputs.map((entry, current) =>
        current === index ? { ...entry, ...next } : entry,
      ),
    });

  const removeOutput = (index: number) =>
    patch({ outputs: agent.outputs.filter((_entry, current) => current !== index) });

  const updateStringParams = (next: StringParameters | undefined) => {
    if (!next) {
      const copy = { ...agent };
      delete copy.string_params;
      onChange(copy);
      return;
    }
    patch({ string_params: next });
  };

  const addStringParameter = () => {
    if (agent.string_params) {
      updateStringParams({
        ...agent.string_params,
        entries: [
          ...agent.string_params.entries,
          { name: '', value: '', description: '', required: true },
        ],
      });
    } else {
      updateStringParams({
        path: `inputs/${agent.id}.json`,
        entries: [{ name: '', value: '', description: '', required: true }],
      });
    }
  };

  const updateStringParameter = (
    index: number,
    next: Partial<NonNullable<AgentDefinition['string_params']>['entries'][number]>,
  ) => {
    if (!agent.string_params) return;
    updateStringParams({
      ...agent.string_params,
      entries: agent.string_params.entries.map((entry, current) =>
        current === index ? { ...entry, ...next } : entry,
      ),
    });
  };

  const removeStringParameter = (index: number) => {
    if (!agent.string_params) return;
    const entries = agent.string_params.entries.filter((_entry, current) => current !== index);
    if (entries.length === 0) {
      updateStringParams(undefined);
    } else {
      updateStringParams({ ...agent.string_params, entries });
    }
  };

  const updateTransfer = (direction: 'push' | 'pull', next: Partial<TransferSpec>) => {
    const current = direction === 'push' ? agent.push : agent.pull;
    if (!current) return;
    patch({ [direction]: { ...current, ...next } });
  };

  return (
    <div className="context-files-editor">
      <div className="sidebar-section">
        <div className="card-head">
          <h3>Input files</h3>
          <button type="button" className="button small" onClick={addInput}>
            + Input
          </button>
        </div>
        {agent.inputs.length === 0 ? (
          <p className="muted small">No declared inputs.</p>
        ) : (
          agent.inputs.map((input, index) => (
            <div className="context-file-row" key={index}>
              <input
                value={input.path}
                placeholder="inputs/notes.md or inputs/"
                aria-label={`Input ${index + 1} path`}
                onChange={(event) => updateInput(index, { path: event.target.value })}
              />
              <input
                value={input.description}
                placeholder="Description"
                aria-label={`Input ${index + 1} description`}
                onChange={(event) => updateInput(index, { description: event.target.value })}
              />
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={input.required}
                  onChange={(event) => updateInput(index, { required: event.target.checked })}
                />
                Required
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove input ${index + 1}`}
                onClick={() => removeInput(index)}
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>

      <div className="sidebar-section">
        <div className="card-head">
          <h3>Output files</h3>
          <button type="button" className="button small" onClick={addOutput}>
            + Output
          </button>
        </div>
        {agent.outputs.length === 0 ? (
          <p className="muted small">No declared outputs.</p>
        ) : (
          agent.outputs.map((output, index) => (
            <div className="context-file-row" key={index}>
              <input
                value={output.path}
                placeholder="artifacts/result.md"
                aria-label={`Output ${index + 1} path`}
                onChange={(event) => updateOutput(index, { path: event.target.value })}
              />
              <input
                value={output.description}
                placeholder="Description"
                aria-label={`Output ${index + 1} description`}
                onChange={(event) => updateOutput(index, { description: event.target.value })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove output ${index + 1}`}
                onClick={() => removeOutput(index)}
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>

      <div className="sidebar-section">
        <div className="card-head">
          <h3>String parameter file</h3>
          <button type="button" className="button small" onClick={addStringParameter}>
            + Parameter
          </button>
        </div>
        {!agent.string_params ? (
          <p className="muted small">No string parameters.</p>
        ) : (
          <>
            <Field
              label="Parameters file"
              hint="Workspace-relative JSON file holding all string parameters for this agent."
            >
              <input
                value={agent.string_params.path}
                onChange={(event) =>
                  updateStringParams({ ...agent.string_params!, path: event.target.value })
                }
              />
            </Field>
            {agent.string_params.entries.map((entry, index) => (
              <div className="param-entry" key={index}>
                <div className="param-row">
                  <input
                    value={entry.name}
                    placeholder="Parameter name"
                    onChange={(event) => updateStringParameter(index, { name: event.target.value })}
                  />
                  <input
                    value={entry.value}
                    placeholder="Initial value"
                    onChange={(event) =>
                      updateStringParameter(index, { value: event.target.value })
                    }
                  />
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={entry.required}
                      onChange={(event) =>
                        updateStringParameter(index, { required: event.target.checked })
                      }
                    />
                    Required
                  </label>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Remove string parameter"
                    onClick={() => removeStringParameter(index)}
                  >
                    ×
                  </button>
                </div>
                <input
                  className="param-description"
                  value={entry.description}
                  placeholder="Describe this parameter (visible to owners)"
                  onChange={(event) =>
                    updateStringParameter(index, { description: event.target.value })
                  }
                />
              </div>
            ))}
          </>
        )}
      </div>

      {agent.push && (
        <div className="sidebar-section">
          <div className="card-head">
            <h3>Push paths</h3>
          </div>
          <div className="defaults-grid">
            <Field label="Source">
              <input
                value={agent.push.source}
                onChange={(event) => updateTransfer('push', { source: event.target.value })}
              />
            </Field>
            <Field label="Target">
              <input
                value={agent.push.target}
                onChange={(event) => updateTransfer('push', { target: event.target.value })}
              />
            </Field>
          </div>
        </div>
      )}

      {agent.pull && (
        <div className="sidebar-section">
          <div className="card-head">
            <h3>Pull paths</h3>
          </div>
          <div className="defaults-grid">
            <Field label="Source">
              <input
                value={agent.pull.source}
                onChange={(event) => updateTransfer('pull', { source: event.target.value })}
              />
            </Field>
            <Field label="Target">
              <input
                value={agent.pull.target}
                onChange={(event) => updateTransfer('pull', { target: event.target.value })}
              />
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}
