import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { useBlueprints, useProjects, useWorkflows } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  formatDateTime,
  Loading,
  Modal,
  NodeStatusBadge,
  PageHeader,
  ProjectStatusBadge,
  relativeTime,
} from '../components';
import type { ProjectResponse, ProjectSummary } from '../types';

export function ProjectsPage() {
  const projects = useProjects();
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
      <ErrorBanner message={projects.error ? errorMessage(projects.error) : null} />
      {projects.isLoading ? (
        <Loading label="Loading projects…" />
      ) : (projects.data ?? []).length === 0 ? (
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
          {(projects.data ?? []).map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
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
          <Field label="Start from">
            <div className="button-row">
              <label className="checkbox">
                <input
                  type="radio"
                  checked={sourceKind === 'blueprint'}
                  disabled={blueprintList.length === 0}
                  onChange={() => setSourceKind('blueprint')}
                />
                Blueprint
              </label>
              <label className="checkbox">
                <input
                  type="radio"
                  checked={sourceKind === 'workflow'}
                  disabled={workflowList.length === 0}
                  onChange={() => setSourceKind('workflow')}
                />
                Single workflow
              </label>
            </div>
          </Field>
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
              hint="Copied into the project with its initial inputs. The project is not started automatically."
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

function ProjectCard({ project }: { project: ProjectSummary }) {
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
        </div>
        <ProjectStatusBadge status={project.status} />
      </div>
      {project.corrupt && (
        <div className="banner error">
          Workflow digest mismatch: this project is read-only until the copied workflow is restored.
        </div>
      )}
      <div className="project-meta">
        <span>Created {formatDateTime(project.createdAt)}</span>
        <span>
          {project.startedAt ? `Started ${relativeTime(project.startedAt)}` : 'Not started yet'}
        </span>
        <span>
          {project.runningNodes.length} running · {project.failedNodes.length} failed
        </span>
      </div>
      <div className="node-chip-row">
        {project.nodes.map((node) => (
          <Link
            key={node.id}
            to={`/projects/${project.id}/nodes/${node.id}`}
            className="node-chip"
            title={`Open ${node.title}`}
          >
            <span className="node-chip-title">{node.title}</span>
            <NodeStatusBadge node={{ status: node.status, round: node.round, phase: node.phase }} />
          </Link>
        ))}
      </div>
      <div className="project-card-actions">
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
