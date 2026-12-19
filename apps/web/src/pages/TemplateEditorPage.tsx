import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from 'reactflow';
import type {
  IoSpec,
  NodeCardSummary,
  NodeDefinition,
  TemplateValidationIssue,
  TemplateValidationResult,
  WorkflowTemplate,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useNodeCards, useRuntimes, useTemplate } from '../hooks';
import {
  AskUserLevelField,
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
} from '../components';

interface TemplateFlowData {
  title: string;
  passMethod: string;
  ai: string | null;
  selected: boolean;
}

function TemplateFlowNode({ data }: NodeProps<TemplateFlowData>) {
  return (
    <div className={`flow-node template-flow-node ${data.selected ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div className="flow-node-title">{data.title}</div>
      <div className="flow-node-meta">{data.passMethod}</div>
      {data.ai && <div className="flow-node-pass">AI: {data.ai}</div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { template: TemplateFlowNode };

function autoLayout(template: WorkflowTemplate): Record<string, { x: number; y: number }> {
  const ids = template.nodes.map((n) => n.id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < template.nodes.length; i += 1) {
    let changed = false;
    for (const edge of template.edges) {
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

const passMethods: Array<{ value: NodeDefinition['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'AI ready' },
  { value: 'review', label: 'Review' },
];

const rewardPolicy = 'Modifying a template does not change existing projects. Start new projects to use the new definition.';

export function TemplateEditorPage() {
  const { templateId = '' } = useParams();
  const templateQuery = useTemplate(templateId);
  const runtimes = useRuntimes();
  const nodeCardsQuery = useNodeCards();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<WorkflowTemplate | null>(null);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [idInput, setIdInput] = useState('');
  const [issues, setIssues] = useState<TemplateValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [edgeFrom, setEdgeFrom] = useState('');
  const [edgeTo, setEdgeTo] = useState('');
  const [flowKey, setFlowKey] = useState(0);
  const loadedRevisionRef = useRef<number | null>(null);

  useEffect(() => {
    const data = templateQuery.data;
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
  }, [templateQuery.data, draft]);

  useEffect(() => {
    setIdInput(selectedId ?? '');
  }, [selectedId]);

  const selectedNode = draft?.nodes.find((n) => n.id === selectedId) ?? null;
  const runtimeList = runtimes.data ?? [];
  const cardList = nodeCardsQuery.data ?? [];

  const markDirty = () => {
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const updateDraft = (updater: (prev: WorkflowTemplate) => WorkflowTemplate) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    markDirty();
  };

  const updateNode = (nodeId: string, patch: Partial<NodeDefinition>) => {
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)),
    }));
  };

  const setRework = (reviewId: string, targetId: string) => {
    updateDraft((prev) => {
      const rework = { ...prev.rework };
      if (!targetId) delete rework[reviewId];
      else rework[reviewId] = targetId;
      return { ...prev, rework };
    });
  };

  const setPassMethod = (nodeId: string, method: NodeDefinition['pass_method']) => {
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
      setFormError('Node id must match ^[a-z0-9][a-z0-9-]*$');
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
    setEdgeFrom((value) => (value === oldId ? newId : value));
    setEdgeTo((value) => (value === oldId ? newId : value));
    setFormError(null);
  };

  const addNode = () => {
    if (!draft) return;
    let index = draft.nodes.length + 1;
    let id = `step-${index}`;
    while (draft.nodes.some((n) => n.id === id)) {
      index += 1;
      id = `step-${index}`;
    }
    const node: NodeDefinition = {
      id,
      title: `Step ${index}`,
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
    };
    const maxX = Math.max(0, ...Object.values(positions).map((p) => p.x));
    updateDraft((prev) => ({ ...prev, nodes: [...prev.nodes, node] }));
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

  const addNodeFromCard = (card: NodeCardSummary) => {
    if (!draft) return;
    const id = uniqueNodeId(card.id);
    const defaultAgent = card.ai
      ? runtimeList.some((runtime) => runtime.id === card.ai!.agent)
        ? card.ai!.agent
        : runtimeList[0]?.id ?? card.ai!.agent
      : undefined;
    const node: NodeDefinition = {
      id,
      title: card.name,
      pass_method: card.pass_method,
      inputs: card.inputs.map((io) => ({ ...io })),
      outputs: card.outputs.map((io) => ({ ...io })),
      ...(card.max_rounds !== undefined ? { max_rounds: card.max_rounds } : {}),
      ...(card.ai
        ? {
            ai: {
              agent: defaultAgent ?? defaultAgentId(),
              ...(card.ai.model ? { model: card.ai.model } : {}),
              ...(card.ai.provider ? { provider: card.ai.provider } : {}),
              ...(card.ai.reasoningEffort
                ? { reasoningEffort: card.ai.reasoningEffort }
                : {}),
              ...(card.ai.maxTokens !== undefined ? { maxTokens: card.ai.maxTokens } : {}),
              prompt: card.ai.prompt,
              ...(card.ai.retries !== undefined ? { retries: card.ai.retries } : {}),
              ...(card.ai.timeout_seconds !== undefined
                ? { timeout_seconds: card.ai.timeout_seconds }
                : {}),
              ...(card.ai.ask_user_level !== undefined
                ? { ask_user_level: card.ai.ask_user_level }
                : {}),
            },
          }
        : {}),
      card: { id: card.id, name: card.name, revision: card.revision },
    };
    const position = nextNodePosition();
    updateDraft((prev) => ({ ...prev, nodes: [...prev.nodes, node] }));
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
    setEdgeFrom((value) => (value === id ? '' : value));
    setEdgeTo((value) => (value === id ? '' : value));
  };

  const addEdge = () => {
    if (!draft || !edgeFrom || !edgeTo) return;
    if (edgeFrom === edgeTo) {
      setFormError('An edge must connect two different nodes.');
      return;
    }
    if (draft.edges.some((edge) => edge.from === edgeFrom && edge.to === edgeTo)) {
      setFormError('This edge already exists.');
      return;
    }
    if (!draft.nodes.some((n) => n.id === edgeFrom) || !draft.nodes.some((n) => n.id === edgeTo)) {
      setFormError('Both edge endpoints must exist.');
      return;
    }
    updateDraft((prev) => ({ ...prev, edges: [...prev.edges, { from: edgeFrom, to: edgeTo }] }));
    setFormError(null);
  };

  const removeEdge = (index: number) => {
    updateDraft((prev) => ({ ...prev, edges: prev.edges.filter((_edge, i) => i !== index) }));
  };

  const defaultAgentId = (): string =>
    runtimeList.find((runtime) => runtime.adapter === 'builtin:codex')?.id ??
    runtimeList[0]?.id ??
    'fake';

  const toggleAi = (node: NodeDefinition, enabled: boolean) => {
    const defaults = draft?.defaults;
    if (enabled) {
      updateNode(node.id, {
        ai: {
          agent: defaultAgentId(),
          prompt: '',
          retries: defaults?.ai_retries ?? 2,
          timeout_seconds: defaults?.ai_timeout_seconds ?? 1800,
          ask_user_level: 'medium',
        },
      });
    } else {
      updateNode(node.id, { ai: undefined });
    }
  };

  const setAiOptionalString = (
    node: NodeDefinition,
    key: 'model' | 'provider' | 'reasoningEffort',
    value: string,
  ) => {
    if (!node.ai) return;
    const ai = { ...node.ai };
    if (value.trim()) ai[key] = value;
    else delete ai[key];
    updateNode(node.id, { ai });
  };

  const setAiMaxTokens = (node: NodeDefinition, value: string) => {
    if (!node.ai) return;
    const ai = { ...node.ai };
    if (value.trim()) ai.maxTokens = Number(value);
    else delete ai.maxTokens;
    updateNode(node.id, { ai });
  };

  const setIo = (node: NodeDefinition, field: 'inputs' | 'outputs', list: IoSpec[]) => {
    updateNode(node.id, { [field]: list } as Partial<NodeDefinition>);
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setFormError(null);
    setFeedback(null);
    try {
      const validation = await api<TemplateValidationResult>('/api/templates/validate', {
        method: 'POST',
        body: { template: draft },
      });
      setIssues([...validation.errors, ...validation.warnings]);
      if (!validation.valid) {
        setFeedback('Validation failed — template was not saved.');
        return;
      }
      const saved = await api<WorkflowTemplate>(
        `/api/templates/${encodeURIComponent(templateId)}`,
        {
          method: 'PUT',
          body: draft,
          ifMatch: templateQuery.data?.revision ?? draft.revision,
        },
      );
      setDirty(false);
      setFeedback(`Saved revision ${saved.revision}. ${rewardPolicy}`);
      // Keep the local draft (and its save feedback) in sync with the server
      // response without triggering the reset-on-reload effect below.
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(['template', templateId], saved);
      await queryClient.invalidateQueries({ queryKey: ['templates'] });
    } catch (err) {
      setFormError(errorMessage(err));
      loadedRevisionRef.current = null;
      await queryClient.invalidateQueries({ queryKey: ['template', templateId] });
    } finally {
      setSaving(false);
    }
  };

  const rfNodes: Node<TemplateFlowData>[] = useMemo(() => {
    if (!draft) return [];
    return draft.nodes.map((node) => ({
      id: node.id,
      type: 'template',
      position: positions[node.id] ?? { x: 0, y: 0 },
      data: {
        title: node.title,
        passMethod: node.pass_method,
        ai: node.ai?.agent ?? null,
        selected: node.id === selectedId,
      },
      selected: node.id === selectedId,
      draggable: true,
      connectable: true,
    }));
  }, [draft, positions, selectedId]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!draft) return [];
    const edges: Edge[] = draft.edges.map((edge, index) => ({
      id: `edge-${index}-${edge.from}-${edge.to}`,
      source: edge.from,
      target: edge.to,
      markerEnd: { type: MarkerType.ArrowClosed },
      style: { stroke: '#64748b', strokeWidth: 1.5 },
    }));
    for (const [reviewId, targetId] of Object.entries(draft.rework)) {
      if (!draft.nodes.some((n) => n.id === reviewId) || !draft.nodes.some((n) => n.id === targetId)) {
        continue;
      }
      edges.push({
        id: `rework-${reviewId}-${targetId}`,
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
    return edges;
  }, [draft]);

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
    setFormError(null);
  };

  if (templateQuery.isLoading) return <Loading label="Loading template…" />;
  if (templateQuery.error) return <ErrorBanner message={errorMessage(templateQuery.error)} />;
  if (!draft) return null;

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/templates">← Template Library</Link>}
        title={
          <span className="title-with-badge">
            {draft.name}
            <span className="pill muted">{dirty ? 'Unsaved changes' : `Revision ${templateQuery.data?.revision ?? draft.revision}`}</span>
          </span>
        }
        subtitle={
          <>
            <code>{draft.id}</code> · Drag nodes to arrange them, connect handles to add transitions, and configure the
            selected node in the sidebar. Rework targets render as dashed back edges.
          </>
        }
        actions={
          <>
            <button
              type="button"
              className="button"
              title="Recompute node positions from the workflow edges"
              onClick={() => {
                setPositions(autoLayout(draft));
                setFlowKey((key) => key + 1);
                markDirty();
              }}
            >
              Auto layout
            </button>
            <button
              type="button"
              className="button primary"
              disabled={saving || !dirty}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save template'}
            </button>
          </>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && (
        <div className={`banner ${feedback.startsWith('Validation failed') ? 'error' : 'success'}`}>{feedback}</div>
      )}
      <InfoBanner>
        All transitions, pass methods, and rework targets are fixed in the definition; no runtime model chooses them.
        {rewardPolicy}
      </InfoBanner>

      <div className="template-editor">
        <div className="card template-canvas-card">
          <div className="node-card-palette">
            <div className="card-head">
              <h3>Node cards</h3>
              <Link to="/node-cards" className="muted small">
                Manage cards
              </Link>
            </div>
            {cardList.length === 0 ? (
              <p className="muted small">
                No node cards yet. Create reusable node cards in the{' '}
                <Link to="/node-cards">Node Card Library</Link>, then click a card here to add a configured node.
              </p>
            ) : (
              <div className="node-card-palette-list">
                {cardList.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="node-card-button"
                    title={card.description || `Add node from ${card.name}`}
                    onClick={() => addNodeFromCard(card)}
                  >
                    <span className="node-card-button-title">{card.name}</span>
                    <span className="muted small">
                      {card.pass_method}
                      {card.hasAi
                        ? ` · ${card.ai?.agent ?? card.defaultAgent ?? 'agent'}${
                            card.ai?.model ? ` / ${card.ai.model}` : ''
                          }`
                        : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flow-canvas template-flow-canvas">
            <ReactFlow
              key={flowKey}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onNodeClick={(_event, node) => setSelectedId(node.id)}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={18} color="#e2e8f0" />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <div className="canvas-footer">
            <div className="node-chip-row">
              {draft.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className={`node-chip ${node.id === selectedId ? 'selected' : ''}`}
                  onClick={() => setSelectedId(node.id)}
                >
                  <span className="node-chip-title">{node.title}</span>
                  <span className="muted small">{node.pass_method}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="button small"
              onClick={addNode}
            >
              + Add node
            </button>
          </div>
        </div>

        <div className="template-sidebar">
          <div className="card">
            <div className="card-head">
              <h2>Template</h2>
              <span className="muted small">rev {draft.revision}</span>
            </div>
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
            <div className="defaults-grid">
              <Field label="Default max rounds">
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
              <Field label="Default AI retries">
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
              <Field label="Default AI timeout (s)">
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
          </div>

          {selectedNode ? (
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
              <Field label="Node id" hint="Lowercase letters, digits, hyphens. Renaming updates edges and rework targets.">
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
              <Field label="Title">
                <input
                  value={selectedNode.title}
                  onChange={(event) => updateNode(selectedNode.id, { title: event.target.value })}
                />
              </Field>
              {selectedNode.card && (
                <p className="muted small">
                  Instantiated from node card <code>{selectedNode.card.id}</code> (revision{' '}
                  {selectedNode.card.revision}). Changes to the card do not modify existing nodes.
                </p>
              )}
              <Field label="Pass method" hint="How this node becomes passed.">
                <select
                  value={selectedNode.pass_method}
                  onChange={(event) =>
                    setPassMethod(selectedNode.id, event.target.value as NodeDefinition['pass_method'])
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
              {selectedNode.pass_method === 'review' && (
                <Field label="Rework target" hint="Required for review nodes. Must be an ancestor of this node through normal edges.">
                  <select
                    value={draft.rework[selectedNode.id] ?? ''}
                    onChange={(event) => setRework(selectedNode.id, event.target.value)}
                  >
                    <option value="">(select target)</option>
                    {draft.nodes
                      .filter((node) => node.id !== selectedNode.id)
                      .map((node) => (
                        <option key={node.id} value={node.id}>
                          {node.title} ({node.id})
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
                      placeholder="inputs/notes.md or inputs/"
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
                      placeholder="artifacts/prd.md"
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

              <div className="sidebar-section">
                <div className="card-head">
                  <h3>AI worker</h3>
                </div>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={!!selectedNode.ai}
                    onChange={(event) => toggleAi(selectedNode, event.target.checked)}
                  />
                  Enable AI worker for this node
                </label>
                {selectedNode.ai && (
                  <>
                    <Field
                      label="Agent"
                      hint="Agent runtime id such as codex, dsh, or fake. API keys and endpoints are configured in Settings."
                    >
                      <select
                        value={selectedNode.ai.agent}
                        onChange={(event) =>
                          updateNode(selectedNode.id, {
                            ai: { ...selectedNode.ai!, agent: event.target.value },
                          })
                        }
                      >
                        {!runtimeList.some((runtime) => runtime.id === selectedNode.ai!.agent) && (
                          <option value={selectedNode.ai.agent}>
                            {selectedNode.ai.agent} (not configured)
                          </option>
                        )}
                        {runtimeList.map((runtime) => (
                          <option key={runtime.id} value={runtime.id}>
                            {runtime.id} · {runtime.adapter}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Model" hint="Model id for this agent runtime. Leave blank to use the runtime default.">
                      <input
                        value={selectedNode.ai.model ?? ''}
                        placeholder="e.g. gpt-5-codex or deepseek-flash"
                        onChange={(event) =>
                          setAiOptionalString(selectedNode, 'model', event.target.value)
                        }
                      />
                    </Field>
                    <details className="prompt-details">
                      <summary>Advanced model options</summary>
                      <Field label="Provider" hint="Optional provider id, mainly for DSH.">
                        <input
                          value={selectedNode.ai.provider ?? ''}
                          placeholder="e.g. deepseek-official"
                          onChange={(event) =>
                            setAiOptionalString(selectedNode, 'provider', event.target.value)
                          }
                        />
                      </Field>
                      <Field label="Reasoning effort" hint="Optional, for runtimes that support it.">
                        <input
                          value={selectedNode.ai.reasoningEffort ?? ''}
                          placeholder="e.g. high"
                          onChange={(event) =>
                            setAiOptionalString(selectedNode, 'reasoningEffort', event.target.value)
                          }
                        />
                      </Field>
                      <Field label="Max tokens" hint="Optional token cap.">
                        <input
                          type="number"
                          min={1}
                          value={selectedNode.ai.maxTokens ?? ''}
                          onChange={(event) =>
                            setAiMaxTokens(selectedNode, event.target.value)
                          }
                        />
                      </Field>
                    </details>
                    <Field label="Stage prompt" hint="Required for AI workers. Describes the task, output requirements, and quality bar.">
                      <textarea
                        rows={5}
                        value={selectedNode.ai.prompt}
                        onChange={(event) =>
                          updateNode(selectedNode.id, {
                            ai: { ...selectedNode.ai!, prompt: event.target.value },
                          })
                        }
                      />
                    </Field>
                    <AskUserLevelField
                      value={selectedNode.ai.ask_user_level}
                      onChange={(level) =>
                        updateNode(selectedNode.id, {
                          ai: { ...selectedNode.ai!, ask_user_level: level },
                        })
                      }
                    />
                    <div className="defaults-grid">
                      <Field label="Retries" hint="Attempts = retries + 1">
                        <input
                          type="number"
                          min={0}
                          value={selectedNode.ai.retries ?? 0}
                          onChange={(event) =>
                            updateNode(selectedNode.id, {
                              ai: { ...selectedNode.ai!, retries: Number(event.target.value) },
                            })
                          }
                        />
                      </Field>
                      <Field label="Timeout (s)">
                        <input
                          type="number"
                          min={1}
                          value={selectedNode.ai.timeout_seconds ?? 1800}
                          onChange={(event) =>
                            updateNode(selectedNode.id, {
                              ai: { ...selectedNode.ai!, timeout_seconds: Number(event.target.value) },
                            })
                          }
                        />
                      </Field>
                    </div>
                  </>
                )}
                <p className="muted small">
                  AI workers run automatically when the node enters Running. There is no manual Generate action.
                </p>
              </div>
            </div>
          ) : (
            <div className="card">
              <p className="muted">Select a node on the canvas or in the list to edit it.</p>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Edges</h2>
              <span className="muted small">{draft.edges.length} transitions</span>
            </div>
            {draft.edges.length === 0 && <p className="muted small">No edges yet.</p>}
            <ul className="edge-list">
              {draft.edges.map((edge, index) => (
                <li key={`${edge.from}-${edge.to}-${index}`}>
                  <code>{edge.from}</code> → <code>{edge.to}</code>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Remove edge"
                    onClick={() => removeEdge(index)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <div className="edge-add">
              <select value={edgeFrom} onChange={(event) => setEdgeFrom(event.target.value)}>
                <option value="">From…</option>
                {draft.nodes.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.title}
                  </option>
                ))}
              </select>
              <select value={edgeTo} onChange={(event) => setEdgeTo(event.target.value)}>
                <option value="">To…</option>
                {draft.nodes.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.title}
                  </option>
                ))}
              </select>
              <button type="button" className="button small" onClick={addEdge} disabled={!edgeFrom || !edgeTo}>
                Add edge
              </button>
            </div>
            <p className="muted small">
              The flow must be acyclic and every node must be reachable from an entry node. Validation runs on save.
            </p>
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
        </div>
      </div>
    </div>
  );
}
