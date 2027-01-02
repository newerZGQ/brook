import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from 'reactflow';
import type {
  CoordinatorBudget,
  CoordinatorGate,
  CoordinatorSpec,
  LoopBudget,
  AgentSummary,
  ValidationIssue,
  ValidationResult,
  WorkflowLibraryEntry,
} from '@brook/contracts';
import {
  DEFAULT_GATE_MAX_RETURNS,
  MAX_GATE_RETURNS,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel } from '../agent-labels';
import {
  useMediaQuery,
  useAgents,
  useRuntimes,
  useWorkflow,
  useWorkerPresets,
  useWorkers,
} from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, Modal, PageHeader } from '../components';
import { flowGraphColors, useResolvedTheme } from '../shell/theme';

interface WorkflowFlowData {
  title: string;
  passMethod: string;
  automation: string | null;
  selected: boolean;
}

/**
 * Loop block of a workflow draft. `draft.loop` being present means the workflow
 * is allowed to loop; `count` (the loop's upper limit of iterations) stays
 * empty until the owner fills it in.
 */
export interface LoopDraft {
  count?: number;
  budget?: LoopBudget;
}

/** Editable workflow: the loop may be half-filled while the owner edits it. */
export type WorkflowDraft = Omit<WorkflowLibraryEntry, 'loop'> & { loop?: LoopDraft };

export const LOOP_COUNT_REQUIRED_ERROR = 'Loop count is required when looping is allowed';
export const LOOP_COUNT_POSITIVE_ERROR = 'Loop count must be a positive integer';

/** Field error for the Loop block, or `null` when the loop draft is acceptable. */
export function loopDraftIssue(loop: LoopDraft | undefined): string | null {
  if (!loop) return null;
  if (loop.count === undefined || Number.isNaN(loop.count)) return LOOP_COUNT_REQUIRED_ERROR;
  if (!Number.isInteger(loop.count) || loop.count < 1) return LOOP_COUNT_POSITIVE_ERROR;
  return null;
}

/** Read-only summary shown in the workflow configuration card. */
export function loopSummary(loop: LoopDraft | undefined): string {
  if (!loop) return 'Loop: not allowed';
  const count = loop.count;
  if (count === undefined || !Number.isInteger(count) || count < 1) {
    return 'Loop: allowed · loop count required';
  }
  return `Loop: allowed · up to ${count} iteration${count === 1 ? '' : 's'}`;
}

/**
 * Save/validate payload: omit `loop` when looping is not allowed and never
 * send a loop without its count.
 */
export function workflowPayloadFromDraft(draft: WorkflowDraft): WorkflowLibraryEntry {
  const { loop, ...rest } = draft;
  if (!loop || loop.count === undefined) return rest;
  return { ...rest, loop: { ...loop, count: loop.count } };
}

