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
  InitialInputDocument,
  IoSpec,
  NodeSummary,
  WorkflowNode,
  ValidationIssue,
  ValidationResult,
  WorkflowDefinition,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel } from '../agent-labels';
import {
  useNodes,
  useRuntimes,
  useWorkflow,
  useWorkerPresets,
  useWorkers,
} from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, Modal, PageHeader } from '../components';
import { ProjectFilePicker, type PickedProjectFile } from '../ProjectFilePicker';
import { WorkerEditor } from '../worker-editor';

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

function autoLayout(workflow: WorkflowDefinition): Record<string, { x: number; y: number }> {
  const ids = workflow.nodes.map((n) => n.id);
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
      positions[id] = { x: l * 260, y: index * 130 };
    });
  }
  return positions;
}

const passMethods: Array<{ value: WorkflowNode['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'Automation ready' },
  { value: 'review', label: 'Review' },
];

function returnPathKey(value: string): string {
  return value.replace(/\/+$/, '');
}

function passMethodLabel(method: WorkflowNode['pass_method']): string {
  return passMethods.find((entry) => entry.value === method)?.label ?? method;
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

function uploadedDocument(
  file: File,
  buffer: ArrayBuffer,
): { type: 'file'; path: string; content: string; encoding: 'utf8' | 'base64' } {
  const bytes = new Uint8Array(buffer);
  let text: string | null = null;
  if (!bytes.includes(0)) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = null;
    }
  }
  return {
    type: 'file',
    path: `inputs/${file.name}`,
    content: text ?? arrayBufferToBase64(buffer),
    encoding: text === null ? 'base64' : 'utf8',
  };
}

function transitionId(edge: { from: string; to: string }): string {
  return `transition:${edge.from}->${edge.to}`;
}

function initialInputPathError(path: string): string | null {
  if (!path) return 'Document path is required.';
  if (path.endsWith('/')) return 'Document path must be a file, not a directory.';
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
    return 'Document path must be a workspace-relative path with forward slashes.';
  }
  if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'Document path must be normalized and must not contain "..".';
  }
  if (path === 'records' || path.startsWith('records/')) {
    return 'Document path cannot be under records/.';
  }
  return null;
}

function initialInputNameError(name: string): string | null {
  if (!name) return 'Input name is required.';
  if (/[\s{}]/.test(name)) return 'Input name must not contain spaces or braces.';
  return null;
}

