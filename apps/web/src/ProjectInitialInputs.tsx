import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ProjectInitialInput } from '@brook/contracts';
import { api, errorMessage } from './api';
import { ErrorBanner, Field, Loading, Modal } from './components';
import { useFileContent } from './hooks';

function StringInputPreview({
  projectId,
  input,
}: {
  projectId: string;
  input: ProjectInitialInput;
}) {
  const file = useFileContent(projectId, input.path);
  if (file.isLoading) return <span className="muted small">Loading…</span>;
  if (!file.data || file.data.binary || file.data.tooLarge) {
    return <span className="muted small">JSON file</span>;
  }
  try {
    const parsed: unknown = JSON.parse(file.data.content ?? '');
    const record =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    const value = record[input.name ?? ''];
    return (
      <span className="muted small">
        {JSON.stringify({ [input.name ?? 'name']: typeof value === 'string' ? value : '' })}
      </span>
    );
  } catch {
    return <span className="muted small">Invalid JSON</span>;
  }
}

function InitialInputEditor({
  projectId,
  input,
  onClose,
}: {
  projectId: string;
  input: ProjectInitialInput;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const file = useFileContent(projectId, input.path);
  const [loaded, setLoaded] = useState(false);
  const [binary, setBinary] = useState(false);
  const [text, setText] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loaded) return;
    if (file.error) {
      setError(errorMessage(file.error));
      setLoaded(true);
      return;
    }
    const data = file.data;
    if (!data) return;
    setLoaded(true);
    if (data.binary || data.tooLarge) {
      setBinary(true);
      return;
    }
    const raw = data.content ?? '';
    if (input.type === 'string') {
      try {
        const parsed: unknown = JSON.parse(raw);
        const record =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        const current = record[input.name ?? ''];
        setValue(typeof current === 'string' ? current : '');
      } catch {
        setError('The JSON file could not be parsed. Saving will replace it.');
      }
    } else {
      setText(raw);
    }
  }, [file.data, file.error, input, loaded]);

  const save = useMutation({
    mutationFn: () => {
      const content =
        input.type === 'string'
          ? `${JSON.stringify({ [input.name ?? 'name']: value }, null, 2)}\n`
          : text;
      return api<{ ok: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/files/content`,
        { method: 'PUT', body: { path: input.path, content } },
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['file-content', projectId, input.path],
      });
      void queryClient.invalidateQueries({ queryKey: ['files', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const fileLink = `/projects/${projectId}/files?path=${encodeURIComponent(input.path)}`;

  return (
    <Modal
      wide
      title={`Edit initial input: ${input.path}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          {!binary && (
            <button
              type="button"
              className="button primary"
              disabled={!loaded || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? 'Saving…' : 'Save input'}
            </button>
          )}
        </>
      }
    >
      <ErrorBanner message={error} />
      <p className="muted small">
        {input.description ? `${input.description} · ` : ''}
        {input.type === 'string'
          ? 'String input stored as a JSON key/value file.'
          : 'Initial input file in the project workspace.'}
      </p>
      {!loaded ? (
        <Loading label="Loading input…" />
      ) : binary ? (
        <p className="muted small">
          This is a binary or oversized file. Open it on the{' '}
          <Link to={fileLink}>Files page</Link> to replace it.
        </p>
      ) : input.type === 'string' ? (
        <>
          <p className="muted small">
            Variable: <code>{input.name}</code> · referenced in prompts as{' '}
            <code>{`{{${input.name}}}`}</code>
          </p>
          <Field label="Value">
            <textarea
              rows={8}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </Field>
          <Field label="File content" hint="Written as a JSON key/value object.">
            <pre>{JSON.stringify({ [input.name ?? 'name']: value }, null, 2)}</pre>
          </Field>
        </>
      ) : (
        <Field label="File content">
          <textarea
            rows={18}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
      )}
    </Modal>
  );
}

export function ProjectInitialInputs({
  projectId,
  inputs,
}: {
  projectId: string;
  inputs: ProjectInitialInput[];
}) {
  const [editing, setEditing] = useState<ProjectInitialInput | null>(null);

  return (
    <div className="card">
      <div className="card-head">
        <h2>Initial inputs</h2>
        <span className="muted small">
          {inputs.length} input{inputs.length === 1 ? '' : 's'}
        </span>
      </div>
      {inputs.length === 0 ? (
        <p className="muted small">No initial inputs.</p>
      ) : (
        inputs.map((input) => (
          <div className="initial-input-row" key={`${input.type}-${input.path}`}>
            <div className="initial-input-meta">
              <code>{input.path}</code>
              <span className="muted small">
                {input.description ? `${input.description} · ` : ''}
                {input.type === 'string' ? (
                  <>
                    String · <StringInputPreview projectId={projectId} input={input} />
                  </>
                ) : (
                  'File'
                )}
              </span>
            </div>
            <div className="button-row">
              <button
                type="button"
                className="button small"
                onClick={() => setEditing(input)}
              >
                Edit
              </button>
              <Link
                className="button small"
                to={`/projects/${projectId}/files?path=${encodeURIComponent(input.path)}`}
              >
                Open
              </Link>
            </div>
          </div>
        ))
      )}
      {editing && (
        <InitialInputEditor
          key={editing.path}
          projectId={projectId}
          input={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
