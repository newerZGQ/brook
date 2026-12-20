import { useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from 'reactflow';
import { formatNodeStatus, type NodeState, type ProjectInitialInput } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useEvents, useProject } from '../hooks';
import {
  ErrorBanner,
  formatDateTime,
  InfoBanner,
  Loading,
  NodeStatusBadge,
  PageHeader,
  PassMethodLabel,
  ProjectStatusBadge,
  relativeTime,
} from '../components';
import type { ProjectResponse } from '../types';
import { ProjectInitialInputs } from '../ProjectInitialInputs';

interface FlowNodeData {
  title: string;
  status: NodeState['status'];
  round: number;
  phase: NodeState['phase'] | null;
  passMethod: ProjectResponse['workflow']['nodes'][number]['pass_method'];
  questionPreview: string | null;
}

function WorkflowNode({ data }: NodeProps<FlowNodeData>) {
  return (
    <div className={`flow-node flow-${data.status}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-node-title">{data.title}</div>
      <div className="flow-node-meta">{formatNodeStatus(data)}</div>
      {data.questionPreview && (
        <div className="flow-node-question" title={data.questionPreview}>
          Q: {data.questionPreview}
        </div>
      )}
      <div className="flow-node-pass">
        <PassMethodLabel method={data.passMethod} />
      </div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { workflow: WorkflowNode };

function layoutWorkflow(project: ProjectResponse): Record<string, { x: number; y: number }> {
  const ids = project.workflow.nodes.map((n) => n.id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < project.workflow.nodes.length; i += 1) {
    let changed = false;
    for (const edge of project.workflow.edges) {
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
      positions[id] = { x: l * 250, y: index * 130 };
    });
  }
  return positions;
}

function eventLabel(
  event: { type: string; nodeId?: string; data?: Record<string, unknown> },
  nodeTitles: Map<string, string>,
): string {
  const nodeName = event.nodeId ? nodeTitles.get(event.nodeId) ?? event.nodeId : undefined;
  const node = nodeName ? ` · ${nodeName}` : '';
  switch (event.type) {
    case 'project.created':
      return 'Project created';
    case 'project.started':
      return 'Project started';
    case 'node.started':
      return `Node started${node}`;
    case 'node.phase_changed':
      return `Phase changed${node}`;
    case 'node.ai.attempt_started':
      return `Automation run started${node}`;
    case 'node.ai.attempt_finished':
      return `Automation run finished${node}`;
    case 'node.ai.attempt_aborted_by_owner':
      return `Automation run stopped by owner${node}`;
    case 'node.ai.question_asked':
      return `Agent question asked${node}`;
    case 'node.ai.question_answered':
      return `Agent question answered${node}`;
    case 'node.ai.question_closed':
      return `Agent question closed${node}`;
    case 'node.outputs_committed':
      return `Outputs committed${node}`;
    case 'node.passed':
      return `Node passed${node}`;
    case 'node.failed':
      return `Node failed${node}`;
    case 'node.invalidated':
      return `Node invalidated${node}`;
    case 'node.reopened':
      return `Node reopened${node}`;
    case 'node.reworked':
      return `Node reworked${node}`;
    case 'node.retried':
      return `Node retried${node}`;
    case 'node.gated':
      return `Node gated${node}`;
    case 'review.approved':
      return `Approved${node}`;
    case 'review.changes_requested':
      return `Changes requested${node}`;
    case 'review.rejected':
      return `Rejected${node}`;
    case 'change_request.created':
      return `Rework requested${node}`;
    case 'change_request.resolved':
      return `Rework resolved${node}`;
    case 'comment.added':
      return `Comment added${node}`;
    case 'comment.resolved':
      return `Comment resolved${node}`;
    default:
      return `${event.type}${node}`;
  }
}

export function ProjectPage() {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const project = useProject(projectId);
  const events = useEvents(projectId);

  const start = useMutation({
    mutationFn: () => {
      if (!project.data) throw new Error('project not loaded');
      return api<ProjectResponse>(`/api/projects/${projectId}/start`, {
        method: 'POST',
        ifMatch: project.data.project.revision,
        body: {},
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['events', projectId] });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });

  const flow = useMemo(() => {
    if (!project.data) return { nodes: [] as Node<FlowNodeData>[], edges: [] as Edge[] };
    const positions = layoutWorkflow(project.data);
    const nodes: Node<FlowNodeData>[] = project.data.workflow.nodes.map((def) => {
      const state = project.data!.nodes[def.id];
      const questions = project.data!.questions?.[def.id] ?? [];
      const openQuestion = questions.find((question) => question.status === 'open');
      return {
        id: def.id,
        type: 'workflow',
        position: positions[def.id] ?? { x: 0, y: 0 },
        data: {
          title: def.title,
          status: state?.status ?? 'not_run',
          round: state?.round ?? 0,
          phase: state?.phase ?? null,
          passMethod: def.pass_method,
          questionPreview: openQuestion?.question ?? null,
        },
        draggable: false,
        connectable: false,
      };
    });
    const edges: Edge[] = project.data.workflow.edges.map((edge) => ({
      id: `${edge.from}->${edge.to}`,
      source: edge.from,
      target: edge.to,
      markerEnd: { type: MarkerType.ArrowClosed },
      style: { stroke: '#64748b', strokeWidth: 1.5 },
    }));
    const openReworkPairs = new Map<string, { source: string; target: string }>();
    for (const cr of project.data.changeRequests ?? []) {
      if (cr.status !== 'open') continue;
      openReworkPairs.set(`${cr.sourceNode}->${cr.targetNode}`, {
        source: cr.sourceNode,
        target: cr.targetNode,
      });
    }
    for (const [reviewId, targetId] of Object.entries(project.data.workflow.rework)) {
      if (openReworkPairs.has(`${reviewId}->${targetId}`)) continue;
      edges.push({
        id: `rework:${reviewId}->${targetId}`,
        source: reviewId,
        target: targetId,
        label: 'rework',
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, color: '#d97706' },
        style: { stroke: '#d97706', strokeWidth: 1.5, strokeDasharray: '6 4' },
        labelStyle: { fill: '#b45309', fontSize: 11 },
        labelBgStyle: { fill: '#fff7ed' },
      });
    }
    for (const pair of openReworkPairs.values()) {
      edges.push({
        id: `rework:${pair.source}->${pair.target}`,
        source: pair.source,
        target: pair.target,
        label: 'rework open',
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, color: '#d97706' },
        style: { stroke: '#d97706', strokeWidth: 2, strokeDasharray: '6 4' },
        labelStyle: { fill: '#b45309', fontSize: 11 },
        labelBgStyle: { fill: '#fff7ed' },
      });
    }
    return { nodes, edges };
  }, [project.data]);

  if (project.isLoading) return <Loading label="Loading project…" />;
  if (project.error) return <ErrorBanner message={errorMessage(project.error)} />;
  if (!project.data) return null;
  const { project: meta, nodes, workflow, status, corrupt } = project.data;
  const nodeTitles = new Map(workflow.nodes.map((node) => [node.id, node.title]));
  const canStart =
    !meta.started_at && !corrupt && Object.values(nodes).every((n) => n.status === 'not_run');

  const sortedEvents = [...(events.data ?? [])].sort((a, b) => b.seq - a.seq).slice(0, 20);
  const initialInputs: ProjectInitialInput[] = (() => {
    if (meta.initial_inputs.length > 0) return meta.initial_inputs;
    // Older projects predate the descriptor list; reconstruct what we can from
    // their creation event and string-input metadata.
    const created = (events.data ?? []).find((event) => event.type === 'project.created');
    const rawPaths = created?.data?.initialInputs;
    const paths = Array.isArray(rawPaths)
      ? rawPaths.filter((path): path is string => typeof path === 'string')
      : [];
    const stringByPath = new Map(
      (meta.string_inputs ?? []).map((input) => [input.path, input]),
    );
    const out: ProjectInitialInput[] = paths.map((path) => {
      const stringInput = stringByPath.get(path);
      return stringInput
        ? { type: 'string', path, name: stringInput.name }
        : { type: 'file', path };
    });
    for (const stringInput of meta.string_inputs ?? []) {
      if (!out.some((input) => input.path === stringInput.path)) {
        out.push({ type: 'string', path: stringInput.path, name: stringInput.name });
      }
    }
    return out;
  })();

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/projects">← Projects</Link>}
        title={meta.name}
        subtitle={
          meta.source.blueprint
            ? <>Blueprint: {meta.source.blueprint.name}</>
            : <>Workflow: {meta.source.segments[0]?.workflow.name ?? 'Unknown'}</>
        }
        actions={
          <>
            <Link className="button" to={`/projects/${projectId}/files`}>
              Files
            </Link>
            <Link className="button" to="/inbox">
              Inbox
            </Link>
            {canStart && (
              <button
                type="button"
                className="button primary"
                disabled={start.isPending}
                onClick={() => start.mutate()}
              >
                {start.isPending ? 'Starting…' : 'Start project'}
              </button>
            )}
          </>
        }
      />
      {(meta.source.blueprint || meta.source.segments.length > 1) && (
        <div className="muted small" style={{ marginBottom: 12 }}>
          Sources:{' '}
          {meta.source.segments
            .map(
              (segment) =>
                `${segment.name} (${segment.workflow.id} rev ${segment.workflow.revision})`,
            )
            .join(' · ')}
        </div>
      )}
      <ErrorBanner message={start.error ? errorMessage(start.error) : null} />
      {corrupt && (
        <div className="banner error">
          This project&apos;s workflow file was changed after creation, so it is locked. Restore it or create a
          new project from the workflow.
        </div>
      )}
      {!meta.started_at && !corrupt && (
        <InfoBanner>
          Start the project to begin at the first step. AI work starts automatically.
        </InfoBanner>
      )}
      <div className="project-stats">
        <div className="stat-card">
          <span className="stat-label">Project status</span>
          <ProjectStatusBadge status={status} />
        </div>
        <div className="stat-card">
          <span className="stat-label">Started</span>
          <span>{meta.started_at ? formatDateTime(meta.started_at) : 'Not yet'}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Running / Failed</span>
          <span>
            {Object.values(nodes).filter((n) => n.status === 'running').length} running ·{' '}
            {Object.values(nodes).filter((n) => n.status === 'failed').length} failed
          </span>
        </div>
      </div>

      <div className="project-grid">
        <div>
          <ProjectInitialInputs projectId={projectId} inputs={initialInputs} />
          <div className="card graph-card">
            <div className="card-head">
              <h2>Workflow</h2>
              <span className="muted small">Solid: normal transitions · Dashed: rework</span>
            </div>
            <div className="flow-canvas">
              <ReactFlow
                nodes={flow.nodes}
                edges={flow.edges}
                nodeTypes={nodeTypes}
                fitView
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                panOnDrag
                zoomOnDoubleClick={false}
                proOptions={{ hideAttribution: true }}
                onNodeClick={(_event, node) => navigate(`/projects/${projectId}/nodes/${node.id}`)}
              >
                <Background gap={18} color="#e2e8f0" />
                <Controls showInteractive={false} />
              </ReactFlow>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Nodes</h2>
            </div>
            <div className="node-list">
              {workflow.nodes.map((def) => {
                const node = nodes[def.id];
                const nodeQuestions = project.data.questions?.[def.id] ?? [];
                const openQuestion = nodeQuestions.find((question) => question.status === 'open');
                const preview = openQuestion
                  ? openQuestion.question.length > 160
                    ? `${openQuestion.question.slice(0, 160)}…`
                    : openQuestion.question
                  : null;
                return (
                  <Link
                    key={def.id}
                    className="node-list-row"
                    to={`/projects/${projectId}/nodes/${def.id}`}
                  >
                    <div className="node-list-main">
                      <div className="node-list-title">{def.title}</div>
                      <div className="muted small">
                        <PassMethodLabel method={def.pass_method} /> · Runs on{' '}
                        <code>{def.worker ?? 'local'}</code>
                      </div>
                      {preview && (
                        <div className="question-preview">
                          Waiting for your answer: {preview}
                        </div>
                      )}
                      {!preview && nodeQuestions.length > 0 && (
                        <div className="muted small">
                          {nodeQuestions.length} agent question{nodeQuestions.length === 1 ? '' : 's'}
                        </div>
                      )}
                    </div>
                    <NodeStatusBadge
                      node={{
                        status: node?.status ?? 'not_run',
                        round: node?.round ?? 0,
                        phase: node?.phase ?? null,
                      }}
                    />
                  </Link>
                );
              })}
            </div>
          </div>
        </div>

        <aside className="card activity-card">
          <div className="card-head">
            <h2>Activity</h2>
          </div>
          {sortedEvents.length === 0 ? (
            <p className="muted small">No events yet.</p>
          ) : (
            <ol className="activity-list">
              {sortedEvents.map((event) => (
                <li key={event.seq}>
                  <div>
                    {eventLabel(
                      event as { type: string; nodeId?: string; data?: Record<string, unknown> },
                      nodeTitles,
                    )}
                  </div>
                  <div className="muted small">{relativeTime(event.at)}</div>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>
    </div>
  );
}
