import { useEffect, useState } from 'react';
import type { AiSpec, ScriptSpec, SkillSummary, TransferSpec } from '@brook/contracts';
import { Link } from 'react-router-dom';
import type { RuntimeInfo } from './types';
import { errorMessage } from './api';
import { agentAdapterLabel, agentRuntimeIdLabel } from './agent-labels';
import { AskUserLevelField, Field } from './components';
import { useRuntimeModels } from './hooks';

export type WorkerMode = 'none' | 'ai' | 'script' | 'push' | 'pull';

export interface WorkerValue {
  ai?: AiSpec;
  script?: ScriptSpec;
  push?: TransferSpec;
  pull?: TransferSpec;
}

export function workerModeOf(value: {
  ai?: unknown;
  script?: unknown;
  push?: unknown;
  pull?: unknown;
}): WorkerMode {
  if (value.ai) return 'ai';
  if (value.script) return 'script';
  if (value.push) return 'push';
  if (value.pull) return 'pull';
  return 'none';
}

const SCRIPT_EXAMPLE = `export default async function (ctx) {
  const notes = await ctx.readInput('inputs/notes.md');
  await ctx.writeArtifact(
    'artifacts/draft.md',
    '# Draft\\n\\n' + notes,
  );
}`;

const CUSTOM_MODEL_VALUE = '__custom_model__';

function agentOptionLabel(id: string): string {
  const name = agentRuntimeIdLabel(id);
  return name === id ? id : `${name} (${id})`;
}

