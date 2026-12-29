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
  CoordinatorSpec,
  LoopBudget,
  LoopSpec,
  NodeSummary,
  ValidationIssue,
  ValidationResult,
  WorkflowLibraryEntry,
} from '@brook/contracts';
import { MAX_LOOP_COUNT } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel } from '../agent-labels';
import {
  useMediaQuery,
  useNodes,
  useRuntimes,
  useWorkflow,
  useWorkerPresets,
  useWorkers,
} from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, Modal, PageHeader } from '../components';

interface WorkflowFlowData {
  title: string;
  passMethod: string;
  automation: string | null;
  selected: boolean;
}

function WorkflowFlowNode({ data }: NodeProps<WorkflowFlowData>) {
  return (
    <div className={`flow-node workflow-flow-node ${data.selected ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-node-title">{data.title}</div>
      <div className="flow-node-meta">{data.passMethod}</div>
      {data.automation && <div className="flow-node-pass">Automation: {data.automation}</div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { workflow: WorkflowFlowNode };

function autoLayout(
  workflow: WorkflowLibraryEntry,
  vertical: boolean,
): Record<string, { x: number; y: number }> {
  const ids = workflow.nodes;
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < workflow.nodes.length; i += 1) {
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

const passMethods: Array<{ value: NodeSummary['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'Automation ready' },
  { value: 'review', label: 'Review' },
];

function passMethodLabel(method: NodeSummary['pass_method']): string {
  return passMethods.find((entry) => entry.value === method)?.label ?? method;
}

function transitionId(edge: { from: string; to: string }): string {
  return `transition:${edge.from}->${edge.to}`;
}

export function WorkflowEditorPage() {
  const { workflowId = '' } = useParams();
  const workflowQuery = useWorkflow(workflowId);
  const runtimes = useRuntimes();
  const nodesQuery = useNodes();
  const workersQuery = useWorkers();
  const workerPresetsQuery = useWorkerPresets();
  const queryClient = useQueryClient();
  const narrowLayout = useMediaQuery('(max-width: 760px)');

  const [draft, setDraft] = useState<WorkflowLibraryEntry | null>(null);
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
  const [nodePickerOpen, setNodePickerOpen] = useState(false);
  const [nodeFilter, setNodeFilter] = useState('');

  useEffect(() => {
    const data = workflowQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.workflow.revision && draft) return;
    loadedRevisionRef.current = data.workflow.revision;
    const clone = structuredClone(data.workflow);
    setDraft(clone);
    setPositions(autoLayout(clone, narrowLayout));
    setSelectedId(clone.nodes[0] ?? null);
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
  const nodeList = nodesQuery.data ?? [];
  const nodeQuery = nodeFilter.trim().toLowerCase();
  const pickerNodes = nodeQuery
    ? nodeList.filter(
        (node) =>
          node.name.toLowerCase().includes(nodeQuery) ||
          node.id.toLowerCase().includes(nodeQuery) ||
          (node.description ?? '').toLowerCase().includes(nodeQuery),
      )
    : nodeList;
  const nodeById = useMemo(
    () => new Map(nodeList.map((node) => [node.id, node])),
    [nodeList],
  );
  const selectedNode = selectedId ? nodeById.get(selectedId) ?? null : null;
  const selectedEdge =
    draft?.edges.find((edge) => transitionId(edge) === selectedEdgeId) ?? null;
  const selectedEdgeSource = selectedEdge
    ? nodeById.get(selectedEdge.from) ?? null
    : null;
  const selectedEdgeTarget = selectedEdge
    ? nodeById.get(selectedEdge.to) ?? null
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

  const updateDraft = (updater: (prev: WorkflowLibraryEntry) => WorkflowLibraryEntry) => {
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
  const updateLoop = (patch: Partial<LoopSpec>) => {
    updateDraft((prev) => ({
      ...prev,
      loop: { count: prev.loop?.count ?? 1, ...prev.loop, ...patch },
    }));
  };
  const updateLoopBudget = (patch: Partial<LoopBudget>) => {
    updateDraft((prev) => {
      const next: LoopBudget = { ...prev.loop?.budget, ...patch };
      if (next.max_calls === undefined) delete next.max_calls;
      if (next.max_tokens === undefined) delete next.max_tokens;
      const hasBudget = next.max_calls !== undefined || next.max_tokens !== undefined;
      return {
        ...prev,
        loop: {
          count: prev.loop?.count ?? 1,
          ...prev.loop,
          ...(hasBudget ? { budget: next } : { budget: undefined }),
        },
      };
    });
  };
  const coordinatorAgentOptions = (() => {
    const ids = runtimeList.map((runtime) => runtime.id);
    const current = draft?.coordinator.agent;
    return current && !ids.includes(current) ? [...ids, current] : ids;
  })();

  const nextNodePosition = (): { x: number; y: number } => {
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

  const addNode = (node: NodeSummary) => {
    if (!draft) return;
    if (draft.nodes.includes(node.id)) {
      setFormError(`Node "${node.name}" is already in this workflow.`);
      return;
    }
    const position = nextNodePosition();
    updateDraft((prev) => ({ ...prev, nodes: [...prev.nodes, node.id] }));
    setPositions((prev) => ({ ...prev, [node.id]: position }));
    setSelectedId(node.id);
    setFormError(null);
  };

  const deleteSelectedNode = () => {
    if (!draft || !selectedId || draft.nodes.length <= 1) return;
    const id = selectedId;
    updateDraft((prev) => {
      return {
        ...prev,
        nodes: prev.nodes.filter((nodeId) => nodeId !== id),
        edges: prev.edges.filter((edge) => edge.from !== id && edge.to !== id),
      };
    });
    setPositions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const remaining = draft.nodes.filter((nodeId) => nodeId !== id);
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
    setSaving(true);
    setFormError(null);
    setFeedback(null);
    try {
      const validation = await api<ValidationResult>('/api/workflows/validate', {
        method: 'POST',
        body: { workflow: draft },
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
          body: draft,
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
        (previous: { workflow: WorkflowLibraryEntry; nodes: NodeSummary[] } | undefined) =>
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

  const rfNodes: Node<WorkflowFlowData>[] = useMemo(() => {
    if (!draft) return [];
    return draft.nodes.map((nodeId) => {
      const node = nodeById.get(nodeId);
      return {
      id: nodeId,
      type: 'workflow',
      position: positions[nodeId] ?? { x: 0, y: 0 },
      data: {
        title: node?.name ?? nodeId,
        passMethod: node ? passMethodLabel(node.pass_method) : 'Missing node',
        automation: node?.ai
          ? runtimeName(node.ai.agent)
          : node?.script
            ? 'Script'
            : node?.push
              ? 'Push'
              : node?.pull
                ? 'Pull'
                : null,
        selected: nodeId === selectedId,
      },
      selected: nodeId === selectedId,
      draggable: true,
      connectable: true,
      };
    });
  }, [draft, positions, selectedId, nodeById, runtimes.data]);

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
          ...(selected ? { color: '#1d4ed8' } : {}),
        },
        style: {
          stroke: selected ? '#1d4ed8' : '#64748b',
          strokeWidth: selected ? 2.5 : 1.5,
        },
      };
    });
    return edges;
  }, [draft, selectedEdgeId]);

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
      setFormError('An edge must connect two different nodes.');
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

  const flowActions = (
    <>
      <button
        type="button"
        className="button small"
        title="Add a node from the Node Library"
        onClick={() => {
          setNodeFilter('');
          setNodePickerOpen(true);
        }}
      >
        Add node
      </button>
      <button
        type="button"
        className="button small"
        title="Recompute node positions from the workflow edges"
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
            disabled={saving || !dirty}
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
        Workflows reference shared nodes from the Node Library. Editing a node changes every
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
                  hint="Automated nodes run on this execution worker unless they override it. Add worker presets on the Workers page to extend these options."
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
              </section>
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">Loop</h3>
                <p className="muted small">
                  Run every node in this workflow this many times. Each iteration reruns all
                  nodes, including owner gates. Handoffs to other workflows release only after the
                  final iteration passes. 1 means no loop.
                </p>
                <Field
                  label="Loop count"
                  hint={`Integer from 1 to ${MAX_LOOP_COUNT}. The loop starts when the project starts.`}
                >
                  <input
                    type="number"
                    min={1}
                    max={MAX_LOOP_COUNT}
                    value={draft.loop?.count ?? 1}
                    onChange={(event) =>
                      updateLoop({
                        count: Math.min(
                          MAX_LOOP_COUNT,
                          Math.max(1, Math.floor(Number(event.target.value)) || 1),
                        ),
                      })
                    }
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
              </section>
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">Coordinator</h3>
                <p className="muted small">
                  The coordinator runs automatically when any node in this workflow fails. It can
                  retry one eligible node (and its downstream nodes) or take no action. It never
                  edits the workflow.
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
                  label="Calls per failed node"
                  hint="Coordinator calls allowed for one node failure episode."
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
                  hint="Cumulative coordinator tokens allowed for one node failure episode. Leave blank for no token cap."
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
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.1 }}
              minZoom={0.15}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onNodeClick={(_event, node) => {
                setSelectedId(node.id);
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
              <Background gap={18} color="#e2e8f0" />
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
          <div className="card quick-node-card">
            <div className="card-head">
              <h2>Nodes</h2>
              <span className="muted small">
                {draft.nodes.length} node{draft.nodes.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="node-chip-row">
              {draft.nodes.map((nodeId) => {
                const node = nodeById.get(nodeId);
                return (
                <button
                  key={nodeId}
                  type="button"
                  className={`node-chip ${nodeId === selectedId ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedId(nodeId);
                    setSelectedEdgeId(null);
                  }}
                >
                  <span className="node-chip-title">{node?.name ?? nodeId}</span>
                  <span className="muted small">
                    {node ? passMethodLabel(node.pass_method) : 'Missing node'}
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
          ) : selectedNode ? (
            <div className="card">
              <div className="card-head">
                <h2>Node: {selectedNode.name}</h2>
                <button
                  type="button"
                  className="button small danger"
                  disabled={draft.nodes.length <= 1}
                  title={draft.nodes.length <= 1 ? 'A workflow needs at least one node' : undefined}
                  onClick={deleteSelectedNode}
                >
                  Delete node
                </button>
              </div>
              <p className="muted small">
                This workflow references the shared node “{selectedNode.name}”. Node
                configuration is owned by the Node Library.
              </p>
              <Link
                to={`/nodes/${encodeURIComponent(selectedNode.id)}`}
                className="button small"
              >
                Edit node
              </Link>
              <dl className="definition-list">
                <dt>Pass method</dt>
                <dd>{passMethodLabel(selectedNode.pass_method)}</dd>
                <dt>Inputs</dt>
                <dd>{selectedNode.inputs.map((input) => input.path).join(', ') || 'None'}</dd>
                <dt>String params</dt>
                <dd>
                  {selectedNode.string_params
                    ? `${selectedNode.string_params.path} (${selectedNode.string_params.entries
                        .map((entry) => entry.name)
                        .join(', ')})`
                    : 'None'}
                </dd>
                <dt>Automation</dt>
                <dd>
                  {selectedNode.ai
                    ? `AI (${selectedNode.ai.agent})`
                    : selectedNode.script
                      ? 'TypeScript script'
                      : selectedNode.push
                        ? `Push (${selectedNode.push.source} → ${selectedNode.push.target})`
                        : selectedNode.pull
                          ? `Pull (${selectedNode.pull.source} → ${selectedNode.pull.target})`
                          : 'None (manual)'}
                </dd>
                <dt>Skills</dt>
                <dd>{selectedNode.ai?.skills?.join(', ') || 'None'}</dd>
              </dl>
            </div>
          ) : (
            <div className="card">
              <p className="muted">Select a node or transition on the canvas or in the node list.</p>
            </div>
          )}

        </div>
      </div>

      {nodePickerOpen && (
        <Modal
          wide
          title="Add node"
          onClose={() => setNodePickerOpen(false)}
          footer={
            <>
              <Link
                to="/nodes"
                className="button"
                onClick={() => setNodePickerOpen(false)}
              >
                Manage nodes
              </Link>
              <button
                type="button"
                className="button"
                onClick={() => setNodePickerOpen(false)}
              >
                Done
              </button>
            </>
          }
        >
          <p className="muted small">
            Choose a node from the Node Library to add to this workflow.
          </p>
          <Field label="Search nodes">
            <input
              value={nodeFilter}
              onChange={(event) => setNodeFilter(event.target.value)}
              placeholder="Search by name or description"
              autoFocus
            />
          </Field>
          {nodeList.length === 0 ? (
            <p className="muted small">No nodes yet. Create one in the Node Library.</p>
          ) : pickerNodes.length === 0 ? (
            <p className="muted small">No nodes match this search.</p>
          ) : (
            <div className="node-picker-list">
              {pickerNodes.map((node) => {
                const added = draft.nodes.includes(node.id);
                return (
                  <button
                    key={node.id}
                    type="button"
                    className="node-picker-item"
                    disabled={added}
                    title={node.description || `Add node from ${node.name}`}
                    onClick={() => {
                      addNode(node);
                      setNodeFilter('');
                      setNodePickerOpen(false);
                    }}
                  >
                    <span className="node-picker-item-main">
                      <span className="node-picker-item-title">{node.name}</span>
                      <span className="muted small">
                        {passMethodLabel(node.pass_method)}
                        {node.hasAi
                          ? ` · ${runtimeName(node.ai?.agent ?? node.defaultAgent)}${
                              node.ai?.model ? ` / ${node.ai.model}` : ''
                            }`
                          : node.script
                            ? ' · TypeScript script'
                            : node.push
                              ? ' · Push to coordinator'
                              : node.pull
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
