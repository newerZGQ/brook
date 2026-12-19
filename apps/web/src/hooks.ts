import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AgentSettings,
  NodeCardTemplate,
  ProjectEvent,
  ReopenImpact,
  WorkflowTemplate,
} from '@brook/contracts';
import { api } from './api';
import type {
  FileListResponse,
  FileReadResult,
  InboxAggregate,
  NodeDetail,
  ProfileInfo,
  NodeCardSummary,
  ProjectResponse,
  ProjectSummary,
  RuntimeInfo,
  SystemInfo,
  TemplateSummary,
} from './types';

export function useProjects() {
  return useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api<{ projects: ProjectSummary[] }>('/api/projects')).projects,
  });
}

export function useProject(projectId: string) {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<ProjectResponse>(`/api/projects/${encodeURIComponent(projectId)}`),
    enabled: !!projectId,
  });
}

export function useNodeDetail(projectId: string, nodeId: string) {
  return useQuery({
    queryKey: ['node', projectId, nodeId],
    queryFn: () =>
      api<NodeDetail>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}`,
      ),
    enabled: !!projectId && !!nodeId,
  });
}

export function useEvents(projectId: string) {
  return useQuery({
    queryKey: ['events', projectId],
    queryFn: async () =>
      (
        await api<{ events: ProjectEvent[] }>(
          `/api/projects/${encodeURIComponent(projectId)}/events?after=0&limit=200`,
        )
      ).events,
    enabled: !!projectId,
  });
}

export function useInbox(projectId?: string) {
  return useQuery({
    queryKey: ['inbox', projectId ?? 'all'],
    queryFn: () =>
      api<InboxAggregate>(
        projectId ? `/api/projects/${encodeURIComponent(projectId)}/inbox` : '/api/inbox',
      ),
  });
}

export function useTemplates() {
  return useQuery({
    queryKey: ['templates'],
    queryFn: async () => (await api<{ templates: TemplateSummary[] }>('/api/templates')).templates,
  });
}

export function useTemplate(templateId: string) {
  return useQuery({
    queryKey: ['template', templateId],
    queryFn: () =>
      api<WorkflowTemplate>(`/api/templates/${encodeURIComponent(templateId)}`),
    enabled: !!templateId,
  });
}

export function useNodeCards() {
  return useQuery({
    queryKey: ['node-cards'],
    queryFn: async () =>
      (await api<{ cards: NodeCardSummary[] }>('/api/node-cards')).cards,
  });
}

export function useNodeCard(cardId: string) {
  return useQuery({
    queryKey: ['node-card', cardId],
    queryFn: () =>
      api<NodeCardTemplate>(`/api/node-cards/${encodeURIComponent(cardId)}`),
    enabled: !!cardId,
  });
}

export function useSystem() {
  return useQuery({
    queryKey: ['system'],
    queryFn: () => api<SystemInfo>('/api/system'),
  });
}

export function useRuntimes() {
  return useQuery({
    queryKey: ['runtimes'],
    queryFn: async () => (await api<{ runtimes: RuntimeInfo[] }>('/api/agent-runtimes')).runtimes,
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: ['profiles'],
    queryFn: async () => (await api<{ profiles: ProfileInfo[] }>('/api/agent-profiles')).profiles,
  });
}

export function useAgentSettings() {
  return useQuery({
    queryKey: ['agent-settings'],
    queryFn: () => api<AgentSettings>('/api/agent-settings'),
  });
}

export function useDirectory(projectId: string, dirPath: string) {
  return useQuery({
    queryKey: ['files', projectId, dirPath],
    queryFn: () =>
      api<FileListResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(dirPath)}`,
      ),
    enabled: !!projectId,
  });
}

export function useFileContent(projectId: string, filePath: string) {
  return useQuery({
    queryKey: ['file-content', projectId, filePath],
    queryFn: () =>
      api<FileReadResult>(
        `/api/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(
          filePath,
        )}`,
      ),
    enabled: !!projectId && !!filePath,
  });
}

export function useReopenImpact(projectId: string, nodeId: string) {
  return useQuery({
    queryKey: ['reopen-impact', projectId, nodeId],
    queryFn: () =>
      api<ReopenImpact>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(
          nodeId,
        )}/reopen-impact`,
      ),
    enabled: false,
  });
}

/**
 * One global SSE connection invalidates every cached query. SSE events are
 * only invalidation hints; components refetch the authoritative API state.
 */
export function useGlobalStream(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let source: EventSource | null = null;
    try {
      source = new EventSource('/api/stream');
      source.onmessage = () => {
        void queryClient.invalidateQueries();
      };
      source.onerror = () => {
        // EventSource reconnects on its own; browser reports the transient error.
      };
    } catch {
      source = null;
    }
    return () => {
      source?.close();
    };
  }, [queryClient]);
}
