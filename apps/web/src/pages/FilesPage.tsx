import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { api, errorMessage } from '../api';
import { useDirectory, useFileContent, useProject } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  formatDateTime,
  InfoBanner,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { FileReadResult, ProjectResponse } from '../types';

function dirnameOf(filePath: string): string {
  const index = filePath.lastIndexOf('/');
  return index === -1 ? '' : filePath.slice(0, index);
}

function parentOf(dir: string): string {
  return dirnameOf(dir);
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

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesPage() {
  const { projectId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const selectedPath = searchParams.get('path');
  const dir = (searchParams.get('dir') ?? (selectedPath ? dirnameOf(selectedPath) : '')).replace(/^\/+|\/+$/g, '');
  const directory = useDirectory(projectId, dir);
  const fileContent = useFileContent(projectId, selectedPath ?? '');
  const project = useProject(projectId);

  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [showNewFile, setShowNewFile] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [newContent, setNewContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const loadedPathRef = useRef<string | null>(null);

  const isRecord = !!selectedPath && (selectedPath === 'records' || selectedPath.startsWith('records/'));
  const lockedByNode = (() => {
    if (!project.data || !selectedPath) return null;
    for (const def of project.data.workflow.nodes) {
      if (!def.outputs.some((o) => o.path === selectedPath)) continue;
      const node = project.data.nodes[def.id];
      if (
        node?.status === 'running' &&
        (node.phase === 'ai_drafting' || node.phase === 'awaiting_answer')
      ) {
        return def.id;
      }
    }
    return null;
  })();
  const readOnly = isRecord || !!lockedByNode;

  const targetDir = dir.startsWith('inputs') || dir.startsWith('artifacts') ? dir : 'inputs';

  useEffect(() => {
    const data = fileContent.data;
    if (!data || data.path !== selectedPath) return;
    if (loadedPathRef.current !== selectedPath) {
      loadedPathRef.current = selectedPath;
      if (!data.binary && !data.tooLarge) {
        setDraft(data.content ?? '');
        setDirty(false);
      }
    }
  }, [fileContent.data, selectedPath]);

  const invalidateAll = (path?: string) => {
    void queryClient.invalidateQueries({ queryKey: ['files', projectId] });
    if (path) void queryClient.invalidateQueries({ queryKey: ['file-content', projectId, path] });
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['node', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const save = useMutation({
    mutationFn: () => {
      if (!selectedPath) throw new Error('no file selected');
      return api<{ ok: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/files/content`,
        { method: 'PUT', body: { path: selectedPath, content: draft } },
      );
    },
    onSuccess: () => {
      setDirty(false);
      setError(null);
      if (selectedPath) invalidateAll(selectedPath);
    },
    onError: (err) => {
      setError(errorMessage(err));
      if (selectedPath) {
        void queryClient.invalidateQueries({ queryKey: ['file-content', projectId, selectedPath] });
        void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      }
    },
  });

  const createFile = useMutation({
    mutationFn: (vars: { path: string; content: string }) =>
      api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/files`, {
        method: 'POST',
        body: { path: vars.path, content: vars.content },
      }),
    onSuccess: (_data, vars) => {
      setShowNewFile(false);
      setError(null);
      setDirty(false);
      loadedPathRef.current = null;
      const next = new URLSearchParams();
      next.set('path', vars.path);
      setSearchParams(next);
      invalidateAll(vars.path);
      void queryClient.invalidateQueries({ queryKey: ['files', projectId] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const base64 = arrayBufferToBase64(await file.arrayBuffer());
        const path = targetDir ? `${targetDir}/${file.name}` : file.name;
        await api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/files`, {
          method: 'POST',
          body: { path, content: base64, encoding: 'base64' },
        });
      }
    },
    onSuccess: () => {
      setError(null);
      setUploading(false);
      invalidateAll();
    },
    onError: (err) => {
      setUploading(false);
      setError(errorMessage(err));
    },
  });

  const openDialogFile = (path: string) => {
    const next = new URLSearchParams();
    if (dir) next.set('dir', dir);
    next.set('path', path);
    setSearchParams(next);
  };

  const openDirectory = (path: string) => {
    const next = new URLSearchParams();
    if (path) next.set('dir', path);
    setSearchParams(next);
  };

  const openNewFileModal = () => {
    setNewPath(`${targetDir}/untitled.md`);
    setNewContent('');
    setShowNewFile(true);
  };

  const reload = async () => {
    if (!selectedPath) return;
    setError(null);
    const result = await fileContent.refetch();
    const data = result.data as FileReadResult | undefined;
    if (data && !data.binary && !data.tooLarge) {
      setDraft(data.content ?? '');
      setDirty(false);
    }
  };

  const breadcrumbs: Array<{ label: string; path: string }> = [];
  if (dir) {
    const segments = dir.split('/');
    let acc = '';
    for (const segment of segments) {
      acc = acc ? `${acc}/${segment}` : segment;
      breadcrumbs.push({ label: segment, path: acc });
    }
  }

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to={`/projects/${projectId}`}>← Project</Link>}
        title="Files"
        subtitle="Workspace files are saved directly and have no version history. Review records are generated and read-only."
        actions={
          <>
            <Link className="button" to={`/projects/${projectId}`}>
              Project
            </Link>
            <Link className="button" to={`/projects/${projectId}/files?dir=inputs`}>
              Inputs
            </Link>
            <Link className="button" to={`/projects/${projectId}/files?dir=artifacts`}>
              Artifacts
            </Link>
            <Link className="button" to={`/projects/${projectId}/files?dir=records`}>
              Records
            </Link>
          </>
        }
      />
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      <InfoBanner>
        Editing and saving here writes straight to <code>workspace/</code>. Changing a file never passes, fails, or
        reopens a node, and there is no diff, rollback, or version history. Save backups yourself if needed.
      </InfoBanner>
      <div className="file-layout">
        <div className="card files-sidebar">
          <div className="card-head">
            <h2>Workspace</h2>
            <span className="muted small">lazy-loaded</span>
          </div>
          <div className="file-breadcrumb">
            <button type="button" className="link-button" onClick={() => openDirectory('')}>
              workspace
            </button>
            {breadcrumbs.map((crumb) => (
              <span key={crumb.path}>
                {' / '}
                <button type="button" className="link-button" onClick={() => openDirectory(crumb.path)}>
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>
          <div className="file-toolbar">
            {dir && (
              <button type="button" className="button small" onClick={() => openDirectory(parentOf(dir))}>
                ↑ Up
              </button>
            )}
            <button type="button" className="button small" onClick={openNewFileModal}>
              New text file
            </button>
            <button
              type="button"
              className="button small"
              disabled={uploading}
              onClick={() => uploadRef.current?.click()}
            >
              {uploading ? 'Uploading…' : 'Upload'}
            </button>
            <input
              ref={uploadRef}
              type="file"
              multiple
              hidden
              onChange={async (event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length === 0) return;
                setUploading(true);
                upload.mutate(files);
              }}
            />
          </div>
          <p className="muted small">
            Uploads go to <code>{targetDir}/</code>.
          </p>
          {directory.isLoading ? (
            <Loading label="Loading directory…" />
          ) : directory.error ? (
            <ErrorBanner message={errorMessage(directory.error)} />
          ) : (
            <ul className="file-list">
              {(directory.data?.entries ?? []).length === 0 && (
                <li className="muted small">This directory is empty.</li>
              )}
              {(directory.data?.entries ?? []).map((entry) =>
                entry.type === 'directory' ? (
                  <li key={entry.path}>
                    <button type="button" className="file-row" onClick={() => openDirectory(entry.path)}>
                      <span className="file-icon">▸</span>
                      <span className="file-name">{entry.name}/</span>
                    </button>
                  </li>
                ) : (
                  <li key={entry.path}>
                    <button
                      type="button"
                      className={`file-row ${selectedPath === entry.path ? 'selected' : ''}`}
                      onClick={() => openDialogFile(entry.path)}
                    >
                      <span className="file-icon">·</span>
                      <span className="file-name">{entry.name}</span>
                      <span className="muted small file-size">{formatBytes(entry.size)}</span>
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>

        <div className="card file-editor-card">
          {!selectedPath ? (
            <EmptyState title="No file selected">
              <p>Select a text file in the workspace tree to view or edit it, or upload an input file.</p>
            </EmptyState>
          ) : fileContent.isLoading ? (
            <Loading label="Loading file…" />
          ) : fileContent.error ? (
            <ErrorBanner message={errorMessage(fileContent.error)} />
          ) : !fileContent.data ? null : fileContent.data.tooLarge ? (
            <div>
              <h2>{selectedPath}</h2>
              <p className="muted">
                This file is too large to display in the browser ({formatBytes(fileContent.data.bytes)}).
              </p>
            </div>
          ) : fileContent.data.binary ? (
            <div>
              <h2>{selectedPath}</h2>
              <p className="muted">
                Binary file ({formatBytes(fileContent.data.bytes)}). Binary files are not editable in the browser;
                keep them as inputs and reference them from the workflow declaration.
              </p>
              <a
                className="button"
                href={`/api/projects/${encodeURIComponent(projectId)}/files/download?path=${encodeURIComponent(
                  selectedPath,
                )}`}
              >
                Download
              </a>
            </div>
          ) : (
            <>
              <div className="card-head">
                <h2>{selectedPath}</h2>
                <div className="editor-actions">
                  <button
                    type="button"
                    className={`button small ${mode === 'edit' ? 'primary' : ''}`}
                    onClick={() => setMode('edit')}
                  >
                    Edit
                  </button>
                  {selectedPath.endsWith('.md') && (
                    <button
                      type="button"
                      className={`button small ${mode === 'preview' ? 'primary' : ''}`}
                      onClick={() => setMode('preview')}
                    >
                      Preview
                    </button>
                  )}
                  <button type="button" className="button small" onClick={() => void reload()}>
                    Reload
                  </button>
                </div>
              </div>
              {(isRecord || lockedByNode) && (
                <div className="banner info">
                  {isRecord
                    ? 'This record file is generated by the system and is read-only. It is overwritten on the next review decision.'
                    : `This file is a declared output of node "${lockedByNode}", which is currently running an AI attempt or waiting for your answer. In-app editing is locked; direct edits to workspace files may be overwritten by the AI output.`}
                </div>
              )}
              {mode === 'preview' && selectedPath.endsWith('.md') ? (
                <div className="markdown-body">
                  <ReactMarkdown rehypePlugins={[rehypeSanitize]} skipHtml>
                    {draft}
                  </ReactMarkdown>
                </div>
              ) : (
                <CodeMirror
                  value={draft}
                  height="520px"
                  readOnly={readOnly}
                  extensions={selectedPath.endsWith('.md') ? [markdown()] : []}
                  basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
                  onChange={(value) => {
                    setDraft(value);
                    setDirty(true);
                  }}
                />
              )}
              <div className="editor-footer">
                <span className="muted small">
                  {fileContent.data.mtime ? `Last modified ${formatDateTime(fileContent.data.mtime)}` : ''} ·{' '}
                  {formatBytes(fileContent.data.bytes)} · saved directly, no version history
                </span>
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || !dirty || save.isPending}
                  title={readOnly ? 'This file is read-only' : !dirty ? 'No unsaved changes' : undefined}
                  onClick={() => save.mutate()}
                >
                  {save.isPending ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {showNewFile && (
        <Modal
          title="New text file"
          onClose={() => setShowNewFile(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowNewFile(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!newPath.trim() || createFile.isPending}
                onClick={() => createFile.mutate({ path: newPath.trim(), content: newContent })}
              >
                {createFile.isPending ? 'Creating…' : 'Create file'}
              </button>
            </>
          }
        >
          <Field
            label="Workspace-relative path"
            hint="Must be under inputs/ or artifacts/. Example: artifacts/new-section.md"
          >
            <input value={newPath} onChange={(event) => setNewPath(event.target.value)} autoFocus />
          </Field>
          <Field label="Initial content">
            <textarea rows={8} value={newContent} onChange={(event) => setNewContent(event.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}
