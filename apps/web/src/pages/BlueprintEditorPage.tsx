import { useEffect, useMemo, useRef, useState } from 'react';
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
import { useBlueprint, useMediaQuery, useWorkflows } from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, PageHeader } from '../components';
import { flowGraphColors, useResolvedTheme } from '../shell/theme';
import type { ResolvedBlueprintSegmentView } from '../types';

const SEGMENT_PREFIX = 'segment:';
const WORKFLOW_NODE_PREFIX = 'agent:';
const INNER_NODE_WIDTH = 190;
const INNER_NODE_HEIGHT = 84;
const SEGMENT_HEADER_HEIGHT = 52;
const SEGMENT_PADDING = 20;
const SEGMENT_GAP = 80;
const COLUMN_GAP = 60;
const ROW_GAP = 36;

interface SegmentFlowData {
  title: string;
  revision: number;
  agentCount: number;
  selected: boolean;
}

interface WorkflowAgentFlowData {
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

function workflowAgentFlowId(segmentKey: string, agentId: string): string {
  return `${WORKFLOW_NODE_PREFIX}${segmentKey}:${agentId}`;
}

function parseWorkflowAgentFlowId(id: string): BlueprintEndpoint | null {
  if (!id.startsWith(WORKFLOW_NODE_PREFIX)) return null;
  const rest = id.slice(WORKFLOW_NODE_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator <= 0 || separator === rest.length - 1) return null;
  return { segment: rest.slice(0, separator), agent: rest.slice(separator + 1) };
}

function workflowAgentPositions(
  view: ResolvedBlueprintSegmentView,
  vertical: boolean,
): Record<string, { x: number; y: number }> {
  const ids = view.agents.map((agent) => agent.id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let index = 0; index < view.agents.length; index += 1) {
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
      positions[id] = vertical
        ? {
            x: row * (INNER_NODE_WIDTH + COLUMN_GAP),
            y: index * (INNER_NODE_HEIGHT + ROW_GAP),
          }
        : {
            x: index * (INNER_NODE_WIDTH + COLUMN_GAP),
            y: row * (INNER_NODE_HEIGHT + ROW_GAP),
          };
    });
  }
  return positions;
}

