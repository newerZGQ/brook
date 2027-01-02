import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { useBlueprints, useProjectsResponse, useWorkflows } from '../hooks';
import {
  ChoiceGroup,
  ChoiceOption,
  EmptyState,
  ErrorBanner,
  Field,
  formatDateTime,
  Loading,
  Modal,
  PageHeader,
  ProjectStatusBadge,
  relativeTime,
} from '../components';
import type { ProjectResponse, ProjectSummary } from '../types';
import { variantBaseStatusFor } from '../types';

export function ProjectsPage() {
  const projectsResponse = useProjectsResponse();
  const projects = projectsResponse.data?.projects ?? [];
  const workflows = useWorkflows();
  const blueprints = useBlueprints();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [sourceKind, setSourceKind] = useState<'blueprint' | 'workflow'>('workflow');
  const [blueprintId, setBlueprintId] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const workflowList = workflows.data ?? [];
  const blueprintList = blueprints.data ?? [];
  const effectiveBlueprintId = blueprintId || blueprintList[0]?.id || '';
  const effectiveWorkflowId =
    workflowId || workflowList.find((t) => t.id === 'requirements-development')?.id || workflowList[0]?.id || '';

  const createProject = useMutation({
    mutationFn: () =>
      api<ProjectResponse>('/api/projects', {
        method: 'POST',
        body:
          sourceKind === 'blueprint'
            ? { name, blueprintId: effectiveBlueprintId }
            : { name, workflowId: effectiveWorkflowId },
      }),
    onSuccess: (project) => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      setShowCreate(false);
      navigate(`/projects/${project.project.id}`);
    },
    onError: (err) => setFormError(errorMessage(err)),
  });

  const openCreate = () => {
    setFormError(null);
    setName('');
    setSourceKind(blueprintList.length > 0 ? 'blueprint' : 'workflow');
    setBlueprintId(effectiveBlueprintId);
    setWorkflowId(effectiveWorkflowId);
    setShowCreate(true);
  };

  return (
    <div>
      <PageHeader
        title="Projects"
        subtitle="Each project runs one workflow."
        actions={
          <button type="button" className="button primary" onClick={openCreate}>
            New project
          </button>
        }
      />
      <ErrorBanner message={projectsResponse.error ? errorMessage(projectsResponse.error) : null} />
      {projectsResponse.isLoading ? (
        <Loading label="Loading projects…" />
      ) : projects.length === 0 ? (
        <EmptyState
          title="No projects yet"
          action={
            <button type="button" className="button primary" onClick={openCreate}>
              Create the first project
            </button>
          }
        >
          <p>Create a project from a workflow to get started.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {projects.map((project) => {
            const status = variantBaseStatusFor(
              projectsResponse.data?.variant_base_status,
              project.id,
            )?.[0];
            return (
              <ProjectCard
                key={project.id}
                project={project}
                variantOutdated={status?.outdated}
                variantCurrentRevision={status?.current_revision ?? null}
              />
            );
          })}
        </div>
      )}

      {showCreate && (
        <Modal
          title="New project"
          onClose={() => setShowCreate(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={
                  !name.trim() ||
                  (sourceKind === 'blueprint' ? !effectiveBlueprintId : !effectiveWorkflowId) ||
                  createProject.isPending
                }
                onClick={() => {
                  setFormError(null);
                  createProject.mutate();
                }}
              >
                {createProject.isPending ? 'Creating…' : 'Create project'}
              </button>
            </>
          }
        >
          <ErrorBanner message={formError} />
          <Field label="Project name" hint="Shown in the project list and generated records.">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Payments PRD"
              autoFocus
            />
          </Field>
          <ChoiceGroup label="Start from">
            <ChoiceOption
              name="project-source"
              checked={sourceKind === 'blueprint'}
              disabled={blueprintList.length === 0}
              onChange={() => setSourceKind('blueprint')}
            >
              Blueprint
            </ChoiceOption>
            <ChoiceOption
              name="project-source"
              checked={sourceKind === 'workflow'}
              disabled={workflowList.length === 0}
              onChange={() => setSourceKind('workflow')}
            >
              Single workflow
            </ChoiceOption>
          </ChoiceGroup>
          {sourceKind === 'blueprint' ? (
            <Field
              label="Blueprint"
              hint="The blueprint's workflows and connections are copied into the project. The project is not started automatically."
            >
              <select
                value={effectiveBlueprintId}
                onChange={(event) => setBlueprintId(event.target.value)}
              >
                {blueprintList.map((blueprint) => (
                  <option key={blueprint.id} value={blueprint.id}>
                    {blueprint.name}
                    {blueprint.validation.valid ? '' : ' (invalid)'}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field
              label="Workflow"
              hint="Copied into the project. The project is not started automatically."
            >
              <select
                value={effectiveWorkflowId}
                onChange={(event) => setWorkflowId(event.target.value)}
              >
                {workflowList.map((workflow) => (
                  <option key={workflow.id} value={workflow.id}>
                    {workflow.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {sourceKind === 'blueprint' && blueprints.error && (
            <ErrorBanner message={errorMessage(blueprints.error)} />
          )}
          {workflows.error && <ErrorBanner message={errorMessage(workflows.error)} />}
        </Modal>
      )}
    </div>
  );
}

function ProjectCard({
  project,
  variantOutdated,
  variantCurrentRevision,
}: {
  project: ProjectSummary;
  variantOutdated?: boolean;
  variantCurrentRevision?: number | null;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['project', project.id] });
  };
  const toggle = useMutation({
    mutationFn: () =>
      api<ProjectResponse>(
        `/api/projects/${encodeURIComponent(project.id)}/${project.pausedAt ? 'resume' : 'pause'}`,
        {
          method: 'POST',
          ifMatch: project.revision,
          body: {},
        },
      ),
    onSuccess: () => {
      setActionError(null);
      refresh();
    },
    onError: (err) => {
      setActionError(errorMessage(err));
      refresh();
    },
  });
  const finished = project.status === 'passed' || project.status === 'failed';
  const canToggle = Boolean(project.startedAt) && !finished;
  const paused = Boolean(project.pausedAt);
  return (
    <div className="card project-card">
      <div className="project-card-head">
        <div>
          <Link to={`/projects/${project.id}`} className="card-title">
            {project.name}
          </Link>
          <div className="muted small">
            {project.source.blueprint
              ? `Blueprint: ${project.source.blueprint.name}`
              : `Workflow: ${project.source.segments[0]?.workflow.name ?? 'Unknown'}`}
          </div>
          {project.source.segments[0]?.variant && (
            <span
              className="badge variant-badge"
              title={project.source.segments[0].variant.diff.summary}
            >
              Temporary variant
              {variantOutdated ? ` · base updated to r${variantCurrentRevision ?? '?'}` : ''}
            </span>
          )}
        </div>
        <ProjectStatusBadge status={project.status} />
      </div>
      {paused && (
        <div className="muted small">Paused {relativeTime(project.pausedAt)} · running agents are paused</div>
      )}
      {project.corrupt && (
        <div className="banner error">
          Workflow digest mismatch: this project is read-only until the copied workflow is restored.
        </div>
      )}
      <ErrorBanner message={actionError} />
      <div className="project-meta">
        <span>Created {formatDateTime(project.createdAt)}</span>
        <span>
          {project.startedAt ? `Started ${relativeTime(project.startedAt)}` : 'Not started yet'}
        </span>
        <span>
          {project.runningAgents.length} running · {project.failedAgents.length} failed
        </span>
      </div>
      <div className="project-card-actions">
        {canToggle && (
          <button
            type="button"
            className={`button small${paused ? ' primary' : ''}`}
            disabled={toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {toggle.isPending ? 'Working…' : paused ? 'Resume' : 'Pause'}
          </button>
        )}
        <Link className="button" to={`/projects/${project.id}`}>
          Open project
        </Link>
        <Link className="button ghost" to={`/projects/${project.id}/files`}>
          Files
        </Link>
      </div>
    </div>
  );
}
