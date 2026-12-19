import type { AiSpec, ScriptSpec } from '@brook/contracts';
import type { RuntimeInfo } from './types';
import { AskUserLevelField, Field } from './components';

export type WorkerMode = 'none' | 'ai' | 'script';

export interface WorkerValue {
  ai?: AiSpec;
  script?: ScriptSpec;
}

export function workerModeOf(value: {
  ai?: unknown;
  script?: unknown;
}): WorkerMode {
  if (value.ai) return 'ai';
  if (value.script) return 'script';
  return 'none';
}

const SCRIPT_EXAMPLE = `export default async function (ctx) {
  const notes = await ctx.readInput('inputs/notes.md');
  await ctx.writeArtifact(
    'artifacts/draft.md',
    '# Draft\\n\\n' + notes,
  );
}`;

export function WorkerEditor({
  ai,
  script,
  runtimeList,
  defaultAgent,
  defaultRetries,
  defaultTimeoutSeconds,
  onChange,
}: {
  ai?: AiSpec;
  script?: ScriptSpec;
  runtimeList: RuntimeInfo[];
  defaultAgent: string;
  defaultRetries: number;
  defaultTimeoutSeconds: number;
  onChange: (next: WorkerValue) => void;
}) {
  const mode = workerModeOf({ ai, script });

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
          retries: defaultRetries,
          timeout_seconds: defaultTimeoutSeconds,
          ask_user_level: 'medium',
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

  return (
    <div className="sidebar-section">
      <div className="card-head">
        <h3>Worker</h3>
      </div>
      <Field
        label="Worker type"
        hint="None waits for owner action. AI worker drafts with an agent runtime. Script runs TypeScript automatically."
      >
        <select
          value={mode}
          onChange={(event) => changeMode(event.target.value as WorkerMode)}
        >
          <option value="none">None (manual)</option>
          <option value="ai">AI worker</option>
          <option value="script">TypeScript script</option>
        </select>
      </Field>

      {ai && mode === 'ai' && (
        <>
          <Field
            label="Agent"
            hint="Agent runtime id such as codex, dsh, or fake. API keys and endpoints are configured in Settings."
          >
            <select
              value={ai.agent}
              onChange={(event) => updateAi({ agent: event.target.value })}
            >
              {!runtimeList.some((runtime) => runtime.id === ai.agent) && (
                <option value={ai.agent}>{ai.agent} (not configured)</option>
              )}
              {runtimeList.map((runtime) => (
                <option key={runtime.id} value={runtime.id}>
                  {runtime.id} · {runtime.adapter}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Model"
            hint="Model id for this agent runtime. Leave blank to use the runtime default."
          >
            <input
              value={ai.model ?? ''}
              placeholder="e.g. gpt-5-codex or deepseek-flash"
              onChange={(event) => setAiOptionalString('model', event.target.value)}
            />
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
            hint={'Required for AI workers. Reference Settings environment variables with ${KEY}.'}
          >
            <textarea
              rows={5}
              value={ai.prompt}
              onChange={(event) => updateAi({ prompt: event.target.value })}
            />
          </Field>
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
            hint="Runs automatically when the node enters Running. Configured variables are available as process.env.NAME."
          >
            <textarea
              className="mono-textarea"
              rows={14}
              spellCheck={false}
              value={script.source}
              placeholder={SCRIPT_EXAMPLE}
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
              <code>workspaceDir</code>, plus <code>readInput(path)</code>,{' '}
              <code>readArtifact(path)</code>, <code>writeArtifact(path, content)</code>, and the
              node/round metadata. The same directories are exposed as{' '}
              <code>BROOK_INPUTS_DIR</code>, <code>BROOK_CURRENT_DIR</code>,{' '}
              <code>BROOK_STAGING_DIR</code>, and <code>BROOK_WORKSPACE_DIR</code>. Write required
              outputs under <code>stagingDir</code> at their declared paths.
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
    </div>
  );
}