function segmentLayout(
  view: ResolvedBlueprintSegmentView,
  vertical: boolean,
): SegmentLayout {
  const positions = workflowAgentPositions(view, vertical);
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

function BlueprintSegmentAgent({ data }: NodeProps<SegmentFlowData>) {
  return (
    <div className={`blueprint-segment-agent ${data.selected ? 'selected' : ''}`}>
      <div className="blueprint-segment-header">
        <div className="blueprint-segment-title">
          <span>{data.title}</span>
        </div>
        <div className="blueprint-segment-meta">
          rev {data.revision} · {data.agentCount} workflow agent{data.agentCount === 1 ? '' : 's'}
        </div>
      </div>
      {data.agentCount === 0 && <div className="blueprint-segment-empty">No workflow agents</div>}
    </div>
  );
}

function BlueprintWorkflowAgent({ data }: NodeProps<WorkflowAgentFlowData>) {
  return (
    <div className={`flow-agent blueprint-workflow-agent ${data.selected ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-agent-title">{data.title}</div>
      <div className="flow-agent-meta">{data.passMethod}</div>
      <div className="flow-agent-pass">Runs on: {data.worker}</div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = {
  blueprintSegment: BlueprintSegmentAgent,
  blueprintWorkflowAgent: BlueprintWorkflowAgent,
};

function endpointLabel(
  views: Map<string, ResolvedBlueprintSegmentView>,
  endpoint: BlueprintEndpoint,
): string {
  const view = views.get(endpoint.segment);
  const agent = view?.agents.find((item) => item.id === endpoint.agent);
  if (!view) return `Missing workflow / ${endpoint.agent}`;
  return `${view.workflow.name} / ${agent?.name ?? endpoint.agent}`;
}

export function BlueprintEditorPage() {
  const { blueprintId = '' } = useParams();
  const blueprintQuery = useBlueprint(blueprintId);
  const workflowsQuery = useWorkflows();
  const queryClient = useQueryClient();
  const narrowLayout = useMediaQuery('(max-width: 760px)');
  const resolvedTheme = useResolvedTheme();
  const graphColors = useMemo(() => flowGraphColors(resolvedTheme), [resolvedTheme]);
  const [draft, setDraft] = useState<Blueprint | null>(null);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [workflowToAdd, setWorkflowToAdd] = useState('');
  const [adding, setAdding] = useState(false);
  const [selectedSegmentKey, setSelectedSegmentKey] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<BlueprintEndpoint | null>(null);
  const [groupPositions, setGroupPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [flowKey, setFlowKey] = useState(0);
  const layoutModeRef = useRef(narrowLayout);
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
      if (view) next.set(segment.key, segmentLayout(view, narrowLayout));
    }
    return next;
  }, [draft, narrowLayout, views]);

  useEffect(() => {
    if (!draft) return;
    if (!selectedSegmentKey || !draft.segments.some((segment) => segment.key === selectedSegmentKey)) {
      setSelectedSegmentKey(draft.segments[0]?.key ?? null);
    }
    if (selectedAgent) {
      const view = views.get(selectedAgent.segment);
      if (!view?.agents.some((agent) => agent.id === selectedAgent.agent)) {
        setSelectedAgent(null);
      }
    }
  }, [draft, segmentLayouts, selectedAgent, selectedSegmentKey, views]);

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

  useEffect(() => {
    if (layoutModeRef.current === narrowLayout) return;
    layoutModeRef.current = narrowLayout;
    if (!draft) return;
    setGroupPositions(autoSegmentPositions(draft.segments, segmentLayouts));
    setFlowKey((key) => key + 1);
  }, [draft, narrowLayout, segmentLayouts]);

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
          workflow: detail.workflow,
          agents: detail.agents,
        },
      }));
      updateDraft((previous) => ({
        ...previous,
        segments: [
          ...previous.segments,
          {
            key,
            workflow_id: detail.workflow.id,
          },
        ],
      }));
      setSelectedSegmentKey(key);
      setSelectedAgent(null);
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
      };
    });
  };

  const removeHandoff = (index: number) => {
    updateDraft((previous) => ({
      ...previous,
      handoffs: previous.handoffs.filter((_, itemIndex) => itemIndex !== index),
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
    const from = parseWorkflowAgentFlowId(connection.source);
    const to = parseWorkflowAgentFlowId(connection.target);
    if (!from || !to) return;
    if (from.segment === to.segment) {
      setFormError(
        'Blueprint connections must link two different workflow segments. Edit internal agent edges in the workflow.',
      );
      return;
    }
    if (
      draft.handoffs.some(
        (edge) =>
          edge.from.segment === from.segment &&
          edge.from.agent === from.agent &&
          edge.to.segment === to.segment &&
          edge.to.agent === to.agent,
      )
    ) {
      setFormError('This handoff already exists.');
      return;
    }
    updateDraft((previous) => ({
      ...previous,
      handoffs: [...previous.handoffs, { from, to }],
    }));
    setFormError(null);
  };

  const autoLayout = () => {
    if (!draft) return;
    setGroupPositions(autoSegmentPositions(draft.segments, segmentLayouts));
    setFlowKey((key) => key + 1);
  };

  const selectedAgentInfo = useMemo(() => {
    if (!draft || !selectedAgent) return null;
    const view = views.get(selectedAgent.segment);
    const agent = view?.agents.find((item) => item.id === selectedAgent.agent);
    return view && agent ? { view, agent } : null;
  }, [draft, selectedAgent, views]);

  const fallbackPositions = useMemo(
    () => autoSegmentPositions(draft?.segments ?? [], segmentLayouts),
    [draft, segmentLayouts],
  );

  const rfAgents: Node[] = useMemo(() => {
    if (!draft) return [];
    const flowAgents: Node[] = [];
    for (const segment of draft.segments) {
      const view = views.get(segment.key);
      const layout = segmentLayouts.get(segment.key);
      if (!layout || !view) continue;
      const position = groupPositions[segment.key] ?? fallbackPositions[segment.key] ?? { x: 0, y: 0 };
      flowAgents.push({
        id: segmentFlowId(segment.key),
        type: 'blueprintSegment',
        position,
        data: {
          title: view.workflow.name,
          revision: view.workflow.revision,
          agentCount: view.agents.length,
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
      for (const agent of view.agents) {
        const inner = layout.positions[agent.id] ?? { x: 0, y: 0 };
        flowAgents.push({
          id: workflowAgentFlowId(segment.key, agent.id),
          type: 'blueprintWorkflowAgent',
          parentId: segmentFlowId(segment.key),
          extent: 'parent',
          position: {
            x: SEGMENT_PADDING + inner.x,
            y: SEGMENT_HEADER_HEIGHT + SEGMENT_PADDING + inner.y,
          },
          data: {
            title: agent.name,
            passMethod: passMethodLabel(agent.pass_method),
            worker: agent.worker ?? view.workflow.worker ?? 'local',
            selected:
              selectedAgent?.segment === segment.key && selectedAgent.agent === agent.id,
          } satisfies WorkflowAgentFlowData,
          style: { width: INNER_NODE_WIDTH, height: INNER_NODE_HEIGHT },
          draggable: false,
          selectable: true,
          connectable: true,
          zIndex: 1,
        });
      }
    }
    return flowAgents;
  }, [
    draft,
    segmentLayouts,
    groupPositions,
    fallbackPositions,
    selectedSegmentKey,
    selectedAgent,
    views,
  ]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!draft) return [];
    const edges: Edge[] = [];
    const segmentHasAgent = (segmentKey: string, agentId: string) =>
      !!views.get(segmentKey)?.agents.some((agent) => agent.id === agentId);

    for (const segment of draft.segments) {
      const view = views.get(segment.key);
      if (!view) continue;
      for (const edge of view.workflow.edges) {
        if (
          !segmentHasAgent(segment.key, edge.from) ||
          !segmentHasAgent(segment.key, edge.to)
        ) {
          continue;
        }
        edges.push({
          id: `internal:${segment.key}:${edge.from}->${edge.to}`,
          source: workflowAgentFlowId(segment.key, edge.from),
          target: workflowAgentFlowId(segment.key, edge.to),
          type: 'smoothstep',
          focusable: false,
          deletable: false,
          style: { stroke: graphColors.edgeMuted, strokeWidth: 1.25, strokeDasharray: '3 4' },
          markerEnd: { type: MarkerType.ArrowClosed, color: graphColors.edgeMuted },
        });
      }
    }

    draft.handoffs.forEach((edge, index) => {
      if (!segmentHasAgent(edge.from.segment, edge.from.agent)) return;
      if (!segmentHasAgent(edge.to.segment, edge.to.agent)) return;
      edges.push({
        id: `handoff:${index}:${edge.from.segment}:${edge.from.agent}->${edge.to.segment}:${edge.to.agent}`,
        source: workflowAgentFlowId(edge.from.segment, edge.from.agent),
        target: workflowAgentFlowId(edge.to.segment, edge.to.agent),
        type: 'smoothstep',
        label: 'handoff',
        deletable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color: graphColors.handoff },
        style: { stroke: graphColors.handoff, strokeWidth: 1.8 },
        labelStyle: { fill: graphColors.edgeLabel, fontSize: 11 },
        labelBgStyle: { fill: graphColors.edgeLabelBackground },
      });
    });

    return edges;
  }, [draft, views, graphColors]);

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
        Blueprints assemble workflows from the Workflow Library. Drag a workflow header to move
        the whole workflow. Drag between workflow agents on the canvas to add a handoff. Edit agents
        and workflows in their own library pages. Each referenced workflow keeps its own
        coordinator inside its segment; the blueprint has no cross-segment coordinator.
      </InfoBanner>

      <div className="card">
        <div className="card-head">
          <h2>Definition</h2>
        </div>
        <Field label="Name">
          <input
            value={draft.name}
            onChange={(event) =>
              updateDraft((previous) => ({ ...previous, name: event.target.value }))
            }
          />
        </Field>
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
          {narrowLayout && (
            <div className="flow-mobile-actions">
              <button
                type="button"
                className="button small"
                title="Recompute workflow positions from the blueprint"
                onClick={autoLayout}
              >
                Auto layout
              </button>
            </div>
          )}
          <div className="flow-canvas blueprint-flow-canvas">
            <ReactFlow
              key={flowKey}
              nodes={rfAgents}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              minZoom={0.15}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onNodeClick={(_event, agent) => {
                if (agent.id.startsWith(SEGMENT_PREFIX)) {
                  setSelectedSegmentKey(agent.id.slice(SEGMENT_PREFIX.length));
                  setSelectedAgent(null);
                  return;
                }
                const endpoint = parseWorkflowAgentFlowId(agent.id);
                if (endpoint) {
                  setSelectedAgent(endpoint);
                  setSelectedSegmentKey(endpoint.segment);
                }
              }}
              onPaneClick={() => setSelectedAgent(null)}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={18} color={graphColors.background} />
              <Controls showInteractive={false} />
              <Panel position="top-left" className="flow-panel-legend">
                <span><i className="legend-line internal" />Workflow</span>
                <span><i className="legend-line handoff" />Handoff</span>
              </Panel>
              {!narrowLayout && (
                <Panel position="top-right" className="flow-panel-actions">
                  <button
                    type="button"
                    className="button small"
                    title="Recompute workflow positions from the blueprint"
                    onClick={autoLayout}
                  >
                    Auto layout
                  </button>
                </Panel>
              )}
            </ReactFlow>
          </div>
        </div>

        <div className="workflow-sidebar">
          <div className="card">
            <div className="card-head">
              <h2>Workflows</h2>
              <span className="muted small">
                {draft.segments.length} workflow{draft.segments.length === 1 ? '' : 's'}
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
                    setSelectedAgent(null);
                  }}
                >
                  <div className="blueprint-workflow-name">
                    {view?.workflow.name ?? 'Missing workflow'}
                  </div>
                  <div className="muted small">
                    {view
                      ? `rev ${view.workflow.revision} · ${view.agents.length} workflow agent${
                          view.agents.length === 1 ? '' : 's'
                        }`
                      : 'This workflow is no longer available in the Workflow Library.'}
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
            <div className="blueprint-workflow-add">
              <select
                aria-label="Workflow to add"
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

          <div className="card blueprint-connections-card">
            <div className="card-head">
              <h2>Connections</h2>
            </div>
            <p className="muted small blueprint-connections-hint">
              Drag from an agent in one workflow to an agent in another to add a handoff.
            </p>
            <section className="blueprint-connections-group">
              <div className="blueprint-connections-group-head">
                <h3>Handoffs</h3>
                <span className="pill muted">{draft.handoffs.length}</span>
              </div>
              {draft.handoffs.length === 0 ? (
                <p className="muted small blueprint-connections-empty">None yet.</p>
              ) : (
                <div className="blueprint-connection-list">
                  {draft.handoffs.map((edge, index) => (
                      <div className="blueprint-connection-row" key={`handoff-${index}`}>
                        <div className="blueprint-connection-endpoints">
                          <span className="blueprint-connection-endpoint">
                            {endpointLabel(views, edge.from)}
                          </span>
                          <span className="blueprint-connection-arrow" aria-hidden="true">
                            →
                          </span>
                          <span className="blueprint-connection-endpoint">
                            {endpointLabel(views, edge.to)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="button small"
                          onClick={() => removeHandoff(index)}
                        >
                          Remove
                        </button>
                      </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {selectedAgentInfo && (
            <div className="card">
              <div className="card-head">
                <h2>Workflow agent</h2>
              </div>
              <h3>{selectedAgentInfo.agent.name}</h3>
              <p className="muted small">
                {selectedAgentInfo.view.workflow.name} · rev{' '}
                {selectedAgentInfo.view.workflow.revision}
              </p>
              <dl className="definition-list">
                <dt>Pass method</dt>
                <dd>{passMethodLabel(selectedAgentInfo.agent.pass_method)}</dd>
                <dt>Worker</dt>
                <dd>
                  {selectedAgentInfo.agent.worker ??
                    selectedAgentInfo.view.workflow.worker ??
                    'local'}
                </dd>
                <dt>Inputs</dt>
                <dd>
                  {selectedAgentInfo.agent.inputs.map((input) => input.path).join(', ') || 'None'}
                </dd>
                <dt>String params</dt>
                <dd>
                  {selectedAgentInfo.agent.string_params
                    ? `${selectedAgentInfo.agent.string_params.path} (${selectedAgentInfo.agent.string_params.entries
                        .map((entry) => entry.name)
                        .join(', ')})`
                    : 'None'}
                </dd>
              </dl>
              <p className="muted small">
                Agent configuration is owned by the Agent Library. Workflow edges and workflow
                settings are owned by the Workflow Library.
              </p>
              <div className="button-row">
                <Link
                  to={`/agents/${encodeURIComponent(selectedAgentInfo.agent.id)}`}
                  className="button small"
                >
                  Edit agent
                </Link>
                <Link
                  to={`/workflows/${encodeURIComponent(selectedAgentInfo.view.workflow.id)}`}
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
