import { useMemo, useState } from 'react';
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
import { formatAgentStatus, type AgentState } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { gateAgentsForSegment, gateQuotaSummary } from '../gate-quota';
import { useEvents, useMediaQuery, useProject } from '../hooks';
import { flowGraphColors, useResolvedTheme } from '../shell/theme';
import {
  ErrorBanner,
  formatDateTime,
  GateBadge,
  InfoBanner,
  Loading,
  Modal,
  AgentStatusBadge,
  PageHeader,
  PassMethodLabel,
  ProjectStatusBadge,
  relativeTime,
} from '../components';
import type { ProjectResponse } from '../types';
import { variantBaseStatusFor } from '../types';
import { SaveVariantButton, VariantDiffPanel } from '../variant-summary';

interface FlowNodeData {
  title: string;
  status: AgentState['status'];
  round: number;
  phase: AgentState['phase'] | null;
  passMethod: ProjectResponse['workflow']['agents'][number]['pass_method'];
  questionPreview: string | null;
  gate?: AgentState['gate'];
}

function WorkflowNode({ data }: NodeProps<FlowNodeData>) {
  const gateRole = data.gate?.role ?? null;
  const gateClass = gateRole
    ? ` flow-gate-${gateRole}`
    : data.phase === 'awaiting_gate'
      ? ' flow-gate-awaiting'
      : '';
  return (
    <div className={`flow-agent flow-${data.status}${gateClass}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-agent-title">{data.title}</div>
      <div className="flow-agent-meta">{formatAgentStatus(data)}</div>
      <GateBadge agent={{ status: data.status, phase: data.phase, gate: data.gate }} />
      {data.questionPreview && (
        <div className="flow-agent-question" title={data.questionPreview}>
          Q: {data.questionPreview}
        </div>
      )}
      <div className="flow-agent-pass">
        <PassMethodLabel method={data.passMethod} />
      </div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { workflow: WorkflowNode };

function layoutWorkflow(
  project: ProjectResponse,
  vertical: boolean,
): Record<string, { x: number; y: number }> {
  const ids = project.workflow.agents.map((n) => n.id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < project.workflow.agents.length; i += 1) {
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
      positions[id] = vertical
        ? { x: index * 200, y: l * 110 }
        : { x: l * 250, y: index * 130 };
    });
  }
  return positions;
}

export function eventLabel(
  event: { type: string; agentId?: string; data?: Record<string, unknown> },
  agentTitles: Map<string, string>,
  segmentNames: Map<string, string>,
): string {
  const agentName = event.agentId ? agentTitles.get(event.agentId) ?? event.agentId : undefined;
  const agent = agentName ? ` · ${agentName}` : '';
  const segment =
    typeof event.data?.segment === 'string'
      ? segmentNames.get(event.data.segment) ?? event.data.segment
      : undefined;
  const iteration =
    typeof event.data?.iteration === 'number'
      ? ` · ${event.data.iteration}/${String(event.data.count ?? '?')}`
      : '';
  const loop = segment ? ` · ${segment}${iteration}` : '';
  switch (event.type) {
    case 'project.created':
      return 'Project created';
    case 'project.started':
      return 'Project started';
    case 'project.paused':
      return 'Project paused';
    case 'project.resumed':
      return 'Project resumed';
    case 'agent.started':
      return `Agent started${agent}`;
    case 'agent.paused':
      return `Agent paused${agent}`;
    case 'agent.resumed':
      return `Agent resumed${agent}`;
    case 'agent.phase_changed':
      return `Phase changed${agent}`;
    case 'agent.ai.attempt_started':
      return `Automation run started${agent}`;
    case 'agent.ai.attempt_finished':
      return `Automation run finished${agent}`;
    case 'agent.ai.attempt_aborted_by_owner':
      return `Automation run stopped by owner${agent}`;
    case 'agent.ai.question_asked':
      return `Agent question asked${agent}`;
    case 'agent.ai.question_answered':
      return `Agent question answered${agent}`;
    case 'agent.ai.question_closed':
      return `Agent question closed${agent}`;
    case 'agent.owner_request.created':
      return `Owner action requested${agent}`;
    case 'agent.owner_request.resolved':
      return `Owner action resolved${agent}`;
    case 'agent.owner_request.closed':
      return `Owner action closed${agent}`;
    case 'agent.passed':
      return `Agent passed${agent}`;
    case 'agent.failed':
      return `Agent failed${agent}`;
    case 'agent.retried':
      return `Agent retried${agent}`;
    case 'agent.gate.requested':
      return `Gate consultation requested${agent}`;
    case 'agent.gate.returned': {
      const target =
        typeof event.data?.target === 'string'
          ? agentTitles.get(event.data.target) ?? event.data.target
          : '?';
      const returns =
        typeof event.data?.returns === 'number' ? event.data.returns : '?';
      const maxReturns =
        typeof event.data?.max_returns === 'number' ? event.data.max_returns : '?';
      return `Returned upstream${agent} → ${target} · ${returns}/${maxReturns}`;
    }
    case 'agent.gate.proceeded':
      return `Gate released${agent} (${String(event.data?.by ?? 'coordinator')})`;
    case 'agent.gate.blocked':
      return `Gate blocked${agent} · ${String(event.data?.blocked_reason ?? 'waiting for owner')}`;
    case 'coordinator.started':
      return `Coordinator started${agent}`;
    case 'coordinator.decided':
      return `Coordinator decided${agent}`;
    case 'coordinator.failed':
      return `Coordinator failed${agent}`;
    case 'loop.iteration.started':
      return `Loop iteration started${loop}`;
    case 'loop.iteration.completed':
      return `Loop iteration completed${loop}`;
    case 'loop.passed':
      return `Loop passed${loop}`;
    case 'loop.stopped':
      return `Loop stopped${loop}`;
    case 'review.approved':
      return `Approved${agent}`;
    case 'review.rejected':
      return `Rejected${agent}`;
    case 'comment.added':
      return `Comment added${agent}`;
    case 'comment.resolved':
      return `Comment resolved${agent}`;
    default:
      return `${event.type}${agent}`;
  }
}

function loopStatusLabel(status: string, failureReason: string | null): string {
  if (status === 'failed' && failureReason === 'loop_stopped') return 'Stopped by owner';
  switch (status) {
    case 'not_run':
      return 'Not started';
    case 'running':
      return 'Running';
    case 'passed':
      return 'Passed';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}

export function ProjectPage() {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const project = useProject(projectId);
  const events = useEvents(projectId);
  const narrowLayout = useMediaQuery('(max-width: 760px)');
  const resolvedTheme = useResolvedTheme();
  const graphColors = useMemo(() => flowGraphColors(resolvedTheme), [resolvedTheme]);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refreshProject = () => {
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['events', projectId] });
  };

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

  const stopLoop = useMutation({
    mutationFn: (segment: string) => {
      if (!project.data) throw new Error('project not loaded');
      return api<ProjectResponse>(
        `/api/projects/${projectId}/loops/${encodeURIComponent(segment)}/stop`,
        {
          method: 'POST',
          ifMatch: project.data.project.revision,
          body: {},
        },
      );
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

  const pauseProject = useMutation({
    mutationFn: () => {
      if (!project.data) throw new Error('project not loaded');
      return api<ProjectResponse>(`/api/projects/${projectId}/pause`, {
        method: 'POST',
        ifMatch: project.data.project.revision,
        body: {},
      });
    },
    onSuccess: refreshProject,
    onError: refreshProject,
  });

  const resumeProject = useMutation({
    mutationFn: () => {
      if (!project.data) throw new Error('project not loaded');
      return api<ProjectResponse>(`/api/projects/${projectId}/resume`, {
        method: 'POST',
        ifMatch: project.data.project.revision,
        body: {},
      });
    },
    onSuccess: refreshProject,
    onError: refreshProject,
  });

  const gateAction = useMutation({
    mutationFn: (input: {
      agentId: string;
      action: 'accept-gate' | 'reopen-gate' | 'stop-gate';
      revision: number;
    }) =>
      api<ProjectResponse>(
        `/api/projects/${projectId}/agents/${encodeURIComponent(input.agentId)}/${input.action}`,
        { method: 'POST', ifMatch: input.revision, body: {} },
      ),
    onSuccess: refreshProject,
    onError: refreshProject,
  });

  const deleteProject = useMutation({
    mutationFn: () => {
      if (!project.data) throw new Error('project not loaded');
      return api<{ deleted: boolean; projectId: string }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        { method: 'DELETE', body: { confirm: true } },
      );
    },
    onSuccess: () => {
      setConfirmDelete(false);
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['conversation'] });
      navigate('/projects');
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });

  const flow = useMemo(() => {
    if (!project.data) return { nodes: [] as Node<FlowNodeData>[], edges: [] as Edge[] };
    const positions = layoutWorkflow(project.data, narrowLayout);
    const nodes: Node<FlowNodeData>[] = project.data.workflow.agents.map((def) => {
      const state = project.data!.agents[def.id];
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
          ...(state?.gate ? { gate: state.gate } : {}),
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
      style: { stroke: graphColors.edge, strokeWidth: 1.5 },
    }));
    return { nodes, edges };
  }, [narrowLayout, project.data, graphColors]);

  if (project.isLoading) return <Loading label="Loading project…" />;
  if (project.error) return <ErrorBanner message={errorMessage(project.error)} />;
  if (!project.data) return null;
  const { project: meta, agents: agentStates, workflow, loops, status, corrupt } = project.data;
  const agentTitles = new Map(workflow.agents.map((agent) => [agent.id, agent.title]));
  const segmentNames = new Map(
    meta.source.segments.map((segment) => [segment.key, segment.workflow.name]),
  );
  const loopingSegments = loops.filter((loop) => loop.count > 1);
  const gateSegments = loops
    .map((loop) => {
      const coordinator = workflow.coordinators.find(
        (item) => item.segment === loop.segment,
      );
      return coordinator?.gate?.enabled === true
        ? { segment: loop.segment, coordinator, loop }
        : null;
    })
    .filter(
      (
        item,
      ): item is {
        segment: string;
        coordinator: ProjectResponse['workflow']['coordinators'][number];
        loop: ProjectResponse['loops'][number];
      } => item !== null,
    );
  const canStart =
    !meta.started_at && !corrupt && Object.values(agentStates).every((n) => n.status === 'not_run');
  const paused = Boolean(meta.paused_at);
  const finished = status === 'passed' || status === 'failed';
  const canPause = Boolean(meta.started_at) && !paused && !finished;

  const sortedEvents = [...(events.data ?? [])].sort((a, b) => b.seq - a.seq).slice(0, 20);
  const seg0 = meta.source.segments[0];
  const variant = seg0?.variant;
  const variantBaseStatus = variantBaseStatusFor(project.data.variant_base_status, meta.id)?.[0];

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/projects">← Projects</Link>}
        title={meta.name}
        subtitle={
          meta.source.blueprint
            ? <>Blueprint: {meta.source.blueprint.name}</>
            : variant && seg0
              ? (
                <>
                  Temporary variant (based on {seg0.workflow.name} r{seg0.workflow.revision})
                  {variantBaseStatus?.outdated
                    ? ` · base updated to r${variantBaseStatus.current_revision}`
                    : ''}
                </>
              )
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
            {canPause && (
              <button
                type="button"
                className="button"
                disabled={pauseProject.isPending || corrupt}
                onClick={() => pauseProject.mutate()}
              >
                {pauseProject.isPending ? 'Pausing…' : 'Pause project'}
              </button>
            )}
            {paused && (
              <button
                type="button"
                className="button primary"
                disabled={resumeProject.isPending}
                onClick={() => resumeProject.mutate()}
              >
                {resumeProject.isPending ? 'Resuming…' : 'Resume project'}
              </button>
            )}
            <button
              type="button"
              className="button danger"
              onClick={() => setConfirmDelete(true)}
            >
              Delete project
            </button>
          </>
        }
      />
      {variant && seg0 && (
        <div className="variant-section">
          <VariantDiffPanel
            diff={variant.diff}
            validation={variant.validation}
            gateAffected={variant.gate_affected}
          />
          <SaveVariantButton
            conversationId={variant.conversation_id}
            variantId={variant.id}
            baseRef={{ name: seg0.workflow.name, revision: seg0.workflow.revision }}
          />
        </div>
      )}
      {(meta.source.blueprint || meta.source.segments.length > 1) && (
        <div className="muted small" style={{ marginBottom: 12 }}>
          Sources:{' '}
          {meta.source.segments
            .map(
              (segment) =>
                `${segment.workflow.name} (rev ${segment.workflow.revision})`,
            )
            .join(' · ')}
        </div>
      )}
      <ErrorBanner message={start.error ? errorMessage(start.error) : null} />
      <ErrorBanner message={stopLoop.error ? errorMessage(stopLoop.error) : null} />
      <ErrorBanner message={pauseProject.error ? errorMessage(pauseProject.error) : null} />
      <ErrorBanner message={resumeProject.error ? errorMessage(resumeProject.error) : null} />
      <ErrorBanner message={gateAction.error ? errorMessage(gateAction.error) : null} />
      <ErrorBanner message={deleteProject.error ? errorMessage(deleteProject.error) : null} />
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
      {paused && (
        <InfoBanner>
          Project paused {meta.paused_at ? formatDateTime(meta.paused_at) : ''}. Running agents were
          interrupted and continue from where they stopped when you resume the project.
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
            {Object.values(agentStates).filter((n) => n.status === 'running').length} running ·{' '}
            {Object.values(agentStates).filter((n) => n.status === 'paused').length} paused ·{' '}
            {Object.values(agentStates).filter((n) => n.status === 'failed').length} failed
          </span>
        </div>
      </div>

      {confirmDelete && (
        <Modal
          title="Delete project permanently?"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={deleteProject.isPending}
                onClick={() => deleteProject.mutate()}
              >
                {deleteProject.isPending ? 'Deleting…' : 'Delete permanently'}
              </button>
            </>
          }
        >
          <p>
            Deleting <strong>{meta.name}</strong> stops every running agent and permanently removes
            the project directory: its workflow copy, progress, records, artifacts, inputs and
            workspace files. Conversation links to this project are cleaned up too.
          </p>
          <p className="muted small">
            This cannot be undone. A Git worktree created for the project, if any, is removed while
            its branch and commits stay in the repository.
          </p>
        </Modal>
      )}

      {loopingSegments.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Workflow loops</h2>
            <span className="muted small">
              All agents rerun each iteration. Handoffs release after the final iteration passes.
            </span>
          </div>
          <div className="loop-list">
            {loopingSegments.map((loop) => {
              const name = segmentNames.get(loop.segment) ?? loop.segment;
              const label =
                meta.source.segments.length > 1 ? `${name} (${loop.segment})` : name;
              const budget: string[] = [];
              if (loop.budget?.max_calls !== undefined) {
                budget.push(`${loop.coordinator_calls} / ${loop.budget.max_calls} calls`);
              }
              if (loop.budget?.max_tokens !== undefined) {
                budget.push(`${loop.coordinator_tokens} / ${loop.budget.max_tokens} tokens`);
              }
              return (
                <div className="loop-row" key={loop.segment}>
                  <div className="agent-list-main">
                    <div className="agent-list-title">{label}</div>
                    <div className="muted small">
                      {loop.status === 'not_run'
                        ? 'Not started'
                        : `Iteration ${loop.iteration} of ${loop.count}`}{' '}
                      · {loopStatusLabel(loop.status, loop.failure_reason)}
                    </div>
                    {budget.length > 0 && (
                      <div className="muted small">Coordinator {budget.join(' · ')}</div>
                    )}
                  </div>
                  {loop.status === 'running' && (
                    <button
                      type="button"
                      className="button danger small"
                      disabled={stopLoop.isPending}
                      onClick={() => stopLoop.mutate(loop.segment)}
                    >
                      {stopLoop.isPending ? 'Stopping…' : 'Stop loop'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {gateSegments.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Coordinator gate</h2>
            <span className="muted small">
              Automated agents ask the coordinator before they pass. The coordinator may send an
              upstream agent back; each agent that triggers a return has its own return limit,
              after which the owner decides.
            </span>
          </div>
          <div className="loop-list">
            {gateSegments.map(({ segment, coordinator, loop }) => {
              // Only agents that can actually enter the gate (ai_ready with an
              // automated worker, same as state-machine.ts) carry a quota.
              const gatedAgents = gateAgentsForSegment(workflow.agents, segment);
              const blockedAgents = workflow.agents.filter((def) => {
                if ((def.source_segment ?? 'main') !== segment) return false;
                const state = agentStates[def.id];
                return state?.phase === 'awaiting_gate' && Boolean(state.gate?.blocked_reason);
              });
              return (
                <div className="loop-row" key={segment}>
                  <div className="agent-list-main">
                    <div className="agent-list-title">
                      {segmentNames.get(segment) ?? segment}
                    </div>
                    <div className="muted small">
                      {gatedAgents.length > 0 && (
                        <>
                          Returns {gateQuotaSummary(loop, coordinator, gatedAgents)} ·{' '}
                        </>
                      )}
                      Consultations {loop?.gate_consultations ?? 0}
                    </div>
                    {blockedAgents.map((def) => {
                      const state = agentStates[def.id];
                      return (
                        <div className="gate-blocked-row" key={def.id}>
                          <GateBadge
                            agent={{
                              status: state.status,
                              phase: state.phase ?? null,
                              gate: state.gate,
                            }}
                          />
                          <div className="gate-actions">
                            <button
                              type="button"
                              className="button primary small"
                              disabled={gateAction.isPending}
                              onClick={() =>
                                gateAction.mutate({
                                  agentId: def.id,
                                  action: 'accept-gate',
                                  revision: state.revision,
                                })
                              }
                            >
                              Accept &amp; continue
                            </button>
                            <button
                              type="button"
                              className="button small"
                              disabled={gateAction.isPending}
                              onClick={() =>
                                gateAction.mutate({
                                  agentId: def.id,
                                  action: 'reopen-gate',
                                  revision: state.revision,
                                })
                              }
                            >
                              Give one more return
                            </button>
                            <button
                              type="button"
                              className="button danger small"
                              disabled={gateAction.isPending}
                              onClick={() =>
                                gateAction.mutate({
                                  agentId: def.id,
                                  action: 'stop-gate',
                                  revision: state.revision,
                                })
                              }
                            >
                              Stop
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="project-grid">
        <div>
          <div className="card graph-card">
            <div className="card-head">
              <h2>Workflow</h2>
              <span className="muted small">Solid: workflow transitions</span>
            </div>
            <div className="flow-canvas">
              <ReactFlow
                key={narrowLayout ? 'narrow' : 'wide'}
                nodes={flow.nodes}
                edges={flow.edges}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={{ padding: 0.08 }}
                minZoom={0.15}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                panOnDrag
                zoomOnDoubleClick={false}
                proOptions={{ hideAttribution: true }}
                onNodeClick={(_event, node) => navigate(`/projects/${projectId}/agents/${node.id}`)}
              >
                <Background gap={18} color={graphColors.background} />
                <Controls showInteractive={false} />
              </ReactFlow>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Agents</h2>
            </div>
            <div className="agent-list">
              {workflow.agents.map((def) => {
                const agent = agentStates[def.id];
                const agentQuestions = project.data.questions?.[def.id] ?? [];
                const openQuestion = agentQuestions.find((question) => question.status === 'open');
                const preview = openQuestion
                  ? openQuestion.question.length > 160
                    ? `${openQuestion.question.slice(0, 160)}…`
                    : openQuestion.question
                  : null;
                return (
                  <Link
                    key={def.id}
                    className="agent-list-row"
                    to={`/projects/${projectId}/agents/${def.id}`}
                  >
                    <div className="agent-list-main">
                      <div className="agent-list-title">{def.title}</div>
                      <div className="muted small">
                        <PassMethodLabel method={def.pass_method} /> · Runs on{' '}
                        <code>{def.worker ?? 'local'}</code>
                      </div>
                      {preview && (
                        <div className="question-preview">
                          Waiting for your answer: {preview}
                        </div>
                      )}
                      {!preview && agentQuestions.length > 0 && (
                        <div className="muted small">
                          {agentQuestions.length} agent question{agentQuestions.length === 1 ? '' : 's'}
                        </div>
                      )}
                    </div>
                    <AgentStatusBadge
                      agent={{
                        status: agent?.status ?? 'not_run',
                        round: agent?.round ?? 0,
                        phase: agent?.phase ?? null,
                        ...(agent?.gate ? { gate: agent.gate } : {}),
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
                      event as { type: string; agentId?: string; data?: Record<string, unknown> },
                      agentTitles,
                      segmentNames,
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
