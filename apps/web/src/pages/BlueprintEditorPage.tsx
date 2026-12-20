import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
  Blueprint,
  BlueprintEndpoint,
  ValidationIssue,
  ValidationResult,
  WorkflowDetail,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useBlueprint, useWorkflows } from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, PageHeader } from '../components';
import type { ResolvedBlueprintSegmentView } from '../types';

type ConnectionKind = 'handoffs' | 'rework';

const SEGMENT_PREFIX = 'segment:';
const WORKFLOW_NODE_PREFIX = 'node:';
const INNER_NODE_WIDTH = 190;
const INNER_NODE_HEIGHT = 84;
const SEGMENT_HEADER_HEIGHT = 52;
const SEGMENT_PADDING = 20;
const SEGMENT_GAP = 80;
const COLUMN_GAP = 60;
const ROW_GAP = 36;

interface SegmentFlowData {
  name: string;
  key: string;
  workflowName: string;
  revision: number;
  nodeCount: number;
  selected: boolean;
}

interface WorkflowNodeFlowData {
  title: string;
  passMethod: string;
  worker: string;
  selected: boolean;
}

interface SegmentLayout {
  positions: Record<string, { x: number; y: number }>;
  width: number;
  height: number;
}

function passMethodLabel(method: string): string {
  switch (method) {
    case 'owner_submit':
      return 'Owner submit';
    case 'ai_ready':
      return 'Automation ready';
    case 'review':
      return 'Review';
    default:
      return method;
  }
}

function uniqueSegmentKey(base: string, existing: Set<string>): string {
  const normalized = base.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
  const root = (normalized || 'workflow').slice(0, 70);
  if (!existing.has(root)) return root;
  let index = 2;
  while (existing.has(`${root}-${index}`)) index += 1;
  return `${root}-${index}`;
}

function segmentFlowId(key: string): string {
  return `${SEGMENT_PREFIX}${key}`;
}

function workflowNodeFlowId(segmentKey: string, nodeId: string): string {
  return `${WORKFLOW_NODE_PREFIX}${segmentKey}:${nodeId}`;
}

function parseWorkflowNodeFlowId(id: string): BlueprintEndpoint | null {
  if (!id.startsWith(WORKFLOW_NODE_PREFIX)) return null;
  const rest = id.slice(WORKFLOW_NODE_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator <= 0 || separator === rest.length - 1) return null;
  return { segment: rest.slice(0, separator), node: rest.slice(separator + 1) };
}

