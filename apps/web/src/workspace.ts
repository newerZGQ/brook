import { useEffect, useReducer } from 'react';
import { api, errorMessage } from './api';
import { queryClient } from './queryClient';

export interface WorkspaceSummary {
  id: string;
  name: string;
  status: 'active' | 'archived';
  createdAt: string;
  current: boolean;
}

export interface WorkspaceState {
  loading: boolean;
  error: string | null;
  workspace: WorkspaceSummary | null;
  workspaces: WorkspaceSummary[];
}

interface CurrentWorkspaceResponse {
  workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
}

interface WorkspaceListResponse {
  current: string;
  workspaces: WorkspaceSummary[];
}

let state: WorkspaceState = {
  loading: true,
  error: null,
  workspace: null,
  workspaces: [],
};
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;

function setState(patch: Partial<WorkspaceState>): void {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

export function workspaceState(): WorkspaceState {
  return state;
}

/**
 * Load the current workspace and the workspace list from the server (the only
 * source of truth; the UI never decides membership itself).
 */
export function loadWorkspaceState(force = false): Promise<void> {
  if (loadPromise && !force) return loadPromise;
  setState({ loading: true });
  loadPromise = api<CurrentWorkspaceResponse>('/api/deployment/current-workspace')
    .then((data) => {
      setState({
        loading: false,
        error: null,
        workspace: data.workspace,
        workspaces: data.workspaces,
      });
    })
    .catch((err) => {
      setState({ loading: false, error: errorMessage(err) });
    })
    .finally(() => {
      loadPromise = null;
    });
  return loadPromise;
}

export function useWorkspaceState(): WorkspaceState {
  const [, rerender] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    const listener = () => rerender();
    listeners.add(listener);
    void loadWorkspaceState();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}

/** Global monotonically increasing workspace epoch; the SSE stream reconnects when it bumps. */
export const workspaceEpochStore = {
  epoch: 0,
  get(): number {
    return this.epoch;
  },
  bump(): void {
    this.epoch += 1;
    for (const listener of [...epochListeners]) listener();
  },
  subscribe(listener: () => void): () => void {
    epochListeners.add(listener);
    return () => {
      epochListeners.delete(listener);
    };
  },
};
const epochListeners = new Set<() => void>();

function afterWorkspaceChanged(): void {
  queryClient.clear();
  workspaceEpochStore.bump();
  void loadWorkspaceState(true);
}

export async function switchWorkspace(workspaceId: string): Promise<WorkspaceSummary> {
  const data = await api<CurrentWorkspaceResponse>('/api/deployment/current-workspace', {
    method: 'POST',
    body: { workspaceId },
  });
  afterWorkspaceChanged();
  setState({ workspace: data.workspace, workspaces: data.workspaces, error: null });
  return data.workspace;
}

export async function createWorkspace(input: {
  name: string;
  copyAssetsFrom?: string;
}): Promise<WorkspaceSummary> {
  const data = await api<CurrentWorkspaceResponse>('/api/deployment/workspaces', {
    method: 'POST',
    body: input,
  });
  afterWorkspaceChanged();
  setState({ workspace: data.workspace, workspaces: data.workspaces, error: null });
  return data.workspace;
}

/** Delete a non-current workspace; the current workspace is always rejected by the server. */
export async function deleteWorkspace(workspaceId: string): Promise<void> {
  const data = await api<WorkspaceListResponse>(
    `/api/deployment/workspaces/${encodeURIComponent(workspaceId)}`,
    // The API requires application/json on DELETE; send an empty JSON body.
    { method: 'DELETE', body: {} },
  );
  setState({
    loading: false,
    error: null,
    workspace: data.workspaces.find((item) => item.current) ?? state.workspace,
    workspaces: data.workspaces,
  });
}
