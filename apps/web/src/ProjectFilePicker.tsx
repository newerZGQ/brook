import { useEffect, useState } from 'react';
import { api, errorMessage } from './api';
import { useDirectory, useProjects } from './hooks';
import { ErrorBanner, Field, Loading, Modal } from './components';
import type { FileReadResult } from './types';

export interface PickedProjectFile {
  projectId: string;
  projectName: string;
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function ProjectFilePicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (file: PickedProjectFile) => void;
}) {
  const projects = useProjects();
  const projectList = projects.data ?? [];
  const [projectId, setProjectId] = useState('');
  const [dir, setDir] = useState('');
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (projectId || projectList.length === 0) return;
    setProjectId(projectList[0]!.id);
  }, [projectId, projectList]);

  const directory = useDirectory(projectId, dir);
  const entries = (directory.data?.entries ?? []).filter(
    (entry) => !(entry.type === 'directory' && entry.path === 'records'),
  );

  const openDir = (path: string) => {
    setDir(path);
    setError(null);
  };

  const pick = async (path: string) => {
    const project = projectList.find((entry) => entry.id === projectId);
    if (!project) return;
    setLoadingPath(path);
    setError(null);
    try {
      const read = await api<FileReadResult>(
        `/api/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(path)}`,
      );
      if (read.tooLarge) {
        throw new Error('This file is too large to use as an initial input.');
      }
      let content: string;
      let encoding: 'utf8' | 'base64' = 'utf8';
      if (read.binary) {
        const response = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/files/download?path=${encodeURIComponent(path)}`,
        );
        if (!response.ok) {
          throw new Error(`Could not read ${path} (status ${response.status}).`);
        }
        content = arrayBufferToBase64(await response.arrayBuffer());
        encoding = 'base64';
      } else {
        content = read.content ?? '';
      }
      onPick({
        projectId,
        projectName: project.name,
        path,
        content,
        encoding,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingPath(null);
    }
  };

  const parentDir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
  const loading =
    projects.isLoading || (!!projectId && directory.isLoading);
  const loadError = projects.error
    ? errorMessage(projects.error)
    : directory.error
      ? errorMessage(directory.error)
      : null;

  return (
    <Modal
      wide
      title="Choose an existing file"
      onClose={onClose}
      footer={
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
      }
    >
      <ErrorBanner message={error ?? loadError} />
      {projects.isLoading ? (
        <Loading label="Loading projects…" />
      ) : projectList.length === 0 ? (
        <p className="muted small">
          No projects with workspace files are available yet.
        </p>
      ) : (
        <>
          <Field label="Project">
            <select
              value={projectId}
              onChange={(event) => {
                setProjectId(event.target.value);
                setDir('');
                setError(null);
              }}
            >
              {projectList.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="file-picker-nav">
            <button
              type="button"
              className="button small"
              disabled={!dir}
              onClick={() => openDir(parentDir)}
            >
              Up
            </button>
            <code>{dir || '/'}</code>
          </div>
          {loading ? (
            <Loading label="Loading files…" />
          ) : entries.length === 0 ? (
            <p className="muted small">This folder is empty.</p>
          ) : (
            <div className="file-picker-list">
              {entries.map((entry) =>
                entry.type === 'directory' ? (
                  <button
                    key={entry.path}
                    type="button"
                    className="file-picker-entry"
                    onClick={() => openDir(entry.path)}
                  >
                    <span aria-hidden="true">📁</span> {entry.name}
                  </button>
                ) : (
                  <button
                    key={entry.path}
                    type="button"
                    className="file-picker-entry"
                    disabled={loadingPath !== null}
                    onClick={() => void pick(entry.path)}
                  >
                    <span aria-hidden="true">📄</span>{' '}
                    {loadingPath === entry.path ? 'Reading…' : entry.name}
                  </button>
                ),
              )}
            </div>
          )}
          <p className="muted small">
            The selected file's content is copied into the template. Later changes to the project
            file do not update the template.
          </p>
        </>
      )}
    </Modal>
  );
}