function workflowNodePositions(
  view: ResolvedBlueprintSegmentView,
): Record<string, { x: number; y: number }> {
  const ids = view.nodes.map((node) => node.id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let index = 0; index < view.nodes.length; index += 1) {
    let changed = false;
    for (const edge of view.workflow.edges) {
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
    const index = layer.get(id) ?? 0;
    const list = byLayer.get(index) ?? [];
    list.push(id);
    byLayer.set(index, list);
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [index, list] of byLayer) {
    list.forEach((id, row) => {
      positions[id] = {
        x: index * (INNER_NODE_WIDTH + COLUMN_GAP),
        y: row * (INNER_NODE_HEIGHT + ROW_GAP),
      };
    });
  }
  return positions;
}

function segmentLayout(view: ResolvedBlueprintSegmentView): SegmentLayout {
  const positions = workflowNodePositions(view);
  let width = INNER_NODE_WIDTH;
  let height = INNER_NODE_HEIGHT;
  for (const position of Object.values(positions)) {
    width = Math.max(width, position.x + INNER_NODE_WIDTH);
    height = Math.max(height, position.y + INNER_NODE_HEIGHT);
  }
  return {
    positions,
    width: width + SEGMENT_PADDING * 2,
    height: height + SEGMENT_HEADER_HEIGHT + SEGMENT_PADDING * 2,
  };
}

function autoSegmentPositions(
  segments: Blueprint['segments'],
  layouts: Map<string, SegmentLayout>,
): Record<string, { x: number; y: number }> {
  let x = 0;
  const positions: Record<string, { x: number; y: number }> = {};
  for (const segment of segments) {
    const layout = layouts.get(segment.key);
    if (!layout) continue;
    positions[segment.key] = { x, y: 0 };
    x += layout.width + SEGMENT_GAP;
  }
  return positions;
}

function BlueprintSegmentNode({ data }: NodeProps<SegmentFlowData>) {
  return (
    <div className={`blueprint-segment-node ${data.selected ? 'selected' : ''}`}>
      <div className="blueprint-segment-header">
        <div className="blueprint-segment-title">
          <span>{data.name}</span>
          <code>{data.key}</code>
        </div>
        <div className="blueprint-segment-meta">
          {data.workflowName} · rev {data.revision} · {data.nodeCount} workflow node
          {data.nodeCount === 1 ? '' : 's'}
        </div>
      </div>
      {data.nodeCount === 0 && <div className="blueprint-segment-empty">No workflow nodes</div>}
    </div>
  );
}

function BlueprintWorkflowNode({ data }: NodeProps<WorkflowNodeFlowData>) {
  return (
    <div className={`flow-node blueprint-workflow-node ${data.selected ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-node-title">{data.title}</div>
      <div className="flow-node-meta">{data.passMethod}</div>
      <div className="flow-node-pass">Runs on: {data.worker}</div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = {
  blueprintSegment: BlueprintSegmentNode,
  blueprintWorkflowNode: BlueprintWorkflowNode,
};

function endpointLabel(
  blueprint: Blueprint,
  views: Map<string, ResolvedBlueprintSegmentView>,
  endpoint: BlueprintEndpoint,
): string {
  const segment = blueprint.segments.find((item) => item.key === endpoint.segment);
  const view = views.get(endpoint.segment);
  const node = view?.nodes.find((item) => item.id === endpoint.node);
  if (!segment) return `${endpoint.segment} / ${endpoint.node}`;
  return `${segment.name} / ${node?.name ?? endpoint.node}`;
}

export function BlueprintEditorPage() {
  const { blueprintId = '' } = useParams();
  const blueprintQuery = useBlueprint(blueprintId);
  const workflowsQuery = useWorkflows();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Blueprint | null>(null);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [workflowToAdd, setWorkflowToAdd] = useState('');
  const [adding, setAdding] = useState(false);
  const [selectedSegmentKey, setSelectedSegmentKey] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<BlueprintEndpoint | null>(null);
  const [connectKind, setConnectKind] = useState<ConnectionKind>('handoffs');
  const [groupPositions, setGroupPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [flowKey, setFlowKey] = useState(0);
  const [localViews, setLocalViews] = useState<Record<string, ResolvedBlueprintSegmentView>>({});

  useEffect(() => {
    if (blueprintQuery.data && !dirty) {
      setDraft(structuredClone(blueprintQuery.data.blueprint));
    }
  }, [blueprintQuery.data, dirty]);

  useEffect(() => {
    const data = blueprintQuery.data;
    if (!data) return;
    setLocalViews((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const segment of data.segments) {
        if (next[segment.key]) {
          delete next[segment.key];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [blueprintQuery.data]);

  const workflows = workflowsQuery.data ?? [];
  const views = useMemo(() => {
    const next = new Map<string, ResolvedBlueprintSegmentView>();
    for (const segment of blueprintQuery.data?.segments ?? []) {
      next.set(segment.key, segment);
    }
    for (const [key, view] of Object.entries(localViews)) {
      next.set(key, view);
    }
    return next;
  }, [blueprintQuery.data, localViews]);
  const segmentLayouts = useMemo(() => {
    const next = new Map<string, SegmentLayout>();
    for (const segment of draft?.segments ?? []) {
      const view = views.get(segment.key);
      if (view) next.set(segment.key, segmentLayout(view));
    }
    return next;
  }, [draft, views]);

  useEffect(() => {
    if (!draft) return;
    if (!selectedSegmentKey || !draft.segments.some((segment) => segment.key === selectedSegmentKey)) {
      setSelectedSegmentKey(draft.segments[0]?.key ?? null);
    }
    if (selectedNode) {
      const view = views.get(selectedNode.segment);
      if (!view?.nodes.some((node) => node.id === selectedNode.node)) {
        setSelectedNode(null);
      }
    }
  }, [draft, segmentLayouts, selectedNode, selectedSegmentKey, views]);

  useEffect(() => {
    if (!draft) return;
    setGroupPositions((previous) => {
      const validKeys = new Set(draft.segments.map((segment) => segment.key));
      const next = { ...previous };
      let changed = false;
      for (const key of Object.keys(next)) {
        if (!validKeys.has(key)) {
          delete next[key];
          changed = true;
        }
      }
      let rightmost = -Infinity;
      for (const segment of draft.segments) {
        const position = next[segment.key];
        if (!position) continue;
        const size = segmentLayouts.get(segment.key);
        rightmost = Math.max(rightmost, position.x + (size?.width ?? 0));
      }
      for (const segment of draft.segments) {
        if (next[segment.key]) continue;
        const size = segmentLayouts.get(segment.key);
        const x = Number.isFinite(rightmost) ? rightmost + SEGMENT_GAP : 0;
        next[segment.key] = { x, y: 0 };
        rightmost = x + (size?.width ?? 0);
        changed = true;
      }
      return changed ? next : previous;
    });
  }, [draft, segmentLayouts]);

  const updateDraft = (updater: (previous: Blueprint) => Blueprint) => {
    setDraft((previous) => (previous ? updater(previous) : previous));
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error('blueprint is not loaded');
      const validation = await api<ValidationResult>('/api/blueprints/validate', {
        method: 'POST',
        body: { blueprint: draft },
      });
      setIssues([...validation.errors, ...validation.warnings]);
      return api<Blueprint>(`/api/blueprints/${encodeURIComponent(blueprintId)}`, {
        method: 'PUT',
        body: { blueprint: draft },
        ifMatch: blueprintQuery.data?.blueprint.revision ?? draft.revision,
      });
    },
    onSuccess: (saved) => {
      setDirty(false);
      setDraft(structuredClone(saved));
      setFeedback('Blueprint saved.');
      void queryClient.invalidateQueries({ queryKey: ['blueprints'] });
      void queryClient.invalidateQueries({ queryKey: ['blueprint', blueprintId] });
    },
    onError: (err) => setFormError(errorMessage(err)),
  });

  const addSegment = async () => {
    if (!draft || !workflowToAdd) return;
    setAdding(true);
    setFormError(null);
    try {
      const detail = await api<WorkflowDetail>(
        `/api/workflows/${encodeURIComponent(workflowToAdd)}`,
      );
      const key = uniqueSegmentKey(
        detail.workflow.id,
        new Set(draft.segments.map((item) => item.key)),
      );
      setLocalViews((previous) => ({
        ...previous,
        [key]: {
          key,
          name: detail.workflow.name,
          workflow: detail.workflow,
          nodes: detail.nodes,
        },
      }));
      updateDraft((previous) => ({
        ...previous,
        segments: [
          ...previous.segments,
          {
            key,
            name: detail.workflow.name,
            workflow_id: detail.workflow.id,
          },
        ],
      }));
      setSelectedSegmentKey(key);
      setSelectedNode(null);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const removeSegment = (key: string) => {
    setLocalViews((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    updateDraft((previous) => {
      if (previous.segments.length <= 1) return previous;
      const segments = previous.segments.filter((segment) => segment.key !== key);
      return {
        ...previous,
        segments,
        handoffs: previous.handoffs.filter(
          (edge) => edge.from.segment !== key && edge.to.segment !== key,
        ),
        rework: previous.rework.filter(
          (edge) => edge.from.segment !== key && edge.to.segment !== key,
        ),
      };
    });
  };

  const removeEdge = (kind: ConnectionKind, index: number) => {
    updateDraft((previous) => ({
      ...previous,
      [kind]: previous[kind].filter((_, itemIndex) => itemIndex !== index),
    }));
  };

  const onNodesChange = (changes: NodeChange[]) => {
    for (const change of changes) {
      if (
        change.type === 'position' &&
        change.position &&
        change.id.startsWith(SEGMENT_PREFIX)
      ) {
        const key = change.id.slice(SEGMENT_PREFIX.length);
        setGroupPositions((previous) => ({
          ...previous,
          [key]: change.position!,
        }));
      }
    }
  };

  const onConnect = (connection: Connection) => {
    if (!draft || !connection.source || !connection.target) return;
    const from = parseWorkflowNodeFlowId(connection.source);
    const to = parseWorkflowNodeFlowId(connection.target);
    if (!from || !to) return;
    if (from.segment === to.segment) {
      setFormError(
        'Blueprint connections must link two different workflow segments. Edit internal node edges in the workflow.',
      );
      return;
    }
    if (
      draft[connectKind].some(
        (edge) =>
          edge.from.segment === from.segment &&
          edge.from.node === from.node &&
          edge.to.segment === to.segment &&
          edge.to.node === to.node,
      )
    ) {
      setFormError(`This ${connectKind === 'handoffs' ? 'handoff' : 'rework'} already exists.`);
      return;
    }
    updateDraft((previous) => ({
      ...previous,
      [connectKind]: [...previous[connectKind], { from, to }],
    }));
    setFormError(null);
  };

  const autoLayout = () => {
    if (!draft) return;
    setGroupPositions(autoSegmentPositions(draft.segments, segmentLayouts));
    setFlowKey((key) => key + 1);
  };

  const selectedNodeInfo = useMemo(() => {
    if (!draft || !selectedNode) return null;
    const segment = draft.segments.find((item) => item.key === selectedNode.segment);
    const view = views.get(selectedNode.segment);
    const node = view?.nodes.find((item) => item.id === selectedNode.node);
    return segment && view && node ? { segment, view, node } : null;
  }, [draft, selectedNode, views]);

  const fallbackPositions = useMemo(
    () => autoSegmentPositions(draft?.segments ?? [], segmentLayouts),
    [draft, segmentLayouts],
  );

  const rfNodes: Node[] = useMemo(() => {
    if (!draft) return [];
    const nodes: Node[] = [];
    for (const segment of draft.segments) {
      const view = views.get(segment.key);
      const layout = segmentLayouts.get(segment.key);
      if (!layout || !view) continue;
      const position = groupPositions[segment.key] ?? fallbackPositions[segment.key] ?? { x: 0, y: 0 };
      nodes.push({
        id: segmentFlowId(segment.key),
        type: 'blueprintSegment',
        position,
        data: {
          name: segment.name,
          key: segment.key,
          workflowName: view.workflow.name,
          revision: view.workflow.revision,
          nodeCount: view.nodes.length,
          selected: selectedSegmentKey === segment.key,
        } satisfies SegmentFlowData,
        style: { width: layout.width, height: layout.height },
        draggable: true,
        selectable: true,
        connectable: false,
        dragHandle: '.blueprint-segment-header',
        zIndex: 0,
      });
    }
    for (const segment of draft.segments) {
      const view = views.get(segment.key);
      const layout = segmentLayouts.get(segment.key);
      if (!layout || !view) continue;
      for (const node of view.nodes) {
        const inner = layout.positions[node.id] ?? { x: 0, y: 0 };
        nodes.push({
          id: workflowNodeFlowId(segment.key, node.id),
          type: 'blueprintWorkflowNode',
          parentId: segmentFlowId(segment.key),
          extent: 'parent',
          position: {
            x: SEGMENT_PADDING + inner.x,
            y: SEGMENT_HEADER_HEIGHT + SEGMENT_PADDING + inner.y,
          },
          data: {
            title: node.name,
            passMethod: passMethodLabel(node.pass_method),
            worker: node.worker ?? view.workflow.worker ?? 'local',
            selected:
              selectedNode?.segment === segment.key && selectedNode.node === node.id,
          } satisfies WorkflowNodeFlowData,
          style: { width: INNER_NODE_WIDTH, height: INNER_NODE_HEIGHT },
          draggable: false,
          selectable: true,
          connectable: true,
          zIndex: 1,
        });
      }
    }
    return nodes;
  }, [
    draft,
    segmentLayouts,
    groupPositions,
    fallbackPositions,
    selectedSegmentKey,
    selectedNode,
    views,
  ]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!draft) return [];
    const edges: Edge[] = [];
    const segmentHasNode = (segmentKey: string, nodeId: string) =>
      !!views.get(segmentKey)?.nodes.some((node) => node.id === nodeId);

    for (const segment of draft.segments) {
      const view = views.get(segment.key);
      if (!view) continue;
      for (const edge of view.workflow.edges) {
        if (
          !segmentHasNode(segment.key, edge.from) ||
          !segmentHasNode(segment.key, edge.to)
        ) {
          continue;
        }
        edges.push({
          id: `internal:${segment.key}:${edge.from}->${edge.to}`,
          source: workflowNodeFlowId(segment.key, edge.from),
          target: workflowNodeFlowId(segment.key, edge.to),
          type: 'smoothstep',
          focusable: false,
          deletable: false,
          style: { stroke: '#cbd5e1', strokeWidth: 1.25, strokeDasharray: '3 4' },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#cbd5e1' },
        });
      }
    }

    draft.handoffs.forEach((edge, index) => {
      if (!segmentHasNode(edge.from.segment, edge.from.node)) return;
      if (!segmentHasNode(edge.to.segment, edge.to.node)) return;
      edges.push({
        id: `handoff:${index}:${edge.from.segment}:${edge.from.node}->${edge.to.segment}:${edge.to.node}`,
        source: workflowNodeFlowId(edge.from.segment, edge.from.node),
        target: workflowNodeFlowId(edge.to.segment, edge.to.node),
        type: 'smoothstep',
        label: 'handoff',
        deletable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color: '#2563eb' },
        style: { stroke: '#2563eb', strokeWidth: 1.8 },
        labelStyle: { fill: '#1d4ed8', fontSize: 11 },
        labelBgStyle: { fill: '#eff6ff' },
      });
    });

    draft.rework.forEach((edge, index) => {
      if (!segmentHasNode(edge.from.segment, edge.from.node)) return;
      if (!segmentHasNode(edge.to.segment, edge.to.node)) return;
      edges.push({
        id: `rework:${index}:${edge.from.segment}:${edge.from.node}->${edge.to.segment}:${edge.to.node}`,
        source: workflowNodeFlowId(edge.from.segment, edge.from.node),
        target: workflowNodeFlowId(edge.to.segment, edge.to.node),
        type: 'smoothstep',
        label: 'rework',
        deletable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color: '#d97706' },
        style: { stroke: '#d97706', strokeWidth: 1.6, strokeDasharray: '6 4' },
        labelStyle: { fill: '#b45309', fontSize: 11 },
        labelBgStyle: { fill: '#fff7ed' },
      });
    });

    return edges;
  }, [draft, views]);

  if (blueprintQuery.isLoading) return <Loading label="Loading blueprint…" />;
  if (blueprintQuery.error) return <ErrorBanner message={errorMessage(blueprintQuery.error)} />;
  if (!draft) return null;

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/blueprints">← Blueprints</Link>}
        title={draft.name}
        subtitle="Assemble referenced workflows. Workflow edits apply here automatically; existing projects keep their own snapshot."
        actions={
          <button
            type="button"
            className="button primary"
            disabled={!dirty || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? 'Saving…' : 'Save blueprint'}
          </button>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && <div className="banner success">{feedback}</div>}
      {issues.length > 0 && (
        <div className="banner error">
          {issues.slice(0, 8).map((issue) => (
            <div key={`${issue.code}:${issue.message}`}>{issue.message}</div>
          ))}
        </div>
      )}
      <InfoBanner>
        Each segment references a workflow from the Workflow Library. Drag a workflow header to
        move the whole workflow. Drag between workflow nodes on the canvas to add a handoff or
        cross-segment rework. Edit nodes and workflows in their own library pages.
      </InfoBanner>

      <div className="card">
        <div className="card-head">
          <h2>Definition</h2>
        </div>
        <div className="defaults-grid">
          <Field label="Name">
            <input
              value={draft.name}
              onChange={(event) =>
                updateDraft((previous) => ({ ...previous, name: event.target.value }))
              }
            />
          </Field>
          <Field label="Blueprint id">
            <input value={draft.id} disabled />
          </Field>
        </div>
        <Field label="Description">
          <textarea
            rows={2}
            value={draft.description ?? ''}
            onChange={(event) =>
              updateDraft((previous) => ({
                ...previous,
                description: event.target.value,
              }))
            }
          />
        </Field>
      </div>

      <div className="workflow-editor">
        <div className="card workflow-canvas-card">
          <div className="flow-canvas blueprint-flow-canvas">
            <ReactFlow
              key={flowKey}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              minZoom={0.15}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onNodeClick={(_event, node) => {
                if (node.id.startsWith(SEGMENT_PREFIX)) {
                  setSelectedSegmentKey(node.id.slice(SEGMENT_PREFIX.length));
                  setSelectedNode(null);
                  return;
                }
                const endpoint = parseWorkflowNodeFlowId(node.id);
                if (endpoint) {
                  setSelectedNode(endpoint);
                  setSelectedSegmentKey(endpoint.segment);
                }
              }}
              onPaneClick={() => setSelectedNode(null)}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={18} color="#e2e8f0" />
              <Controls showInteractive={false} />
              <Panel position="top-left" className="flow-panel-legend">
                <span><i className="legend-line internal" />Workflow</span>
                <span><i className="legend-line handoff" />Handoff</span>
                <span><i className="legend-line rework" />Rework</span>
              </Panel>
              <Panel position="top-right" className="flow-panel-actions">
                <span className="muted small">Connect</span>
                <button
                  type="button"
                  className={`button small ${connectKind === 'handoffs' ? 'primary' : ''}`}
                  aria-pressed={connectKind === 'handoffs'}
                  onClick={() => setConnectKind('handoffs')}
                >
                  Handoff
                </button>
                <button
                  type="button"
                  className={`button small ${connectKind === 'rework' ? 'primary' : ''}`}
                  aria-pressed={connectKind === 'rework'}
                  onClick={() => setConnectKind('rework')}
                >
                  Rework
                </button>
                <button
                  type="button"
                  className="button small"
                  title="Recompute workflow positions from the blueprint"
                  onClick={autoLayout}
                >
                  Auto layout
                </button>
              </Panel>
            </ReactFlow>
          </div>
        </div>

        <div className="workflow-sidebar">
          <div className="card">
            <div className="card-head">
              <h2>Workflows</h2>
              <span className="muted small">
                {draft.segments.length} segment{draft.segments.length === 1 ? '' : 's'}
              </span>
            </div>
            {draft.segments.map((segment) => {
              const view = views.get(segment.key);
              return (
                <div
                  className={`blueprint-segment-row ${selectedSegmentKey === segment.key ? 'selected' : ''}`}
                  key={segment.key}
                  onClick={() => {
                    setSelectedSegmentKey(segment.key);
                    setSelectedNode(null);
                  }}
                >
                  <div className="title-with-badge">
                    <input
                      aria-label={`Segment name for ${segment.key}`}
                      value={segment.name}
                      onChange={(event) =>
                        updateDraft((previous) => ({
                          ...previous,
                          segments: previous.segments.map((item) =>
                            item.key === segment.key
                              ? { ...item, name: event.target.value }
                              : item,
                          ),
                        }))
                      }
                    />
                    <code>{segment.key}</code>
                  </div>
                  <div className="muted small">
                    {segment.workflow_id}
                    {view
                      ? ` · rev ${view.workflow.revision} · ${view.nodes.length} workflow node${
                          view.nodes.length === 1 ? '' : 's'
                        }`
                      : ' · missing workflow'}
                  </div>
                  <div className="button-row">
                    <Link
                      to={`/workflows/${encodeURIComponent(segment.workflow_id)}`}
                      className="button small"
                    >
                      Open workflow
                    </Link>
                    <button
                      type="button"
                      className="button small danger"
                      disabled={draft.segments.length <= 1}
                      onClick={() => removeSegment(segment.key)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
            <div className="button-row">
              <select
                value={workflowToAdd}
                onChange={(event) => setWorkflowToAdd(event.target.value)}
              >
                <option value="">Add a workflow…</option>
                {workflows.map((workflow) => (
                  <option key={workflow.id} value={workflow.id}>
                    {workflow.name} · rev {workflow.revision}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="button small"
                disabled={!workflowToAdd || adding}
                onClick={() => void addSegment()}
              >
                {adding ? 'Adding…' : 'Add workflow'}
              </button>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Connections</h2>
            </div>
            <p className="muted small">
              Pick Handoff or Rework above the canvas, then drag from a node in one workflow to a
              node in another.
            </p>
            {(
              [
                ['handoffs', 'Handoffs'],
                ['rework', 'Cross-segment rework'],
              ] as const
            ).map(([kind, title]) => (
              <div className="sidebar-section" key={kind}>
                <div className="card-head">
                  <h3>{title}</h3>
                  <span className="muted small">{draft[kind].length}</span>
                </div>
                {draft[kind].length === 0 ? (
                  <p className="muted small">None yet.</p>
                ) : (
                  draft[kind].map((edge, index) => (
                    <div className="blueprint-connection-row" key={`${kind}-${index}`}>
                      <span>
                        {endpointLabel(draft, views, edge.from)} →{' '}
                        {endpointLabel(draft, views, edge.to)}
                      </span>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => removeEdge(kind, index)}
                      >
                        Remove
                      </button>
                    </div>
                  ))
                )}
              </div>
            ))}
          </div>

          {selectedNodeInfo && (
            <div className="card">
              <div className="card-head">
                <h2>Workflow node</h2>
              </div>
              <h3>{selectedNodeInfo.node.name}</h3>
              <p className="muted small">
                {selectedNodeInfo.segment.name} · {selectedNodeInfo.view.workflow.name} · rev{' '}
                {selectedNodeInfo.view.workflow.revision}
              </p>
              <dl className="definition-list">
                <dt>Pass method</dt>
                <dd>{passMethodLabel(selectedNodeInfo.node.pass_method)}</dd>
                <dt>Worker</dt>
                <dd>
                  {selectedNodeInfo.node.worker ??
                    selectedNodeInfo.view.workflow.worker ??
                    'local'}
                </dd>
                <dt>Inputs</dt>
                <dd>
                  {selectedNodeInfo.node.inputs.map((input) => input.path).join(', ') || 'None'}
                </dd>
                <dt>Outputs</dt>
                <dd>
                  {selectedNodeInfo.node.outputs.map((output) => output.path).join(', ') || 'None'}
                </dd>
                <dt>Return paths</dt>
                <dd>
                  {selectedNodeInfo.view.workflow.return_paths
                    .map((item) => `${item.path}${item.required ? ' (required)' : ''}`)
                    .join(', ') ||
                    'Required outputs and run records only'}
                </dd>
              </dl>
              <p className="muted small">
                Node configuration is owned by the Node Library. Workflow edges and workflow
                settings are owned by the Workflow Library.
              </p>
              <div className="button-row">
                <Link
                  to={`/nodes/${encodeURIComponent(selectedNodeInfo.node.id)}`}
                  className="button small"
                >
                  Edit node
                </Link>
                <Link
                  to={`/workflows/${encodeURIComponent(selectedNodeInfo.view.workflow.id)}`}
                  className="button small"
                >
                  Open workflow
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
