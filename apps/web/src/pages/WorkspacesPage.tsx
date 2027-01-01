import { useState } from 'react';
import { WORKSPACE_NAME_MAX_LENGTH } from '@brook/contracts';
import { errorMessage } from '../api';
import {
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  Modal,
  PageHeader,
  formatDateTime,
} from '../components';
import {
  createWorkspace,
  deleteWorkspace,
  useWorkspaceState,
  type WorkspaceSummary,
} from '../workspace';

function validName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= WORKSPACE_NAME_MAX_LENGTH;
}

/**
 * Workspace configuration page: create a workspace (empty or with asset
 * libraries copied from an existing workspace) and delete workspaces.
 *
 * Entered from the last item of the workspace list at the bottom of the More
 * panel. Creating a workspace makes it the current one (server behaviour);
 * deleting is limited to non-current workspaces.
 */
export function WorkspacesPage() {
  const state = useWorkspaceState();
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceSummary | null>(null);

  const nameValid = validName(name);
  const canCreate = nameValid && !pending;

  const submitCreate = async () => {
    setTouched(true);
    if (!canCreate) return;
    setPending(true);
    setError(null);
    setStatus('');
    try {
      const created = await createWorkspace({
        name: name.trim(),
        ...(copyFrom ? { copyAssetsFrom: copyFrom } : {}),
      });
      setStatus(`Created workspace ${created.name}. It is now the current workspace.`);
      setName('');
      setCopyFrom('');
      setTouched(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  const submitDelete = async (target: WorkspaceSummary) => {
    if (pending) return;
    setPending(true);
    setError(null);
    setStatus('');
    try {
      await deleteWorkspace(target.id);
      if (copyFrom === target.id) setCopyFrom('');
      setStatus(`Deleted workspace ${target.name}`);
      setDeleteTarget(null);
    } catch (err) {
      setError(errorMessage(err));
      setDeleteTarget(null);
    } finally {
      setPending(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Workspaces"
        subtitle="Create and delete the workspaces of this deployment. Each workspace keeps its own projects, conversations, and asset libraries."
      />
      <ErrorBanner message={state.error} />
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {status ? <InfoBanner>{status}</InfoBanner> : null}

      <div className="card">
        <div className="card-head">
          <h2>Create workspace</h2>
          <span className="muted small">New workspace</span>
        </div>
        <p className="muted small">
          A new workspace starts empty unless you copy the asset libraries (skills, agents,
          workflows, blueprints, MCP servers, and worker presets) from an existing workspace.
          Creating a workspace switches to it.
        </p>
        <Field
          label="Workspace name"
          hint={`1–${WORKSPACE_NAME_MAX_LENGTH} characters.`}
        >
          <input
            type="text"
            placeholder="Workspace name"
            maxLength={WORKSPACE_NAME_MAX_LENGTH}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setTouched(true);
            }}
          />
        </Field>
        <Field
          label="Assets"
          hint="Copy the asset libraries from an existing workspace, or start with an empty workspace."
        >
          <select value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
            <option value="">Empty workspace</option>
            {state.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                Copy assets from {workspace.name}
              </option>
            ))}
          </select>
        </Field>
        {touched && !nameValid ? (
          <p role="alert" className="shell-workspace-error">
            Name must be 1–{WORKSPACE_NAME_MAX_LENGTH} characters
          </p>
        ) : null}
        <div className="button-row">
          <button
            type="button"
            className="button primary"
            disabled={!canCreate}
            onClick={() => void submitCreate()}
          >
            {pending ? 'Creating…' : 'Create workspace'}
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Workspaces</h2>
          <span className="muted small">{state.workspaces.length}</span>
        </div>
        {state.loading && state.workspaces.length === 0 ? (
          <Loading label="Loading workspaces…" />
        ) : state.workspaces.length === 0 ? (
          <p className="muted small">No workspaces are configured.</p>
        ) : (
          <ul className="card-list workspace-manage-list">
            {state.workspaces.map((workspace) => (
              <li key={workspace.id} className="project-card-head">
                <div>
                  <div className="card-title">
                    {workspace.name}{' '}
                    {workspace.current ? <span className="pill good">Current</span> : null}
                  </div>
                  <div className="muted small">
                    <code>{workspace.id}</code>
                    {workspace.createdAt ? ` · created ${formatDateTime(workspace.createdAt)}` : ''}
                  </div>
                  {workspace.current ? (
                    <div className="muted small">
                      The current workspace cannot be deleted. Switch to another workspace first.
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="button danger"
                  aria-label={`Delete workspace ${workspace.name}`}
                  disabled={workspace.current || pending}
                  onClick={() => {
                    setError(null);
                    setStatus('');
                    setDeleteTarget(workspace);
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {deleteTarget ? (
        <Modal
          title="Delete workspace"
          onClose={() => {
            if (!pending) setDeleteTarget(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="button"
                data-panel-autofocus
                autoFocus
                disabled={pending}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={pending}
                onClick={() => void submitDelete(deleteTarget)}
              >
                {pending ? 'Deleting…' : 'Delete workspace'}
              </button>
            </>
          }
        >
          <p>
            Delete workspace <strong>{deleteTarget.name}</strong>? Its projects, conversations,
            assets, and configuration under <code>workspaces/{deleteTarget.id}</code> are removed
            from disk. This cannot be undone.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}
