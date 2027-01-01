import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage } from '../api';
import {
  createWorkspace,
  switchWorkspace,
  useWorkspaceState,
} from '../workspace';

const NAME_MAX = 60;

function validName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= NAME_MAX;
}

/**
 * Workspace switching area inside the More panel.
 *
 * Copy deliberately avoids a bare "Workspace" title so it never collides with
 * the existing `Workspace` navigation group heading in the same panel.
 */
export function WorkspaceSwitcher() {
  const state = useWorkspaceState();
  const navigate = useNavigate();
  const [listOpen, setListOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const canSubmit = validName(name) && !pending;
  const showNameError = touched && !validName(name);

  const handleSwitch = async (workspaceId: string, workspaceName: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    setStatus('');
    try {
      const switched = await switchWorkspace(workspaceId);
      setStatus(`Switched to workspace ${switched.name || workspaceName}`);
      navigate('/conversations', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  const handleCreate = async () => {
    setTouched(true);
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    setStatus('');
    try {
      const created = await createWorkspace({
        name: name.trim(),
        ...(copyFrom ? { copyAssetsFrom: copyFrom } : {}),
      });
      setStatus(`Switched to workspace ${created.name}`);
      setName('');
      setCopyFrom('');
      setCreating(false);
      navigate('/conversations', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      className="shell-more-section shell-workspace-switcher"
      aria-label="Current workspace"
    >
      <p className="shell-workspace-current">
        <span className="shell-workspace-label">Current workspace</span>{' '}
        <strong className="shell-workspace-name">
          {state.workspace?.name ?? '—'}
        </strong>{' '}
        <span className="shell-workspace-count">
          ({state.workspaces.length})
        </span>
      </p>
      <button
        type="button"
        className="link-button"
        aria-expanded={listOpen}
        onClick={() => setListOpen((open) => !open)}
      >
        Switch workspace…
      </button>
      {listOpen ? (
        <ul className="shell-workspace-list">
          {state.workspaces.map((workspace) => (
            <li key={workspace.id}>
              <button
                type="button"
                className="shell-workspace-option"
                disabled={pending || workspace.current}
                onClick={() => void handleSwitch(workspace.id, workspace.name)}
              >
                <span>{workspace.name}</span>
                {workspace.current ? (
                  <span className="badge shell-workspace-current-badge">Current</span>
                ) : null}
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="link-button"
              onClick={() => setCreating((open) => !open)}
            >
              + New workspace…
            </button>
          </li>
        </ul>
      ) : null}
      {creating ? (
        <div className="shell-workspace-create">
          <input
            type="text"
            aria-label="New workspace name"
            placeholder="Workspace name"
            maxLength={NAME_MAX}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setTouched(true);
            }}
          />
          <select
            aria-label="Asset source"
            value={copyFrom}
            onChange={(event) => setCopyFrom(event.target.value)}
          >
            <option value="">Empty workspace</option>
            {state.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                Copy assets from {workspace.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button"
            disabled={!canSubmit}
            onClick={() => void handleCreate()}
          >
            Create
          </button>
          {showNameError ? (
            <p role="alert" className="shell-workspace-error">
              Name must be 1–{NAME_MAX} characters
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="shell-workspace-error">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" aria-live="polite" className="shell-workspace-status">
          {status}
        </p>
      ) : null}
    </section>
  );
}