function WorkflowFlowAgent({ data }: NodeProps<WorkflowFlowData>) {
  return (
    <div className={`flow-agent workflow-flow-agent ${data.selected ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-agent-title">{data.title}</div>
      <div className="flow-agent-meta">{data.passMethod}</div>
      {data.automation && <div className="flow-agent-pass">Automation: {data.automation}</div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { workflow: WorkflowFlowAgent };

function autoLayout(
  workflow: Pick<WorkflowLibraryEntry, 'agents' | 'edges'>,
  vertical: boolean,
): Record<string, { x: number; y: number }> {
  const ids = workflow.agents;
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < workflow.agents.length; i += 1) {
    let changed = false;
    for (const edge of workflow.edges) {
      if (!layer.has(edge.from) || !layer.has(edge.to)) continue;
      const next = (layer.get(edge.from) ?? 0) + 1;
      if (next > (layer.get(edge.to) ?? 0)) {
        layer.set(edge.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const byLayer = new Map<number, string[]>();
  for (const id of ids) {
    const l = layer.get(id) ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(id);
    byLayer.set(l, list);
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [l, list] of byLayer) {
    list.forEach((id, index) => {
      positions[id] = vertical
        ? { x: index * 220, y: l * 110 }
        : { x: l * 260, y: index * 130 };
    });
  }
  return positions;
}

const passMethods: Array<{ value: AgentSummary['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'Automation ready' },
  { value: 'review', label: 'Review' },
];

function passMethodLabel(method: AgentSummary['pass_method']): string {
  return passMethods.find((entry) => entry.value === method)?.label ?? method;
}

function transitionId(edge: { from: string; to: string }): string {
  return `transition:${edge.from}->${edge.to}`;
}

export function WorkflowEditorPage() {
  const { workflowId = '' } = useParams();
  const workflowQuery = useWorkflow(workflowId);
  const runtimes = useRuntimes();
  const agentsQuery = useAgents();
  const workersQuery = useWorkers();
  const workerPresetsQuery = useWorkerPresets();
  const queryClient = useQueryClient();
  const narrowLayout = useMediaQuery('(max-width: 760px)');
  const resolvedTheme = useResolvedTheme();
  const graphColors = useMemo(() => flowGraphColors(resolvedTheme), [resolvedTheme]);

  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [configCollapsed, setConfigCollapsed] = useState(narrowLayout);
  const [flowKey, setFlowKey] = useState(0);
  const loadedRevisionRef = useRef<number | null>(null);
  const layoutModeRef = useRef(narrowLayout);
  /** Last loop count the owner entered, restored when the loop is re-enabled. */
  const lastLoopCountRef = useRef<number | undefined>(undefined);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [agentFilter, setAgentFilter] = useState('');

  useEffect(() => {
    const data = workflowQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.workflow.revision && draft) return;
    loadedRevisionRef.current = data.workflow.revision;
    const clone = structuredClone(data.workflow);
    setDraft(clone);
    lastLoopCountRef.current = clone.loop?.count;
    setPositions(autoLayout(clone, narrowLayout));
    setSelectedId(clone.agents[0] ?? null);
    setIssues([]);
    setFeedback(null);
    setFormError(null);
    setDirty(false);
  }, [workflowQuery.data, draft]);

  useEffect(() => {
    if (layoutModeRef.current === narrowLayout) return;
    layoutModeRef.current = narrowLayout;
    if (!draft) return;
    setPositions(autoLayout(draft, narrowLayout));
    setFlowKey((key) => key + 1);
  }, [draft, narrowLayout]);

  const runtimeList = runtimes.data ?? [];
  const agentList = agentsQuery.data ?? [];
  const agentQuery = agentFilter.trim().toLowerCase();
  const pickerAgents = agentQuery
    ? agentList.filter(
        (agent) =>
          agent.name.toLowerCase().includes(agentQuery) ||
          agent.id.toLowerCase().includes(agentQuery) ||
          (agent.description ?? '').toLowerCase().includes(agentQuery),
      )
    : agentList;
  const agentById = useMemo(
    () => new Map(agentList.map((agent) => [agent.id, agent])),
    [agentList],
  );
  const selectedAgent = selectedId ? agentById.get(selectedId) ?? null : null;
  const selectedEdge =
    draft?.edges.find((edge) => transitionId(edge) === selectedEdgeId) ?? null;
  const selectedEdgeSource = selectedEdge
    ? agentById.get(selectedEdge.from) ?? null
    : null;
  const selectedEdgeTarget = selectedEdge
    ? agentById.get(selectedEdge.to) ?? null
    : null;
  const runtimeName = (id: string | null | undefined): string => {
    if (!id) return 'Agent';
    const runtime = runtimeList.find((entry) => entry.id === id);
    return runtime ? runtime.displayName ?? agentAdapterLabel(runtime.adapter) : id;
  };

  const markDirty = () => {
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const updateDraft = (updater: (prev: WorkflowDraft) => WorkflowDraft) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    markDirty();
  };
  const workerList = workersQuery.data ?? [];
  const workerPresetNames = (workerPresetsQuery.data ?? []).map((preset) => preset.name);
  const workerTargets = [
    'local',
    ...new Set([
      ...workerPresetNames,
      ...workerList.map((worker) => worker.name),
    ]),
  ]
    .filter((name) => name !== 'local')
    .sort((a, b) => a.localeCompare(b));
  const availableWorkerTargets = ['local', ...workerTargets];
  const workflowWorkerOptions =
    draft?.worker && !availableWorkerTargets.includes(draft.worker)
      ? [...availableWorkerTargets, draft.worker]
      : availableWorkerTargets;
  const updateCoordinator = (patch: Partial<CoordinatorSpec>) => {
    updateDraft((prev) => ({
      ...prev,
      coordinator: { ...prev.coordinator, ...patch },
    }));
  };
  const updateCoordinatorBudget = (patch: Partial<CoordinatorBudget>) => {
    updateDraft((prev) => {
      const next: CoordinatorBudget = {
        max_calls: prev.coordinator.budget?.max_calls ?? 3,
        ...prev.coordinator.budget,
        ...patch,
      };
      if (next.max_tokens === undefined) delete next.max_tokens;
      return {
        ...prev,
        coordinator: { ...prev.coordinator, budget: next },
      };
    });
  };
  const updateCoordinatorGate = (patch: Partial<CoordinatorGate>) => {
    updateDraft((prev) => {
      const current: CoordinatorGate = {
        enabled: prev.coordinator.gate?.enabled ?? false,
        max_returns: prev.coordinator.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS,
      };
      return {
        ...prev,
        coordinator: {
          ...prev.coordinator,
          gate: { ...current, ...patch },
        },
      };
    });
  };
  const updateLoop = (patch: Partial<LoopDraft>) => {
    updateDraft((prev) => {
      const next: LoopDraft = { ...prev.loop, ...patch };
      if (patch.count !== undefined && Number.isInteger(patch.count) && patch.count >= 1) {
        lastLoopCountRef.current = patch.count;
      }
      return { ...prev, loop: next };
    });
  };
  const updateLoopBudget = (patch: Partial<LoopBudget>) => {
    updateDraft((prev) => {
      const next: LoopBudget = { ...prev.loop?.budget, ...patch };
      if (next.max_calls === undefined) delete next.max_calls;
      if (next.max_tokens === undefined) delete next.max_tokens;
      const hasBudget = next.max_calls !== undefined || next.max_tokens !== undefined;
      const loop: LoopDraft = { ...prev.loop };
      if (hasBudget) loop.budget = next;
      else delete loop.budget;
      return { ...prev, loop };
    });
  };
  /** Allow or forbid looping for this workflow; forbidding drops `loop` and its budget. */
  const toggleLoop = (allowed: boolean) => {
    updateDraft((prev) => {
      if (!allowed) {
        const next: WorkflowDraft = { ...prev };
        delete next.loop;
        return next;
      }
      const remembered = lastLoopCountRef.current;
      return { ...prev, loop: remembered === undefined ? {} : { count: remembered } };
    });
  };
  const coordinatorAgentOptions = (() => {
    const ids = runtimeList.map((runtime) => runtime.id);
    const current = draft?.coordinator.agent;
    return current && !ids.includes(current) ? [...ids, current] : ids;
  })();

  const nextAgentPosition = (): { x: number; y: number } => {
    const existing = Object.values(positions);
    if (narrowLayout) {
      const maxY = Math.max(0, ...existing.map((position) => position.y));
      let y = existing.length === 0 ? 0 : maxY + 120;
      let x = 0;
      while (
        existing.some(
          (position) =>
            Math.abs(position.x - x) < 160 && Math.abs(position.y - y) < 100,
        )
      ) {
        x += 220;
      }
      return { x, y };
    }
    const maxX = Math.max(0, ...existing.map((p) => p.x));
    let x = existing.length === 0 ? 0 : maxX + 260;
    let y = 0;
    while (existing.some((p) => Math.abs(p.x - x) < 160 && Math.abs(p.y - y) < 100)) {
      y += 140;
    }
    return { x, y };
  };

  const addAgent = (agent: AgentSummary) => {
    if (!draft) return;
    if (draft.agents.includes(agent.id)) {
      setFormError(`Agent "${agent.name}" is already in this workflow.`);
      return;
    }
    const position = nextAgentPosition();
    updateDraft((prev) => ({ ...prev, agents: [...prev.agents, agent.id] }));
    setPositions((prev) => ({ ...prev, [agent.id]: position }));
    setSelectedId(agent.id);
    setFormError(null);
  };

  const deleteSelectedAgent = () => {
    if (!draft || !selectedId || draft.agents.length <= 1) return;
    const id = selectedId;
    updateDraft((prev) => {
      return {
        ...prev,
        agents: prev.agents.filter((agentId) => agentId !== id),
        edges: prev.edges.filter((edge) => edge.from !== id && edge.to !== id),
      };
    });
    setPositions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const remaining = draft.agents.filter((agentId) => agentId !== id);
    setSelectedId(remaining[0] ?? null);
    setSelectedEdgeId(null);
  };

  const removeSelectedEdge = () => {
    if (!selectedEdgeId) return;
    updateDraft((prev) => ({
      ...prev,
      edges: prev.edges.filter((edge) => transitionId(edge) !== selectedEdgeId),
    }));
    setSelectedEdgeId(null);
    setFormError(null);
  };

  const save = async () => {
    if (!draft) return;
    if (loopDraftIssue(draft.loop)) return;
    const payload = workflowPayloadFromDraft(draft);
    setSaving(true);
    setFormError(null);
    setFeedback(null);
    try {
      const validation = await api<ValidationResult>('/api/workflows/validate', {
        method: 'POST',
        body: { workflow: payload },
      });
        setIssues([...validation.errors, ...validation.warnings]);
        if (!validation.valid) {
          setFeedback('Validation failed — workflow was not saved.');
          return;
      }
      const saved = await api<WorkflowLibraryEntry>(
        `/api/workflows/${encodeURIComponent(workflowId)}`,
        {
          method: 'PUT',
          body: payload,
          ifMatch: workflowQuery.data?.workflow.revision ?? draft.revision,
        },
      );
      setDirty(false);
      setFeedback('Workflow saved.');
      // Keep the local draft (and its save feedback) in sync with the server
      // response without triggering the reset-on-reload effect below.
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(
        ['workflow', workflowId],
        (previous: { workflow: WorkflowLibraryEntry; agents: AgentSummary[] } | undefined) =>
          previous ? { ...previous, workflow: saved } : previous,
      );
      await queryClient.invalidateQueries({ queryKey: ['workflows'] });
    } catch (err) {
      setFormError(errorMessage(err));
      loadedRevisionRef.current = null;
      await queryClient.invalidateQueries({ queryKey: ['workflow', workflowId] });
    } finally {
      setSaving(false);
    }
  };

  const rfAgents: Node<WorkflowFlowData>[] = useMemo(() => {
    if (!draft) return [];
    return draft.agents.map((agentId) => {
      const agent = agentById.get(agentId);
      return {
      id: agentId,
      type: 'workflow',
      position: positions[agentId] ?? { x: 0, y: 0 },
      data: {
        title: agent?.name ?? agentId,
        passMethod: agent ? passMethodLabel(agent.pass_method) : 'Missing agent',
        automation: agent?.ai
          ? runtimeName(agent.ai.agent)
          : agent?.script
            ? 'Script'
            : agent?.push
              ? 'Push'
              : agent?.pull
                ? 'Pull'
                : null,
        selected: agentId === selectedId,
      },
      selected: agentId === selectedId,
      draggable: true,
      connectable: true,
      };
    });
  }, [draft, positions, selectedId, agentById, runtimes.data]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!draft) return [];
    const edges: Edge[] = draft.edges.map((edge) => {
      const id = transitionId(edge);
      const selected = id === selectedEdgeId;
      return {
        id,
        source: edge.from,
        target: edge.to,
        selected,
        deletable: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          ...(selected ? { color: graphColors.edgeSelected } : {}),
        },
        style: {
          stroke: selected ? graphColors.edgeSelected : graphColors.edge,
          strokeWidth: selected ? 2.5 : 1.5,
        },
      };
    });
    return edges;
  }, [draft, selectedEdgeId, graphColors]);

  const onNodesChange = (changes: NodeChange[]) => {
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        setPositions((prev) => ({ ...prev, [change.id]: change.position! }));
        setDirty(true);
      }
    }
  };

  const onConnect = (connection: Connection) => {
    if (!draft || !connection.source || !connection.target) return;
    if (connection.source === connection.target) {
      setFormError('An edge must connect two different agents.');
      return;
    }
    if (draft.edges.some((e) => e.from === connection.source && e.to === connection.target)) {
      setFormError('This edge already exists.');
      return;
    }
    updateDraft((prev) => ({
      ...prev,
      edges: [...prev.edges, { from: connection.source!, to: connection.target! }],
    }));
    setSelectedEdgeId(null);
    setFormError(null);
  };

  if (workflowQuery.isLoading) return <Loading label="Loading workflow…" />;
  if (workflowQuery.error) return <ErrorBanner message={errorMessage(workflowQuery.error)} />;
  if (!draft) return null;

  const loopIssue = loopDraftIssue(draft.loop);
  const loopEnabled = draft.loop !== undefined;

  const flowActions = (
    <>
      <button
        type="button"
        className="button small"
        title="Add an agent from the Agent Library"
        onClick={() => {
          setAgentFilter('');
          setAgentPickerOpen(true);
        }}
      >
        Add agent
      </button>
      <button
        type="button"
        className="button small"
        title="Recompute agent positions from the workflow edges"
        onClick={() => {
          setPositions(autoLayout(draft, narrowLayout));
          setFlowKey((key) => key + 1);
          markDirty();
        }}
      >
        Auto layout
      </button>
    </>
  );

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/workflows">← Workflow Library</Link>}
        title={
          <span className="title-with-badge">
            {draft.name}
            {dirty && <span className="pill muted">Unsaved changes</span>}
          </span>
        }
        actions={
          <button
            type="button"
            className="button primary"
            disabled={saving || !dirty || loopIssue !== null}
            title={loopIssue ?? undefined}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save workflow'}
          </button>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && (
        <div className={`banner ${feedback.startsWith('Validation failed') ? 'error' : 'success'}`}>{feedback}</div>
      )}
      <InfoBanner>
        Workflows reference shared agents from the Agent Library. Editing an agent changes every
        workflow that uses it; existing projects keep their own workflow snapshot.
      </InfoBanner>

      <div className="card workflow-config-card">
        <div className="card-head">
          <h2>Workflow</h2>
          <div className="button-row">
            <button
              type="button"
              className="button small"
              aria-expanded={!configCollapsed}
              title={configCollapsed ? 'Expand workflow information' : 'Collapse workflow information'}
              onClick={() => setConfigCollapsed((value) => !value)}
            >
              {configCollapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>
        {!configCollapsed && (
          <>
            <div className="workflow-config-body">
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">General</h3>
                <Field label="Name">
                  <input
                    value={draft.name}
                    onChange={(event) =>
                      updateDraft((prev) => ({ ...prev, name: event.target.value }))
                    }
                  />
                </Field>
                <Field label="Description">
                  <textarea
                    rows={2}
                    value={draft.description ?? ''}
                    onChange={(event) =>
                      updateDraft((prev) => ({ ...prev, description: event.target.value }))
                    }
                  />
                </Field>
                <Field
                  label="Execution worker"
                  hint="Automated agents run on this execution worker unless they override it. Add worker presets on the Workers page to extend these options."
                >
                  <select
                    value={draft.worker ?? 'local'}
                    onChange={(event) =>
                      updateDraft((prev) => ({
                        ...prev,
                        worker:
                          event.target.value === 'local'
                            ? undefined
                            : event.target.value,
                      }))
                    }
                  >
                    {workflowWorkerOptions.map((name) => (
                      <option key={name} value={name}>
                        {name === 'local' ? 'Local (coordinator)' : name}
                      </option>
                    ))}
                  </select>
                </Field>
                <p className="muted small">{loopSummary(draft.loop)}</p>
              </section>
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">Loop</h3>
                <p className="muted small">
                  Each workflow decides for itself whether it loops. With looping allowed, the loop
                  count is the upper limit of iterations: every agent, including owner gates, reruns
                  on each iteration, and handoffs to other workflows release only after the final
                  iteration passes.
                </p>
                <Field
                  label="Allow loop"
                  hint="Turning this off removes the loop and its loop coordinator budget."
                >
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={loopEnabled}
                      onChange={(event) => toggleLoop(event.target.checked)}
                    />
                    <span>Allow this workflow to loop</span>
                  </label>
                </Field>
                {loopEnabled && (
                  <>
                    <Field
                      label="Loop count (upper limit)"
                      hint="Required when looping is allowed. The loop starts when the project starts."
                      error={loopIssue}
                    >
                      <input
                        type="number"
                        min={1}
                        value={draft.loop?.count ?? ''}
                        onChange={(event) => {
                          const raw = event.target.value;
                          updateLoop({ count: raw === '' ? undefined : Number(raw) });
                        }}
                      />
                    </Field>
                    <Field
                      label="Loop coordinator calls (optional)"
                      hint="Total coordinator calls allowed across every iteration of this workflow. Leave blank for no loop-wide cap."
                    >
                      <input
                        type="number"
                        min={1}
                        value={draft.loop?.budget?.max_calls ?? ''}
                        onChange={(event) =>
                          updateLoopBudget({
                            max_calls:
                              event.target.value === ''
                                ? undefined
                                : Math.max(1, Math.floor(Number(event.target.value)) || 1),
                          })
                        }
                      />
                    </Field>
                    <Field
                      label="Loop coordinator tokens (optional)"
                      hint="Total coordinator tokens allowed across every iteration of this workflow. Leave blank for no token cap."
                    >
                      <input
                        type="number"
                        min={1}
                        value={draft.loop?.budget?.max_tokens ?? ''}
                        onChange={(event) =>
                          updateLoopBudget({
                            max_tokens:
                              event.target.value === ''
                                ? undefined
                                : Math.max(1, Math.floor(Number(event.target.value)) || 1),
                          })
                        }
                      />
                    </Field>
                  </>
                )}
              </section>
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">Coordinator</h3>
                <p className="muted small">
                  The coordinator runs automatically when any agent in this workflow fails. When the
                  gate is enabled it also runs after each automated agent passes: it can let the
                  node proceed, send an upstream agent back, or hand the decision to the owner. It
                  never edits the workflow.
                </p>
                <Field label="Agent runtime">
                  <select
                    value={draft.coordinator.agent}
                    onChange={(event) =>
                      updateCoordinator({ agent: event.target.value })
                    }
                  >
                    {coordinatorAgentOptions.map((id) => (
                      <option key={id} value={id}>
                        {runtimeName(id)} ({id})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Model" hint="Leave blank for the runtime default.">
                  <input
                    value={draft.coordinator.model ?? ''}
                    onChange={(event) =>
                      updateCoordinator(
                        event.target.value.trim()
                          ? { model: event.target.value }
                          : { model: undefined },
                      )
                    }
                  />
                </Field>
                <Field label="Coordinator prompt">
                  <textarea
                    rows={5}
                    value={draft.coordinator.prompt}
                    onChange={(event) =>
                      updateCoordinator({ prompt: event.target.value })
                    }
                  />
                </Field>
                <Field
                  label="Calls per failed agent"
                  hint="Coordinator calls allowed for one agent failure episode."
                >
                  <input
                    type="number"
                    min={1}
                    value={draft.coordinator.budget?.max_calls ?? 3}
                    onChange={(event) =>
                      updateCoordinatorBudget({
                        max_calls: Math.max(1, Number(event.target.value) || 1),
                      })
                    }
                  />
                </Field>
                <Field
                  label="Token budget (optional)"
                  hint="Cumulative coordinator tokens allowed for one agent failure episode. Leave blank for no token cap."
                >
                  <input
                    type="number"
                    min={1}
                    value={draft.coordinator.budget?.max_tokens ?? ''}
                    onChange={(event) =>
                      updateCoordinatorBudget({
                        max_tokens:
                          event.target.value === ''
                            ? undefined
                            : Math.max(1, Number(event.target.value) || 1),
                      })
                    }
                  />
                </Field>
                <Field label="Timeout (seconds)">
                  <input
                    type="number"
                    min={1}
                    value={draft.coordinator.timeout_seconds ?? ''}
                    onChange={(event) =>
                      updateCoordinator(
                        event.target.value === ''
                          ? { timeout_seconds: undefined }
                          : { timeout_seconds: Number(event.target.value) },
                      )
                    }
                  />
                </Field>
                <Field
                  label="Completion gate"
                  hint="When enabled, automated agents that finish do not pass straight away: the coordinator is asked whether the workflow may continue, and may send an upstream agent back (up to the return limit)."
                >
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={draft.coordinator.gate?.enabled ?? false}
                      onChange={(event) =>
                        updateCoordinatorGate({ enabled: event.target.checked })
                      }
                    />
                    <span>Ask the coordinator before a completed agent passes</span>
                  </label>
                </Field>
                <Field
                  label="Maximum returns"
                  hint={`How many times each agent that triggers a return may send an upstream agent back. 1–${MAX_GATE_RETURNS}, default ${DEFAULT_GATE_MAX_RETURNS}.`}
                >
                  <input
                    type="number"
                    min={1}
                    max={MAX_GATE_RETURNS}
                    disabled={!(draft.coordinator.gate?.enabled ?? false)}
                    value={draft.coordinator.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS}
                    onChange={(event) =>
                      updateCoordinatorGate({ max_returns: Number(event.target.value) })
                    }
                  />
                </Field>
              </section>
            </div>
          </>
        )}
      </div>

      {issues.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Validation</h2>
          </div>
          <ul className="issue-list">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className={issue.severity}>
                <span className={`pill ${issue.severity === 'error' ? 'bad' : 'warn'}`}>{issue.severity}</span>{' '}
                {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="workflow-editor">
        <div className="card workflow-canvas-card">
          {narrowLayout && <div className="flow-mobile-actions">{flowActions}</div>}
          <div className="flow-canvas workflow-flow-canvas">
            <ReactFlow
              key={`${flowKey}-${narrowLayout ? 'vertical' : 'horizontal'}`}
              nodes={rfAgents}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.1 }}
              minZoom={0.15}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onNodeClick={(_event, agent) => {
                setSelectedId(agent.id);
                setSelectedEdgeId(null);
              }}
              onEdgeClick={(_event, edge) => {
                if (!edge.id.startsWith('transition:')) return;
                setSelectedId(null);
                setSelectedEdgeId(edge.id);
              }}
              onPaneClick={() => setSelectedEdgeId(null)}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={18} color={graphColors.background} />
              <Controls showInteractive={false} />
              {!narrowLayout && (
                <Panel position="top-right" className="flow-panel-actions">
                  {flowActions}
                </Panel>
              )}
            </ReactFlow>
          </div>
        </div>

        <div className="workflow-sidebar">
          <div className="card quick-agent-card">
            <div className="card-head">
              <h2>Agents</h2>
              <span className="muted small">
                {draft.agents.length} agent{draft.agents.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="agent-chip-row">
              {draft.agents.map((agentId) => {
                const agent = agentById.get(agentId);
                return (
                <button
                  key={agentId}
                  type="button"
                  className={`agent-chip ${agentId === selectedId ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedId(agentId);
                    setSelectedEdgeId(null);
                  }}
                >
                  <span className="agent-chip-title">{agent?.name ?? agentId}</span>
                  <span className="muted small">
                    {agent ? passMethodLabel(agent.pass_method) : 'Missing agent'}
                  </span>
                </button>
                );
              })}
            </div>
          </div>

          {selectedEdge ? (
            <div className="card">
              <div className="card-head">
                <h2>Transition</h2>
                <button
                  type="button"
                  className="button small danger"
                  onClick={removeSelectedEdge}
                >
                  Delete transition
                </button>
              </div>
              <p>
                <span className="muted small">From</span>{' '}
                <strong>{selectedEdgeSource?.name ?? selectedEdge.from}</strong>
              </p>
              <p>
                <span className="muted small">To</span>{' '}
                <strong>{selectedEdgeTarget?.name ?? selectedEdge.to}</strong>
              </p>
            </div>
          ) : selectedAgent ? (
            <div className="card">
              <div className="card-head">
                <h2>Agent: {selectedAgent.name}</h2>
                <button
                  type="button"
                  className="button small danger"
                  disabled={draft.agents.length <= 1}
                  title={draft.agents.length <= 1 ? 'A workflow needs at least one agent' : undefined}
                  onClick={deleteSelectedAgent}
                >
                  Delete agent
                </button>
              </div>
              <p className="muted small">
                This workflow references the shared agent “{selectedAgent.name}”. Agent
                configuration is owned by the Agent Library.
              </p>
              <Link
                to={`/agents/${encodeURIComponent(selectedAgent.id)}`}
                className="button small"
              >
                Edit agent
              </Link>
              <dl className="definition-list">
                <dt>Pass method</dt>
                <dd>{passMethodLabel(selectedAgent.pass_method)}</dd>
                <dt>Inputs</dt>
                <dd>{selectedAgent.inputs.map((input) => input.path).join(', ') || 'None'}</dd>
                <dt>String params</dt>
                <dd>
                  {selectedAgent.string_params
                    ? `${selectedAgent.string_params.path} (${selectedAgent.string_params.entries
                        .map((entry) => entry.name)
                        .join(', ')})`
                    : 'None'}
                </dd>
                <dt>Automation</dt>
                <dd>
                  {selectedAgent.ai
                    ? `AI (${selectedAgent.ai.agent})`
                    : selectedAgent.script
                      ? 'TypeScript script'
                      : selectedAgent.push
                        ? `Push (${selectedAgent.push.source} → ${selectedAgent.push.target})`
                        : selectedAgent.pull
                          ? `Pull (${selectedAgent.pull.source} → ${selectedAgent.pull.target})`
                          : 'None (manual)'}
                </dd>
                <dt>Skills</dt>
                <dd>{selectedAgent.ai?.skills?.join(', ') || 'None'}</dd>
              </dl>
            </div>
          ) : (
            <div className="card">
              <p className="muted">Select an agent or transition on the canvas or in the agent list.</p>
            </div>
          )}

        </div>
      </div>

      {agentPickerOpen && (
        <Modal
          wide
          title="Add agent"
          onClose={() => setAgentPickerOpen(false)}
          footer={
            <>
              <Link
                to="/agents"
                className="button"
                onClick={() => setAgentPickerOpen(false)}
              >
                Manage agents
              </Link>
              <button
                type="button"
                className="button"
                onClick={() => setAgentPickerOpen(false)}
              >
                Done
              </button>
            </>
          }
        >
          <p className="muted small">
            Choose an agent from the Agent Library to add to this workflow.
          </p>
          <Field label="Search agents">
            <input
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
              placeholder="Search by name or description"
              autoFocus
            />
          </Field>
          {agentList.length === 0 ? (
            <p className="muted small">No agents yet. Create one in the Agent Library.</p>
          ) : pickerAgents.length === 0 ? (
            <p className="muted small">No agents match this search.</p>
          ) : (
            <div className="agent-picker-list">
              {pickerAgents.map((agent) => {
                const added = draft.agents.includes(agent.id);
                return (
                  <button
                    key={agent.id}
                    type="button"
                    className="agent-picker-item"
                    disabled={added}
                    title={agent.description || `Add agent from ${agent.name}`}
                    onClick={() => {
                      addAgent(agent);
                      setAgentFilter('');
                      setAgentPickerOpen(false);
                    }}
                  >
                    <span className="agent-picker-item-main">
                      <span className="agent-picker-item-title">{agent.name}</span>
                      <span className="muted small">
                        {passMethodLabel(agent.pass_method)}
                        {agent.hasAi
                          ? ` · ${runtimeName(agent.ai?.agent ?? agent.defaultAgent)}${
                              agent.ai?.model ? ` / ${agent.ai.model}` : ''
                            }`
                          : agent.script
                            ? ' · TypeScript script'
                            : agent.push
                              ? ' · Push to coordinator'
                              : agent.pull
                                ? ' · Pull from coordinator'
                                : ''}
                      </span>
                    </span>
                    {added && <span className="pill muted">Added</span>}
                  </button>
                );
              })}
            </div>
          )}
        </Modal>
      )}

    </div>
  );
}
