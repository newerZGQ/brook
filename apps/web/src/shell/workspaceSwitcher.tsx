import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage } from '../api';
import { switchWorkspace, useWorkspaceState } from '../workspace';

export interface WorkspaceSwitcherProps {
  /** Whether the enclosing More panel is open; collapsing the panel resets the list. */
  open: boolean;
  /** Called after a successful switch or when entering the workspace configuration page. */
  onNavigate?: () => void;
}

/**
 * Workspace switching area at the bottom of the More panel (replaces the old
 * Reset layout button).
 *
 * The trigger shows the current workspace name and the workspace count; it
 * expands the workspace list inline, inside the More panel. The last list item
 * opens the workspace management page (`/workspaces`) where workspaces are
 * created and deleted. Creating a workspace is intentionally not offered here.
 */
export function WorkspaceSwitcher({ open, onNavigate }: WorkspaceSwitcherProps) {
  const state = useWorkspaceState();
  const navigate = useNavigate();
  const [listOpen, setListOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setListOpen(false);
      setError(null);
    }
  }, [open]);

  const handleSwitch = async (workspaceId: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await switchWorkspace(workspaceId);
      setListOpen(false);
      navigate('/conversations', { replace: true });
      onNavigate?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  const handleManage = () => {
    setListOpen(false);
    setError(null);
    navigate('/workspaces');
    onNavigate?.();
  };

  return (
    <div className="shell-workspace-switcher">
      <button
        type="button"
        className="shell-workspace-trigger"
        aria-expanded={listOpen}
        aria-controls="shell-workspace-list"
        onClick={() => setListOpen((value) => !value)}
      >
        <span className="shell-workspace-label">Current workspace</span>
        <strong className="shell-workspace-name">{state.workspace?.name ?? '—'}</strong>
        <span className="shell-workspace-count">({state.workspaces.length})</span>
        <span className="shell-workspace-chevron" aria-hidden="true">
          {listOpen ? '▾' : '▸'}
        </span>
      </button>
      <div id="shell-workspace-list" className="shell-workspace-list-panel" hidden={!listOpen}>
        <ul className="shell-workspace-list" aria-label="Workspaces">
          {state.workspaces.map((workspace) => (
            <li key={workspace.id}>
              <button
                type="button"
                className="shell-workspace-option"
                aria-current={workspace.current ? 'true' : undefined}
                disabled={pending || workspace.current}
                onClick={() => void handleSwitch(workspace.id)}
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
              className="shell-workspace-option shell-workspace-manage"
              onClick={handleManage}
            >
              <span>Manage workspaces…</span>
            </button>
          </li>
        </ul>
        {error ? (
          <p role="alert" className="shell-workspace-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