export function WorkerEditor({
  ai,
  script,
  push,
  pull,
  runtimeList,
  defaultAgent,
  skills,
  defaultRetries,
  defaultTimeoutSeconds,
  onChange,
}: {
  ai?: AiSpec;
  script?: ScriptSpec;
  push?: TransferSpec;
  pull?: TransferSpec;
  runtimeList: RuntimeInfo[];
  defaultAgent: string;
  skills: SkillSummary[];
  defaultRetries: number;
  defaultTimeoutSeconds: number;
  onChange: (next: WorkerValue) => void;
}) {
  const mode = workerModeOf({ ai, script, push, pull });
  const selectedRuntime = ai ? runtimeList.find((runtime) => runtime.id === ai.agent) : undefined;
  const modelDiscoverySupported =
    selectedRuntime?.adapter === 'builtin:dsh' || selectedRuntime?.adapter === 'builtin:codex';
  const modelsQuery = useRuntimeModels(
    modelDiscoverySupported ? selectedRuntime?.id : undefined,
  );
  const [manualModel, setManualModel] = useState(false);

  useEffect(() => {
    setManualModel(false);
  }, [ai?.agent]);

  const discoveredModels = modelDiscoverySupported ? (modelsQuery.data?.models ?? []) : [];
  const modelError =
    modelDiscoverySupported && modelsQuery.isError ? errorMessage(modelsQuery.error) : null;
  const modelLoading = modelDiscoverySupported && modelsQuery.isLoading;
  const currentModel = ai?.model ?? '';
  const currentModelListed = discoveredModels.some((model) => model.id === currentModel);
  const useModelSelector = modelDiscoverySupported && !modelError;
  const modelHint = modelError
    ? `Could not load models from the runtime base URL: ${modelError}. Enter a model ID manually, or update the runtime in Settings.`
    : useModelSelector
      ? modelLoading
        ? 'Loading models from the runtime base URL…'
        : `Models loaded from ${modelsQuery.data?.baseUrl ?? 'the runtime base URL'}. Leave blank for the runtime default.`
      : 'Leave blank for the runtime default.';

  const changeMode = (next: WorkerMode) => {
    if (next === 'none') {
      onChange({});
      return;
    }
    if (next === 'ai') {
      onChange({
        ai: ai ?? {
          agent: defaultAgent,
          prompt: '',
          skills: [],
          retries: defaultRetries,
          timeout_seconds: defaultTimeoutSeconds,
          ask_user_level: 'medium',
        },
      });
      return;
    }
    if (next === 'push') {
      onChange({
        push: push ?? {
          source: '',
          target: '',
          retries: defaultRetries,
          timeout_seconds: defaultTimeoutSeconds,
        },
      });
      return;
    }
    if (next === 'pull') {
      onChange({
        pull: pull ?? {
          source: '',
          target: '',
          retries: defaultRetries,
          timeout_seconds: defaultTimeoutSeconds,
        },
      });
      return;
    }
    onChange({
      script: script ?? {
        language: 'typescript',
        source: '',
        retries: defaultRetries,
        timeout_seconds: defaultTimeoutSeconds,
      },
    });
  };

  const updateAi = (patch: Partial<AiSpec>) => {
    if (!ai) return;
    onChange({ ai: { ...ai, ...patch } });
  };

  const setAiOptionalString = (
    key: 'model' | 'provider' | 'reasoningEffort',
    value: string,
  ) => {
    if (!ai) return;
    const next = { ...ai };
    if (value.trim()) next[key] = value;
    else delete next[key];
    onChange({ ai: next });
  };

  const updateScript = (patch: Partial<ScriptSpec>) => {
    if (!script) return;
    onChange({ script: { ...script, ...patch } });
  };

  const updateTransfer = (
    direction: 'push' | 'pull',
    patch: Partial<TransferSpec>,
  ) => {
    const current = direction === 'push' ? push : pull;
    if (!current) return;
    onChange({ [direction]: { ...current, ...patch } });
  };

  const transfer = mode === 'push' ? push : mode === 'pull' ? pull : undefined;
  const transferDirection = mode === 'push' ? 'push' : 'pull';

  return (
    <div className="sidebar-section">
      <div className="card-head">
        <h3>Automation</h3>
      </div>
      <Field
        label="Automation type"
        hint="Manual, AI, script, push-to-coordinator, or pull-from-coordinator execution."
      >
        <select
          value={mode}
          onChange={(event) => changeMode(event.target.value as WorkerMode)}
        >
          <option value="none">None (manual)</option>
          <option value="ai">AI automation</option>
          <option value="script">TypeScript script</option>
          <option value="push">Push files to coordinator</option>
          <option value="pull">Pull files from coordinator</option>
        </select>
      </Field>

      {ai && mode === 'ai' && (
        <>
          <Field
            label="Agent"
            hint="Choose the agent runtime for this node from the configured runtimes. It must also be installed on the execution worker."
          >
            <select
              value={ai.agent}
              onChange={(event) => updateAi({ agent: event.target.value })}
            >
              {!runtimeList.some((runtime) => runtime.id === ai.agent) && (
                <option value={ai.agent}>{agentOptionLabel(ai.agent)} (current)</option>
              )}
              {runtimeList.map((runtime) => (
                <option key={runtime.id} value={runtime.id}>
                  {runtime.displayName ?? agentAdapterLabel(runtime.adapter)} ({runtime.id})
                  {runtime.health?.ok === false ? ' — unavailable' : ''}
                </option>
              ))}
            </select>
            {runtimeList.length === 0 && (
              <span className="field-hint">
                No agent runtimes are configured. Add DSH or Codex in Settings.
              </span>
            )}
          </Field>
          <Field
            label="Model"
            hint={modelHint}
          >
            {useModelSelector ? (
              <>
                <select
                  value={manualModel ? CUSTOM_MODEL_VALUE : currentModel}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === CUSTOM_MODEL_VALUE) {
                      setManualModel(true);
                      return;
                    }
                    setManualModel(false);
                    setAiOptionalString('model', value);
                  }}
                >
                  <option value="">Runtime default</option>
                  {discoveredModels.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name && model.name !== model.id
                        ? `${model.name} (${model.id})`
                        : model.id}
                    </option>
                  ))}
                  {!manualModel && currentModel && !currentModelListed && (
                    <option value={currentModel}>{currentModel} (current)</option>
                  )}
                  <option value={CUSTOM_MODEL_VALUE}>Custom model ID…</option>
                </select>
                {manualModel && (
                  <input
                    value={currentModel}
                    placeholder="Enter a model ID"
                    autoFocus
                    onChange={(event) => setAiOptionalString('model', event.target.value)}
                  />
                )}
              </>
            ) : (
              <input
                value={currentModel}
                placeholder="e.g. gpt-5-codex or deepseek-flash"
                onChange={(event) => setAiOptionalString('model', event.target.value)}
              />
            )}
          </Field>
          <details className="prompt-details">
            <summary>Advanced model options</summary>
            <Field label="Provider" hint="Optional provider id, mainly for DSH.">
              <input
                value={ai.provider ?? ''}
                placeholder="e.g. deepseek-official"
                onChange={(event) => setAiOptionalString('provider', event.target.value)}
              />
            </Field>
            <Field label="Reasoning effort" hint="Optional, for runtimes that support it.">
              <input
                value={ai.reasoningEffort ?? ''}
                placeholder="e.g. high"
                onChange={(event) =>
                  setAiOptionalString('reasoningEffort', event.target.value)
                }
              />
            </Field>
            <Field label="Max tokens" hint="Optional token cap.">
              <input
                type="number"
                min={1}
                value={ai.maxTokens ?? ''}
                onChange={(event) => {
                  if (event.target.value.trim()) {
                    updateAi({ maxTokens: Number(event.target.value) });
                  } else {
                    const next = { ...ai };
                    delete next.maxTokens;
                    onChange({ ai: next });
                  }
                }}
              />
            </Field>
          </details>
          <Field
            label="Stage prompt"
            hint={'Required. Use ${KEY} for Settings environment variables.'}
          >
            <textarea
              rows={5}
              value={ai.prompt}
              onChange={(event) => updateAi({ prompt: event.target.value })}
            />
          </Field>
          <Field
            label="Skills"
            hint="Shared instructions from the Skill Library. Changes to a selected skill apply to every node using it."
          >
            {skills.length === 0 ? (
              <p className="muted small">
                No skills yet. Create shared instructions in the Skill Library.
              </p>
            ) : (
              <div className="skill-checklist">
                {skills.map((skill) => {
                  const checked = ai.skills.includes(skill.id);
                  return (
                    <label className="checkbox skill-checklist-row" key={skill.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) => {
                          if (event.target.checked) {
                            updateAi({ skills: [...ai.skills, skill.id] });
                          } else {
                            updateAi({
                              skills: ai.skills.filter((id) => id !== skill.id),
                            });
                          }
                        }}
                      />
                      <span>
                        <strong>{skill.name}</strong>{' '}
                        <span className="muted small">
                          ({skill.id}, rev {skill.revision})
                        </span>
                        {skill.description ? (
                          <span className="muted small"> — {skill.description}</span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </Field>
          <p className="muted small">
            <Link to="/skills">Manage skills</Link> to edit shared instructions.
          </p>
          <AskUserLevelField
            value={ai.ask_user_level}
            onChange={(level) => updateAi({ ask_user_level: level })}
          />
          <div className="defaults-grid">
            <Field label="Retries" hint="Attempts = retries + 1">
              <input
                type="number"
                min={0}
                value={ai.retries ?? 0}
                onChange={(event) => updateAi({ retries: Number(event.target.value) })}
              />
            </Field>
            <Field label="Timeout (s)">
              <input
                type="number"
                min={1}
                value={ai.timeout_seconds ?? 1800}
                onChange={(event) =>
                  updateAi({ timeout_seconds: Number(event.target.value) })
                }
              />
            </Field>
          </div>
        </>
      )}

      {script && mode === 'script' && (
        <>
          <Field
            label="Stage script (TypeScript)"
            hint="Runs when the node enters Running. Variables are available in process.env."
          >
            <textarea
              className="mono-textarea"
              rows={14}
              spellCheck={false}
              value={script.source}
              placeholder="// Runs when the node enters Running"
              onChange={(event) => updateScript({ source: event.target.value })}
            />
          </Field>
          <details className="prompt-details">
            <summary>Script API</summary>
            <p className="muted small">
              Node.js runs the TypeScript file directly. Without a default export, top-level code runs
              normally. A default (or named <code>run</code>) export receives a context object:
            </p>
            <pre>{SCRIPT_EXAMPLE}</pre>
            <p className="muted small">
              Context fields: <code>env</code> (also <code>process.env</code>),{' '}
              <code>inputsDir</code>, <code>currentDir</code>, <code>stagingDir</code>,{' '}
              <code>workspaceDir</code> (all pointing at the node workspace), plus{' '}
              <code>readInput(path)</code>,{' '}
              <code>readArtifact(path)</code>, <code>writeArtifact(path, content)</code>, and the
              node/round metadata. The same directories are exposed as{' '}
              <code>BROOK_INPUTS_DIR</code>, <code>BROOK_CURRENT_DIR</code>,{' '}
              <code>BROOK_STAGING_DIR</code>, and <code>BROOK_WORKSPACE_DIR</code>. Read and write
              declared input and output paths directly in the workspace.
            </p>
          </details>
          <div className="defaults-grid">
            <Field label="Retries" hint="Attempts = retries + 1">
              <input
                type="number"
                min={0}
                value={script.retries ?? 0}
                onChange={(event) => updateScript({ retries: Number(event.target.value) })}
              />
            </Field>
            <Field label="Timeout (s)">
              <input
                type="number"
                min={1}
                value={script.timeout_seconds ?? 1800}
                onChange={(event) =>
                  updateScript({ timeout_seconds: Number(event.target.value) })
                }
              />
            </Field>
          </div>
        </>
      )}

      {transfer && (mode === 'push' || mode === 'pull') && (
        <>
          <Field
            label={mode === 'push' ? 'Source path (worker workspace)' : 'Source path (coordinator workspace)'}
            hint="Workspace-relative file or directory. End a directory path with /."
          >
            <input
              value={transfer.source}
              placeholder="artifacts/report.md or artifacts/report/"
              onChange={(event) =>
                updateTransfer(transferDirection, { source: event.target.value })
              }
            />
          </Field>
          <Field
            label={mode === 'push' ? 'Target path (coordinator workspace)' : 'Target path (worker workspace)'}
            hint="Source and target must both be files or both be directories. Existing files are overwritten."
          >
            <input
              value={transfer.target}
              placeholder="artifacts/report.md or artifacts/report/"
              onChange={(event) =>
                updateTransfer(transferDirection, { target: event.target.value })
              }
            />
          </Field>
          <p className="muted small">
            {mode === 'push'
              ? 'The push node runs on the execution worker that produced the source files and uploads them to the coordinator project workspace. The node auto-passes when the copy succeeds.'
              : 'The pull node runs on its execution worker and downloads the coordinator project files into that worker workspace. The node auto-passes when the copy succeeds.'}
          </p>
          <div className="defaults-grid">
            <Field label="Retries" hint="Attempts = retries + 1">
              <input
                type="number"
                min={0}
                value={transfer.retries ?? 0}
                onChange={(event) =>
                  updateTransfer(transferDirection, { retries: Number(event.target.value) })
                }
              />
            </Field>
            <Field label="Timeout (s)">
              <input
                type="number"
                min={1}
                value={transfer.timeout_seconds ?? 1800}
                onChange={(event) =>
                  updateTransfer(transferDirection, {
                    timeout_seconds: Number(event.target.value),
                  })
                }
              />
            </Field>
          </div>
        </>
      )}
    </div>
  );
}
