import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { useProjects, useTemplates } from '../hooks';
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
  const templates = useTemplates();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const templateList = templates.data ?? [];
  const effectiveTemplateId =
    templateId || templateList.find((t) => t.id === 'requirements-development')?.id || templateList[0]?.id || '';

  const createProject = useMutation({
    mutationFn: () =>
      api<ProjectResponse>('/api/projects', {
        method: 'POST',
        body: { name, templateId: effectiveTemplateId },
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
    setTemplateId(effectiveTemplateId);
    setShowCreate(true);
  };

  return (
    <div>
      <PageHeader
        title="Projects"
        subtitle="Each project is one fixed workflow instance with a single local owner. No Run layer, no artifact versions."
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
          <p>
            A project copies a workflow template into its own <code>progress/workflow.yaml</code>. Changes to
            the template later do not affect existing projects.
          </p>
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
                disabled={!name.trim() || !effectiveTemplateId || createProject.isPending}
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
          <Field
            label="Workflow template"
            hint="The template definition is copied into the project and becomes read-only."
          >
            <select
              value={effectiveTemplateId}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              {templateList.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name} (rev {template.revision})
                </option>
              ))}
            </select>
          </Field>
          {templates.error && <ErrorBanner message={errorMessage(templates.error)} />}
          <p className="muted small">
            Creating a project copies the template's initial input documents into the new project's
            workspace at their declared paths. It does not start the project; click Start on the project
            page when you are ready.
          </p>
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
            Template: {project.template.name} · rev {project.template.revision} · Owner {project.owner.display_name}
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