export function WorkflowEditorPage() {
  const { workflowId = '' } = useParams();
  const workflowQuery = useWorkflow(workflowId);
  const runtimes = useRuntimes();
  const nodesQuery = useNodes();
  const workersQuery = useWorkers();
  const workerPresetsQuery = useWorkerPresets();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [idInput, setIdInput] = useState('');
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [configCollapsed, setConfigCollapsed] = useState(false);
  const [flowKey, setFlowKey] = useState(0);
  const loadedRevisionRef = useRef<number | null>(null);
  const inputUploadRef = useRef<HTMLInputElement>(null);
  const [inputEditor, setInputEditor] = useState<{ index: number | null } | null>(null);
  const [inputType, setInputType] = useState<'file' | 'string'>('file');
  const [inputPath, setInputPath] = useState('');
  const [inputName, setInputName] = useState('');
  const [inputValue, setInputValue] = useState('');
  const [inputDescription, setInputDescription] = useState('');
  const [inputContent, setInputContent] = useState('');
  const [inputEncoding, setInputEncoding] = useState<'utf8' | 'base64'>('utf8');
  const [inputError, setInputError] = useState<string | null>(null);
  const [uploadingInputs, setUploadingInputs] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [returnPathDraft, setReturnPathDraft] = useState('');
  const [returnPathRequired, setReturnPathRequired] = useState(false);

  useEffect(() => {
    const data = workflowQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.revision && draft) return;
    loadedRevisionRef.current = data.revision;
    const clone = structuredClone(data);
    setDraft(clone);
    setPositions(autoLayout(clone));
    setSelectedId(clone.nodes[0]?.id ?? null);
    setIdInput(clone.nodes[0]?.id ?? '');
    setIssues([]);
    setFeedback(null);
    setFormError(null);
    setDirty(false);
  }, [workflowQuery.data, draft]);

  useEffect(() => {
    setIdInput(selectedId ?? '');
  }, [selectedId]);

  const selectedNode = draft?.nodes.find((n) => n.id === selectedId) ?? null;
  const selectedEdge =
    draft?.edges.find((edge) => transitionId(edge) === selectedEdgeId) ?? null;
  const selectedEdgeSource = selectedEdge
    ? draft?.nodes.find((node) => node.id === selectedEdge.from) ?? null
    : null;
  const selectedEdgeTarget = selectedEdge
    ? draft?.nodes.find((node) => node.id === selectedEdge.to) ?? null
    : null;
  const runtimeList = runtimes.data ?? [];
  const nodeList = nodesQuery.data ?? [];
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

  const updateDraft = (updater: (prev: WorkflowDefinition) => WorkflowDefinition) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    markDirty();
  };
  const addReturnPath = (raw: string, required = false) => {
    const value = returnPathKey(raw.trim());
    if (!value || !draft) return;
    if (draft.return_paths.some((item) => returnPathKey(item.path) === value)) {
      setFormError(`Return path already selected: ${value}`);
      return;
    }
    updateDraft((prev) => ({
      ...prev,
      return_paths: [...prev.return_paths, { path: value, required }],
    }));
    setReturnPathDraft('');
    setReturnPathRequired(false);
    setFormError(null);
  };
  const removeReturnPath = (value: string) => {
    updateDraft((prev) => ({
      ...prev,
      return_paths: prev.return_paths.filter(
        (item) => returnPathKey(item.path) !== returnPathKey(value),
      ),
    }));
  };
  const setReturnPathMustExist = (value: string, required: boolean) => {
    updateDraft((prev) => ({
      ...prev,
      return_paths: prev.return_paths.map((item) =>
        returnPathKey(item.path) === returnPathKey(value)
          ? { ...item, required }
          : item,
      ),
    }));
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
  const nodeWorkerOptions =
    selectedNode?.worker && !availableWorkerTargets.includes(selectedNode.worker)
      ? [...availableWorkerTargets, selectedNode.worker]
      : availableWorkerTargets;

  const updateNode = (nodeId: string, patch: Partial<WorkflowNode>) => {
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)),
    }));
  };

  const nextInputPath = (kind: 'file' | 'string') => {
    let index = (draft?.initial_inputs.length ?? 0) + 1;
    const used = new Set(
      (draft?.initial_inputs ?? []).map((doc) => doc.path).filter((path): path is string => !!path),
    );
    const make = (n: number) =>
      kind === 'string' ? `inputs/values-${n}.json` : `inputs/document-${n}.md`;
    let nextPath = make(index);
    while (used.has(nextPath)) {
      index += 1;
      nextPath = make(index);
    }
    return nextPath;
  };

  const openNewInput = () => {
    if (!draft) return;
    const nextPath = nextInputPath('file');
    setInputEditor({ index: null });
    setInputType('file');
    setInputPath(nextPath);
    setInputName('');
    setInputValue('');
    setInputDescription('');
    setInputContent('');
    setInputEncoding('utf8');
    setInputError(null);
  };

  const openEditInput = (index: number) => {
    const doc = draft?.initial_inputs[index];
    if (!doc) return;
    setInputEditor({ index });
    setInputType(doc.type);
    if (doc.type === 'string') {
      setInputPath(doc.path ?? '');
      setInputName(doc.name ?? '');
      setInputValue(doc.value ?? '');
      setInputContent('');
      setInputEncoding('utf8');
    } else {
      setInputPath(doc.path ?? '');
      setInputName('');
      setInputValue('');
      setInputContent(doc.content);
      setInputEncoding(doc.encoding);
    }
    setInputDescription(doc.description ?? '');
    setInputError(null);
  };

  const changeInputType = (next: 'file' | 'string') => {
    if (next === inputType) return;
    if (next === 'string' && /^inputs\/document-\d+\.md$/.test(inputPath)) {
      setInputPath(nextInputPath('string'));
    } else if (next === 'file' && /^inputs\/values-\d+\.json$/.test(inputPath)) {
      setInputPath(nextInputPath('file'));
    }
    setInputType(next);
    setInputError(null);
  };

  const closeInputEditor = () => {
    setInputEditor(null);
    setInputError(null);
  };

  const saveInputDocument = () => {
    if (!draft || !inputEditor) return;
    const editorIndex = inputEditor.index;
    let doc: InitialInputDocument;
    if (inputType === 'string') {
      const path = inputPath.trim();
      const pathError = initialInputPathError(path);
      if (pathError) {
        setInputError(pathError);
        return;
      }
      if (
        draft.initial_inputs.some(
          (entry, index) => entry.path === path && index !== editorIndex,
        )
      ) {
        setInputError(`An initial input already uses the path ${path}.`);
        return;
      }
      const name = inputName.trim();
      const nameError = initialInputNameError(name);
      if (nameError) {
        setInputError(nameError);
        return;
      }
      if (
        draft.initial_inputs.some(
          (entry, index) =>
            entry.type === 'string' && entry.name === name && index !== editorIndex,
        )
      ) {
        setInputError(`An initial input already uses the name ${name}.`);
        return;
      }
      if (!inputValue.trim()) {
        setInputError('String value must not be empty.');
        return;
      }
      doc = {
        type: 'string',
        name,
        path,
        ...(inputDescription.trim() ? { description: inputDescription.trim() } : {}),
        content: '',
        value: inputValue,
        encoding: 'utf8',
      };
    } else {
      const path = inputPath.trim();
      const pathError = initialInputPathError(path);
      if (pathError) {
        setInputError(pathError);
        return;
      }
      if (
        draft.initial_inputs.some(
          (entry, index) => entry.path === path && index !== editorIndex,
        )
      ) {
        setInputError(`An initial input already uses the path ${path}.`);
        return;
      }
      if (inputEncoding === 'utf8' && !inputContent.trim()) {
        setInputError('Document content must not be empty.');
        return;
      }
      doc = {
        type: 'file',
        path,
        ...(inputDescription.trim() ? { description: inputDescription.trim() } : {}),
        content: inputContent,
        encoding: inputEncoding,
      };
    }
    updateDraft((prev) => {
      const initial_inputs = [...prev.initial_inputs];
      if (editorIndex === null) initial_inputs.push(doc);
      else initial_inputs[editorIndex] = doc;
      return { ...prev, initial_inputs };
    });
    closeInputEditor();
  };

  const removeInitialInput = (index: number) => {
    updateDraft((prev) => ({
      ...prev,
      initial_inputs: prev.initial_inputs.filter((_doc, i) => i !== index),
    }));
  };

  const uploadInitialInputs = async (files: File[]) => {
    if (!draft || files.length === 0) return;
    setUploadingInputs(true);
    setFormError(null);
    try {
      const existing = new Set(
        draft.initial_inputs.filter((doc) => doc.path).map((doc) => doc.path as string),
      );
      const additions: InitialInputDocument[] = [];
      for (const file of files) {
        const path = `inputs/${file.name}`;
        if (existing.has(path)) {
          setFormError(`Initial input already exists: ${path}. Edit or remove it before uploading again.`);
          return;
        }
        existing.add(path);
        additions.push(uploadedDocument(file, await file.arrayBuffer()));
      }
      updateDraft((prev) => ({
        ...prev,
        initial_inputs: [...prev.initial_inputs, ...additions],
      }));
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setUploadingInputs(false);
      if (inputUploadRef.current) inputUploadRef.current.value = '';
    }
  };

  const applyPickedFile = (file: PickedProjectFile) => {
    setPickerOpen(false);
    if (!inputEditor) {
      setInputEditor({ index: null });
      setInputDescription('');
      setInputName('');
      setInputValue('');
    }
    setInputType('file');
    setInputPath(file.path);
    setInputContent(file.content);
    setInputEncoding(file.encoding);
    setInputError(null);
  };

  const setRework = (reviewId: string, targetId: string) => {
    updateDraft((prev) => {
      const rework = { ...prev.rework };
      if (!targetId) delete rework[reviewId];
      else rework[reviewId] = targetId;
      return { ...prev, rework };
    });
  };

  const setPassMethod = (nodeId: string, method: WorkflowNode['pass_method']) => {
    updateDraft((prev) => {
      const rework = { ...prev.rework };
      if (method !== 'review') delete rework[nodeId];
      return {
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId ? { ...node, pass_method: method } : node,
        ),
        rework,
      };
    });
  };

  const commitRename = () => {
    if (!draft || !selectedId) return;
    const newId = idInput.trim();
    if (!newId || newId === selectedId) {
      setIdInput(selectedId);
      return;
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(newId)) {
      setFormError('Use lowercase letters, numbers, and hyphens, starting with a letter or number.');
      setIdInput(selectedId);
      return;
    }
    if (draft.nodes.some((n) => n.id === newId)) {
      setFormError(`Node id already exists: ${newId}`);
      setIdInput(selectedId);
      return;
    }
    const oldId = selectedId;
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => (node.id === oldId ? { ...node, id: newId } : node)),
      edges: prev.edges.map((edge) => ({
        from: edge.from === oldId ? newId : edge.from,
        to: edge.to === oldId ? newId : edge.to,
      })),
      rework: Object.fromEntries(
        Object.entries(prev.rework).map(([key, value]) => [
          key === oldId ? newId : key,
          value === oldId ? newId : value,
        ]),
      ),
    }));
    setPositions((prev) => {
      const next = { ...prev };
      const oldPosition = next[oldId] ?? { x: 0, y: 0 };
      delete next[oldId];
      next[newId] = oldPosition;
      return next;
    });
    setSelectedId(newId);
    setSelectedEdgeId(null);
    setFormError(null);
  };

  const addBlankNode = () => {
    if (!draft) return;
    let index = draft.nodes.length + 1;
    let id = `step-${index}`;
    while (draft.nodes.some((n) => n.id === id)) {
      index += 1;
      id = `step-${index}`;
    }
    const workflowNode: WorkflowNode = {
      id,
      title: `Step ${index}`,
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
    };
    const maxX = Math.max(0, ...Object.values(positions).map((p) => p.x));
    updateDraft((prev) => ({ ...prev, nodes: [...prev.nodes, workflowNode] }));
    setPositions((prev) => ({ ...prev, [id]: { x: maxX + 260, y: 0 } }));
    setSelectedId(id);
  };

  const uniqueNodeId = (base: string): string => {
    const normalized = /^[a-z0-9][a-z0-9-]*$/.test(base) ? base : 'node';
    if (!draft?.nodes.some((node) => node.id === normalized)) return normalized;
    let index = 2;
    while (draft.nodes.some((node) => node.id === `${normalized}-${index}`)) index += 1;
    return `${normalized}-${index}`;
  };

  const nextNodePosition = (): { x: number; y: number } => {
    const existing = Object.values(positions);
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
    const id = uniqueNodeId(node.id);
    const defaultAgent = node.ai
      ? runtimeList.some((runtime) => runtime.id === node.ai!.agent)
        ? node.ai!.agent
        : runtimeList[0]?.id ?? node.ai!.agent
      : undefined;
    const workflowNode: WorkflowNode = {
      id,
      title: node.name,
      pass_method: node.pass_method,
      inputs: node.inputs.map((io) => ({ ...io })),
      outputs: node.outputs.map((io) => ({ ...io })),
      ...(node.max_rounds !== undefined ? { max_rounds: node.max_rounds } : {}),
      ...(node.ai
        ? {
            ai: {
              agent: defaultAgent ?? defaultAgentId(),
              ...(node.ai.model ? { model: node.ai.model } : {}),
              ...(node.ai.provider ? { provider: node.ai.provider } : {}),
              ...(node.ai.reasoningEffort
                ? { reasoningEffort: node.ai.reasoningEffort }
                : {}),
              ...(node.ai.maxTokens !== undefined ? { maxTokens: node.ai.maxTokens } : {}),
              prompt: node.ai.prompt,
              ...(node.ai.retries !== undefined ? { retries: node.ai.retries } : {}),
              ...(node.ai.timeout_seconds !== undefined
                ? { timeout_seconds: node.ai.timeout_seconds }
                : {}),
              ...(node.ai.ask_user_level !== undefined
                ? { ask_user_level: node.ai.ask_user_level }
                : {}),
            },
          }
        : {}),
      ...(node.script ? { script: structuredClone(node.script) } : {}),
      node_ref: { id: node.id, name: node.name, revision: node.revision },
    };
    const position = nextNodePosition();
    updateDraft((prev) => ({ ...prev, nodes: [...prev.nodes, workflowNode] }));
    setPositions((prev) => ({ ...prev, [id]: position }));
    setSelectedId(id);
    setFormError(null);
  };

  const deleteSelectedNode = () => {
    if (!draft || !selectedId || draft.nodes.length <= 1) return;
    const id = selectedId;
    updateDraft((prev) => {
      const rework = { ...prev.rework };
      delete rework[id];
      for (const key of Object.keys(rework)) {
        if (rework[key] === id) delete rework[key];
      }
      return {
        ...prev,
        nodes: prev.nodes.filter((node) => node.id !== id),
        edges: prev.edges.filter((edge) => edge.from !== id && edge.to !== id),
        rework,
      };
    });
    setPositions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const remaining = draft.nodes.filter((node) => node.id !== id);
    setSelectedId(remaining[0]?.id ?? null);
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

  const defaultAgentId = (): string =>
    runtimeList.find((runtime) => runtime.adapter === 'builtin:codex')?.id ??
    runtimeList[0]?.id ??
    'fake';

  const setIo = (node: WorkflowNode, field: 'inputs' | 'outputs', list: IoSpec[]) => {
    updateNode(node.id, { [field]: list } as Partial<WorkflowNode>);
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
      const saved = await api<WorkflowDefinition>(
        `/api/workflows/${encodeURIComponent(workflowId)}`,
        {
          method: 'PUT',
          body: draft,
          ifMatch: workflowQuery.data?.revision ?? draft.revision,
        },
      );
      setDirty(false);
      setFeedback('Workflow saved.');
      // Keep the local draft (and its save feedback) in sync with the server
      // response without triggering the reset-on-reload effect below.
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(['workflow', workflowId], saved);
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
    return draft.nodes.map((node) => ({
      id: node.id,
      type: 'workflow',
      position: positions[node.id] ?? { x: 0, y: 0 },
      data: {
        title: node.title,
        passMethod: passMethodLabel(node.pass_method),
        automation: node.ai ? runtimeName(node.ai.agent) : node.script ? 'Script' : null,
        selected: node.id === selectedId,
      },
      selected: node.id === selectedId,
      draggable: true,
      connectable: true,
    }));
  }, [draft, positions, selectedId, runtimes.data]);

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
    for (const [reviewId, targetId] of Object.entries(draft.rework)) {
      if (!draft.nodes.some((n) => n.id === reviewId) || !draft.nodes.some((n) => n.id === targetId)) {
        continue;
      }
      edges.push({
        id: `rework:${reviewId}->${targetId}`,
        source: reviewId,
        target: targetId,
        label: 'rework',
        type: 'smoothstep',
        deletable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color: '#d97706' },
        style: { stroke: '#d97706', strokeWidth: 1.5, strokeDasharray: '6 4' },
        labelStyle: { fill: '#b45309', fontSize: 11 },
        labelBgStyle: { fill: '#fff7ed' },
      });
    }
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
        Changes only apply to new projects.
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
              </section>
              <section className="workflow-config-group">
                <h3 className="workflow-config-group-title">Defaults</h3>
                <div className="workflow-default-grid">
                  <Field label="Max rounds">
                    <input
                      type="number"
                      min={1}
                      value={draft.defaults?.max_rounds ?? 3}
                      onChange={(event) =>
                        updateDraft((prev) => ({
                          ...prev,
                          defaults: {
                            max_rounds: Number(event.target.value) || 1,
                            ai_retries: prev.defaults?.ai_retries ?? 2,
                            ai_timeout_seconds: prev.defaults?.ai_timeout_seconds ?? 1800,
                          },
                        }))
                      }
                    />
                  </Field>
                  <Field label="AI retries">
                    <input
                      type="number"
                      min={0}
                      value={draft.defaults?.ai_retries ?? 2}
                      onChange={(event) =>
                        updateDraft((prev) => ({
                          ...prev,
                          defaults: {
                            max_rounds: prev.defaults?.max_rounds ?? 3,
                            ai_retries: Number(event.target.value) || 0,
                            ai_timeout_seconds: prev.defaults?.ai_timeout_seconds ?? 1800,
                          },
                        }))
                      }
                    />
                  </Field>
                  <Field label="AI timeout (s)">
                    <input
                      type="number"
                      min={1}
                      value={draft.defaults?.ai_timeout_seconds ?? 1800}
                      onChange={(event) =>
                        updateDraft((prev) => ({
                          ...prev,
                          defaults: {
                            max_rounds: prev.defaults?.max_rounds ?? 3,
                            ai_retries: prev.defaults?.ai_retries ?? 2,
                            ai_timeout_seconds: Number(event.target.value) || 1800,
                          },
                        }))
                      }
                    />
                  </Field>
                </div>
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
            </div>
        <div className="sidebar-section">
          <div className="card-head">
            <h3>Return paths</h3>
          </div>
          <p className="muted small">
            Choose paths that remote attempts should send back. A path may name a file or folder
            and may not exist when the workflow is saved. Mark it Required to fail the attempt
            when the path is missing at runtime. Required outputs, the result, execution logs,
            and session records always return. This does not affect local execution.
          </p>
          <div className="io-row">
            <input
              value={returnPathDraft}
              placeholder="artifacts/report.md or artifacts"
              aria-label="Path to return"
              onChange={(event) => setReturnPathDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addReturnPath(returnPathDraft, returnPathRequired);
                }
              }}
            />
            <button
              type="button"
              className="button small"
              disabled={!returnPathDraft.trim()}
              onClick={() => addReturnPath(returnPathDraft, returnPathRequired)}
            >
              Add path
            </button>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={returnPathRequired}
                onChange={(event) => setReturnPathRequired(event.target.checked)}
              />
              Required
            </label>
          </div>
          {(draft.return_paths ?? []).length > 0 && (
            <div className="return-path-list">
              {draft.return_paths.map((item) => (
                <span className="return-path-item" key={item.path}>
                  <code>{item.path}</code>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={item.required}
                      onChange={(event) =>
                        setReturnPathMustExist(item.path, event.target.checked)
                      }
                    />
                    Required
                  </label>
                  <button
                    type="button"
                    className="button small"
                    aria-label={`Remove return path ${item.path}`}
                    onClick={() => removeReturnPath(item.path)}
                  >
                    Remove
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="sidebar-section">
          <div className="card-head">
            <h3>Initial inputs</h3>
            <span className="muted small">
              {draft.initial_inputs.length} input{draft.initial_inputs.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="muted small">
            Copied into every new project. String inputs can be referenced in node prompts as{' '}
            <code>{'{{name}}'}</code>.
          </p>
          {draft.initial_inputs.map((doc, index) => {
            const kvPreview = JSON.stringify({ [doc.name ?? 'name']: doc.value ?? '' });
            const shortKv = kvPreview.length > 80 ? `${kvPreview.slice(0, 80)}…` : kvPreview;
            return (
            <div
              className="initial-input-row"
              key={`${doc.type}-${doc.path ?? doc.name}-${index}`}
            >
              <div className="initial-input-meta">
                <code>{doc.path ?? doc.name}</code>
                <span className="muted small">
                  {doc.description ? `${doc.description} · ` : ''}
                  {doc.type === 'string'
                    ? `String · ${shortKv}`
                    : doc.encoding === 'base64'
                      ? 'File · uploaded'
                      : 'File · text'}
                </span>
              </div>
              <button
                type="button"
                className="button small"
                onClick={() => openEditInput(index)}
              >
                Edit
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Remove initial input"
                title="Remove initial input"
                onClick={() => removeInitialInput(index)}
              >
                ×
              </button>
            </div>
            );
          })}
          <div className="button-row">
            <button type="button" className="button small" onClick={openNewInput}>
              + New input
            </button>
            <button
              type="button"
              className="button small"
              onClick={() => setPickerOpen(true)}
            >
              Choose existing file…
            </button>
            <button
              type="button"
              className="button small"
              disabled={uploadingInputs}
              onClick={() => inputUploadRef.current?.click()}
            >
              {uploadingInputs ? 'Uploading…' : 'Upload files…'}
            </button>
          </div>
          <input
            ref={inputUploadRef}
            type="file"
            multiple
            hidden
            aria-label="Upload initial input documents"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              void uploadInitialInputs(files);
            }}
          />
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
          <div className="flow-canvas workflow-flow-canvas">
            <ReactFlow
              key={flowKey}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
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
              <Panel position="top-right" className="flow-panel-actions">
                <button
                  type="button"
                  className="button small"
                  title="Recompute node positions from the workflow edges"
                  onClick={() => {
                    setPositions(autoLayout(draft));
                    setFlowKey((key) => key + 1);
                    markDirty();
                  }}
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
              <h2>Nodes</h2>
              <Link to="/nodes" className="muted small">
                Manage nodes
              </Link>
            </div>
            {nodeList.length === 0 ? (
              <p className="muted small">No nodes yet. Create one in the Node Library.</p>
            ) : (
              <div className="node-palette-list">
                {nodeList.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className="node-palette-button"
                    title={node.description || `Add node from ${node.name}`}
                    onClick={() => addNode(node)}
                  >
                    <span className="node-palette-button-title">{node.name}</span>
                    <span className="muted small">
                      {passMethodLabel(node.pass_method)}
                      {node.hasAi
                        ? ` · ${runtimeName(node.ai?.agent ?? node.defaultAgent)}${
                            node.ai?.model ? ` / ${node.ai.model}` : ''
                          }`
                        : node.script
                          ? ' · TypeScript script'
                          : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="card quick-node-card">
            <div className="card-head">
              <h2>Nodes</h2>
              <span className="muted small">
                {draft.nodes.length} node{draft.nodes.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="node-chip-row">
              {draft.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className={`node-chip ${node.id === selectedId ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedId(node.id);
                    setSelectedEdgeId(null);
                  }}
                >
                  <span className="node-chip-title">{node.title}</span>
                  <span className="muted small">{passMethodLabel(node.pass_method)}</span>
                </button>
              ))}
            </div>
            <div className="button-row quick-node-actions">
              <button type="button" className="button small" onClick={addBlankNode}>
                + Add node
              </button>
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
                <strong>{selectedEdgeSource?.title ?? selectedEdge.from}</strong>
              </p>
              <p>
                <span className="muted small">To</span>{' '}
                <strong>{selectedEdgeTarget?.title ?? selectedEdge.to}</strong>
              </p>
            </div>
          ) : selectedNode ? (
            <div className="card">
              <div className="card-head">
                <h2>Node: {selectedNode.title}</h2>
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
              <details className="prompt-details">
                <summary>Advanced</summary>
                <Field label="Node id" hint="Renaming updates edges and rework targets.">
                  <input
                    value={idInput}
                    onChange={(event) => setIdInput(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitRename();
                      }
                      if (event.key === 'Escape') setIdInput(selectedId ?? '');
                    }}
                  />
                </Field>
              </details>
              <Field label="Title">
                <input
                  value={selectedNode.title}
                  onChange={(event) => updateNode(selectedNode.id, { title: event.target.value })}
                />
              </Field>
              {selectedNode.node_ref && (
                <p className="muted small">
                  From node “{selectedNode.node_ref.name}”. Changes to the node do not modify existing workflow nodes.
                </p>
              )}
              <Field label="Pass method" hint="How this node becomes passed.">
                <select
                  value={selectedNode.pass_method}
                  onChange={(event) =>
                    setPassMethod(selectedNode.id, event.target.value as WorkflowNode['pass_method'])
                  }
                >
                  {passMethods.map((method) => (
                    <option key={method.value} value={method.value}>
                      {method.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Max rounds" hint="Manual Retry explicitly overrides this limit.">
                <input
                  type="number"
                  min={1}
                  value={selectedNode.max_rounds ?? ''}
                  placeholder={String(draft.defaults?.max_rounds ?? 3)}
                  onChange={(event) =>
                    updateNode(selectedNode.id, {
                      max_rounds: event.target.value === '' ? undefined : Number(event.target.value),
                    })
                  }
                />
              </Field>
              {(selectedNode.ai || selectedNode.script) && (
                <Field
                  label="Execution worker"
                  hint={`Choose the workflow default (${draft.worker ?? 'local'}) or a predefined worker.`}
                >
                  <select
                    value={selectedNode.worker ?? ''}
                    onChange={(event) =>
                      updateNode(selectedNode.id, {
                        worker: event.target.value || undefined,
                      })
                    }
                  >
                    <option value="">
                      Use workflow default ({draft.worker ?? 'local'})
                    </option>
                    {nodeWorkerOptions.map((name) => (
                      <option key={name} value={name}>
                        {name === 'local' ? 'Local (coordinator)' : name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {selectedNode.pass_method === 'review' && (
                <Field label="Rework target" hint="Required for review nodes; must be an ancestor.">
                  <select
                    value={draft.rework[selectedNode.id] ?? ''}
                    onChange={(event) => setRework(selectedNode.id, event.target.value)}
                  >
                    <option value="">(select target)</option>
                    {draft.nodes
                      .filter((node) => node.id !== selectedNode.id)
                      .map((node) => (
                        <option key={node.id} value={node.id}>
                          {node.title}
                        </option>
                      ))}
                  </select>
                </Field>
              )}

              <div className="sidebar-section">
                <div className="card-head">
                  <h3>Inputs</h3>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => setIo(selectedNode, 'inputs', [...selectedNode.inputs, { path: '', required: true }])}
                  >
                    + Input
                  </button>
                </div>
                {selectedNode.inputs.length === 0 && <p className="muted small">No declared inputs.</p>}
                {selectedNode.inputs.map((io, index) => (
                  <div className="io-row" key={index}>
                    <input
                      value={io.path}
                      placeholder="team-a/notes.md or team-a/"
                      onChange={(event) =>
                        setIo(
                          selectedNode,
                          'inputs',
                          selectedNode.inputs.map((item, i) =>
                            i === index ? { ...item, path: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={io.required}
                        onChange={(event) =>
                          setIo(
                            selectedNode,
                            'inputs',
                            selectedNode.inputs.map((item, i) =>
                              i === index ? { ...item, required: event.target.checked } : item,
                            ),
                          )
                        }
                      />
                      Required
                    </label>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Remove input"
                      onClick={() =>
                        setIo(
                          selectedNode,
                          'inputs',
                          selectedNode.inputs.filter((_item, i) => i !== index),
                        )
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <div className="sidebar-section">
                <div className="card-head">
                  <h3>Outputs</h3>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => setIo(selectedNode, 'outputs', [...selectedNode.outputs, { path: '', required: true }])}
                  >
                    + Output
                  </button>
                </div>
                <p className="muted small">
                  Mark an output as rework material to send its current snapshot to an upstream node when this
                  node requests rework.
                </p>
                {selectedNode.outputs.length === 0 && <p className="muted small">No declared outputs.</p>}
                {selectedNode.outputs.map((io, index) => (
                  <div className="io-row" key={index}>
                    <input
                      value={io.path}
                      placeholder="team-b/prd.md"
                      onChange={(event) =>
                        setIo(
                          selectedNode,
                          'outputs',
                          selectedNode.outputs.map((item, i) =>
                            i === index ? { ...item, path: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={io.required}
                        onChange={(event) =>
                          setIo(
                            selectedNode,
                            'outputs',
                            selectedNode.outputs.map((item, i) =>
                              i === index ? { ...item, required: event.target.checked } : item,
                            ),
                          )
                        }
                      />
                      Required
                    </label>
                    <label className="checkbox" title="Send this output snapshot to an upstream target when this node requests rework">
                      <input
                        type="checkbox"
                        checked={!!io.rework_carry}
                        onChange={(event) =>
                          setIo(
                            selectedNode,
                            'outputs',
                            selectedNode.outputs.map((item, i) =>
                              i === index ? { ...item, rework_carry: event.target.checked } : item,
                            ),
                          )
                        }
                      />
                      Carry on rework
                    </label>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Remove output"
                      onClick={() =>
                        setIo(
                          selectedNode,
                          'outputs',
                          selectedNode.outputs.filter((_item, i) => i !== index),
                        )
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <WorkerEditor
                ai={selectedNode.ai}
                script={selectedNode.script}
                runtimeList={runtimeList}
                defaultAgent={defaultAgentId()}
                defaultRetries={draft?.defaults?.ai_retries ?? 2}
                defaultTimeoutSeconds={draft?.defaults?.ai_timeout_seconds ?? 1800}
                onChange={(next) =>
                  updateNode(selectedNode.id, {
                    ai: next.ai,
                    script: next.script,
                  })
                }
              />
            </div>
          ) : (
            <div className="card">
              <p className="muted">Select a node or transition on the canvas or in the node list.</p>
            </div>
          )}

        </div>
      </div>

      {inputEditor && (
        <Modal
          wide
          title={inputEditor.index === null ? 'New initial input' : 'Edit initial input'}
          onClose={closeInputEditor}
          footer={
            <>
              <button type="button" className="button" onClick={closeInputEditor}>
                Cancel
              </button>
              <button type="button" className="button primary" onClick={saveInputDocument}>
                {inputEditor.index === null ? 'Add input' : 'Save input'}
              </button>
            </>
          }
        >
          <ErrorBanner message={inputError} />
          <Field
            label="Input type"
            hint="File inputs are copied into the project workspace. String inputs are literal values referenced in prompts."
          >
            <select
              value={inputType}
              onChange={(event) => changeInputType(event.target.value as 'file' | 'string')}
            >
              <option value="file">File</option>
              <option value="string">String</option>
            </select>
          </Field>
          {inputType === 'string' ? (
            <>
              <Field
                label="Document path"
                hint="Workspace-relative JSON file path (for example inputs/tone.json). Must be unique."
              >
                <input
                  value={inputPath}
                  onChange={(event) => setInputPath(event.target.value)}
                  autoFocus
                />
              </Field>
              <Field
                label="Input name"
                hint="Unique name used in node prompts as {{name}}."
              >
                <input
                  value={inputName}
                  onChange={(event) => setInputName(event.target.value)}
                  placeholder="project_brief"
                />
              </Field>
              <Field label="Description">
                <input
                  value={inputDescription}
                  onChange={(event) => setInputDescription(event.target.value)}
                  placeholder="What this input provides to the workflow"
                />
              </Field>
              <Field label="Value" hint="Literal string available to every node prompt.">
                <textarea
                  rows={8}
                  value={inputValue}
                  onChange={(event) => setInputValue(event.target.value)}
                />
              </Field>
              <Field label="File content" hint="Written as a JSON key/value object.">
                <pre>
                  {JSON.stringify(
                    { [inputName.trim() || 'name']: inputValue },
                    null,
                    2,
                  )}
                </pre>
              </Field>
            </>
          ) : (
            <>
              <Field
                label="Document path"
                hint="Workspace-relative file path (for example team-a/notes.md). Must be unique."
              >
                <input
                  value={inputPath}
                  onChange={(event) => setInputPath(event.target.value)}
                  autoFocus
                />
              </Field>
              <Field label="Description">
                <input
                  value={inputDescription}
                  onChange={(event) => setInputDescription(event.target.value)}
                  placeholder="What this document provides to the workflow"
                />
              </Field>
              <div className="button-row">
                <button
                  type="button"
                  className="button small"
                  onClick={() => setPickerOpen(true)}
                >
                  Choose existing project file…
                </button>
              </div>
              {inputEncoding === 'utf8' ? (
                <Field label="Document content" hint="Markdown or plain text.">
                  <textarea
                    rows={16}
                    value={inputContent}
                    onChange={(event) => setInputContent(event.target.value)}
                  />
                </Field>
              ) : (
                <p className="muted small">
                  Uploaded binary file. Remove and upload a replacement to change it.
                </p>
              )}
            </>
          )}
        </Modal>
      )}
      {pickerOpen && (
        <ProjectFilePicker
          onClose={() => setPickerOpen(false)}
          onPick={applyPickedFile}
        />
      )}
    </div>
  );
}
