import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AiSettings,
  AgentSettings,
  AssistantSettings,
  ComponentDetail,
  ComponentList,
  ComponentType,
  ContextView,
  ConversationDetail,
  ConversationSummary,
  ConversationTargetKind,
  EnvironmentSettings,
  AgentDefinition,
  NotificationDeliveryView,
  NotificationSettingsUpdate,
  NotificationSettingsView,
  NotificationTestResult,
  ProjectEvent,
  WorkflowDefinition,
  WorkflowLibraryEntry,
  WorkflowSettings,
  TriggerSummaryView,
  TriggerDetailView,
  TriggerActivityView,
  TriggerActivityPage,
  TriggerPreviewResponse,
  ScheduleTriggerConfig,
  TriggerCreateBody,
  TriggerUpdateBody,
  TriggerListMeta,
} from '@brook/contracts';
import { api, ApiClientError } from './api';
import { workspaceEpochStore } from './workspace';
import {
  bindStreamOpener,
  EVENT_SOURCE_CLOSED,
  hasStreamBeenLive,
  reportStreamSignal,
} from './streamStatus';
import type {
  AgentModelsResponse,
  FileListResponse,
  FileReadResult,
  InboxAggregate,
  AgentDetail,
  ProfileInfo,
  AgentSummary,
  BlueprintSummary,
  WorkerInfo,
  WorkerPreset,
  ProjectResponse,
  ProjectSummary,
  ProjectVariantBaseStatusMap,
  RuntimeInfo,
  SystemInfo,
  WorkflowSummary,
  WorkflowDetail,
  WorkflowVariantSummary,
  BlueprintDetail,
  Skill,
  SkillSummary,
  McpServer,
  McpServerSummary,
} from './types';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia(query);
    const update = () => setMatches(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, [query]);

  return matches;
}

/** Poll cadence while a conversation's related project is running. */
export const RUNNING_PROJECT_POLL_INTERVAL_MS = 1000;

export interface UseProjectsOptions {
  /**
   * Optional conditional polling: called with the latest project summaries and
   * returns the next poll interval in ms, or `false` to stop polling. Omit to
   * keep `GET /api/projects` un-polled.
   */
  refetchInterval?: (projects: readonly ProjectSummary[]) => number | false;
}

export interface ProjectsResponse {
  projects: ProjectSummary[];
  variant_base_status?: ProjectVariantBaseStatusMap;
}

export function useProjects(options: UseProjectsOptions = {}) {
  const { refetchInterval } = options;
  return useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api<{ projects: ProjectSummary[] }>('/api/projects')).projects,
    refetchInterval: refetchInterval
      ? (query) => (query.state.data ? refetchInterval(query.state.data) : false)
      : false,
  });
}

/**
 * Full `GET /api/projects` response, including variant base drift status.
 * Uses a child query key so `invalidateQueries(['projects'])` refreshes both.
 */
export function useProjectsResponse(options: UseProjectsOptions = {}) {
  const { refetchInterval } = options;
  return useQuery({
    queryKey: ['projects', 'response'],
    queryFn: async (): Promise<ProjectsResponse> => api<ProjectsResponse>('/api/projects'),
    refetchInterval: refetchInterval
      ? (query) => (query.state.data ? refetchInterval(query.state.data.projects) : false)
      : false,
  });
}

export function useConversationVariants(conversationId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['conversation', conversationId ?? 'none', 'variants'],
    queryFn: () =>
      api<{ conversation_id: string; variants: WorkflowVariantSummary[] }>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/variants`,
      ),
    enabled: Boolean(conversationId) && enabled,
    retry: false,
  });
}

export interface SaveVariantAsWorkflowResult {
  workflow: WorkflowLibraryEntry | null;
  new_agents: AgentDefinition[];
  variant: {
    id: string;
    status: 'draft' | 'saved';
    saved_workflow?: { id: string; name: string; revision: number };
  };
  already_saved: boolean;
  saved_workflow_missing?: boolean;
  recovered?: boolean;
}

export function useSaveVariantAsWorkflow(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { variantId: string; name?: string; description?: string }) =>
      api<SaveVariantAsWorkflowResult>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/variants/${encodeURIComponent(input.variantId)}/save-as-workflow`,
        { method: 'POST', body: JSON.stringify({ name: input.name, description: input.description }) },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId ?? 'none'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['workflows'] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

export function useProject(projectId: string) {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<ProjectResponse>(`/api/projects/${encodeURIComponent(projectId)}`),
    enabled: !!projectId,
  });
}

export function useAgentDetail(projectId: string, agentId: string) {
  return useQuery({
    queryKey: ['agent', projectId, agentId],
    queryFn: () =>
      api<AgentDetail>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}`,
      ),
    enabled: !!projectId && !!agentId,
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

export function useWorkflows() {
  return useQuery({
    queryKey: ['workflows'],
    queryFn: async () =>
      (await api<{ workflows: WorkflowSummary[] }>('/api/workflows')).workflows,
  });
}

export function useBlueprints() {
  return useQuery({
    queryKey: ['blueprints'],
    queryFn: async () =>
      (await api<{ blueprints: BlueprintSummary[] }>('/api/blueprints')).blueprints,
  });
}

export function useBlueprint(blueprintId: string) {
  return useQuery({
    queryKey: ['blueprint', blueprintId],
    queryFn: () =>
      api<BlueprintDetail>(`/api/blueprints/${encodeURIComponent(blueprintId)}`),
    enabled: !!blueprintId,
  });
}

export function useWorkflow(workflowId: string) {
  return useQuery({
    queryKey: ['workflow', workflowId],
    queryFn: () =>
      api<WorkflowDetail>(`/api/workflows/${encodeURIComponent(workflowId)}`),
    enabled: !!workflowId,
  });
}

export function useSkills() {
  return useQuery({
    queryKey: ['skills'],
    queryFn: async () =>
      (await api<{ skills: SkillSummary[] }>('/api/skills')).skills,
  });
}

export function useSkill(skillId: string) {
  return useQuery({
    queryKey: ['library-skill', skillId],
    queryFn: () => api<Skill>(`/api/skills/${encodeURIComponent(skillId)}`),
    enabled: !!skillId,
  });
}

export function useMcpServers() {
  return useQuery({
    queryKey: ['mcp-servers'],
    queryFn: async () =>
      (await api<{ servers: McpServerSummary[] }>('/api/mcp-servers')).servers,
  });
}

export function useMcpServer(serverId: string) {
  return useQuery({
    queryKey: ['mcp-server', serverId],
    queryFn: () => api<McpServer>(`/api/mcp-servers/${encodeURIComponent(serverId)}`),
    enabled: !!serverId,
  });
}

export function useAgents() {
  return useQuery({
    queryKey: ['agents'],
    queryFn: async () => (await api<{ agents: AgentSummary[] }>('/api/agents')).agents,
  });
}

export function useAgent(agentId: string) {
  return useQuery({
    queryKey: ['library-agent', agentId],
    queryFn: () =>
      api<AgentDefinition>(`/api/agents/${encodeURIComponent(agentId)}`),
    enabled: !!agentId,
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

export function useRuntimeModels(runtimeId: string | undefined) {
  return useQuery({
    queryKey: ['runtime-models', runtimeId],
    queryFn: () =>
      api<AgentModelsResponse>(`/api/agent-runtimes/${encodeURIComponent(runtimeId!)}/models`),
    enabled: !!runtimeId,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function useWorkers() {
  return useQuery({
    queryKey: ['workers'],
    queryFn: async () => (await api<{ workers: WorkerInfo[] }>('/api/workers')).workers,
  });
}

export function useWorkerPresets() {
  return useQuery({
    queryKey: ['worker-presets'],
    queryFn: async () =>
      (await api<{ presets: WorkerPreset[] }>('/api/worker-presets')).presets,
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: ['profiles'],
    queryFn: async () => (await api<{ profiles: ProfileInfo[] }>('/api/agent-profiles')).profiles,
  });
}

export function useConversations() {
  return useQuery({
    queryKey: ['conversations'],
    queryFn: async () =>
      (await api<{ conversations: ConversationSummary[] }>('/api/conversations')).conversations,
  });
}

export function useConversation(conversationId: string | undefined) {
  return useQuery({
    queryKey: ['conversation', conversationId ?? 'none'],
    queryFn: () =>
      api<ConversationDetail>(`/api/conversations/${encodeURIComponent(conversationId ?? '')}`),
    enabled: !!conversationId,
    refetchInterval: (query) => (query.state.data?.running ? 700 : false),
  });
}

export function useComponents(input?: {
  type?: ComponentType;
  q?: string;
  limit?: number;
}) {
  const params = new URLSearchParams();
  if (input?.type) params.set('type', input.type);
  if (input?.q) params.set('q', input.q);
  if (input?.limit) params.set('limit', String(input.limit));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return useQuery({
    queryKey: ['components', input?.type ?? 'all', input?.q ?? '', input?.limit ?? 0],
    queryFn: () => api<ComponentList>(`/api/components${suffix}`),
  });
}

export function useComponent(type: ComponentType, id: string | null) {
  return useQuery({
    queryKey: ['component', type, id],
    queryFn: () =>
      api<ComponentDetail>(`/api/components/${type}/${encodeURIComponent(id ?? '')}`),
    enabled: !!id,
    retry: false,
  });
}

export interface SetConversationTargetVariables {
  kind: ConversationTargetKind;
  id: string;
  recommendationId?: string;
  source?: 'manual' | 'component';
}

export function useSetConversationTarget(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetConversationTargetVariables) =>
      api<ConversationDetail>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/target`,
        { method: 'POST', body: input },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId ?? 'none'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useClearConversationTarget(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<ConversationDetail>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/target`,
        { method: 'DELETE', body: {} },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId ?? 'none'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useDismissRecommendation(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (recommendationId: string) =>
      api<ConversationDetail>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/recommendations/${encodeURIComponent(recommendationId)}/dismiss`,
        { method: 'POST', body: {} },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId ?? 'none'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useCreateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<ConversationDetail>('/api/conversations', { method: 'POST', body: {} }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['conversation', created.id] });
    },
  });
}

export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) =>
      api<{ deleted: boolean; conversationId: string; projects: string[] }>(
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { method: 'DELETE', body: {} },
      ),
    onSuccess: (_result, conversationId) => {
      queryClient.removeQueries({ queryKey: ['conversation', conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useContextView() {
  return useQuery({
    queryKey: ['context'],
    queryFn: () => api<ContextView>('/api/context'),
  });
}

export function useAgentSettings() {
  return useQuery({
    queryKey: ['agent-settings'],
    queryFn: () => api<AgentSettings>('/api/agent-settings'),
  });
}

export function useAssistantSettings() {
  return useQuery({
    queryKey: ['assistant-settings'],
    queryFn: () => api<AssistantSettings>('/api/assistant-settings'),
  });
}

export function useAiSettings() {
  return useQuery({
    queryKey: ['ai-settings'],
    queryFn: () => api<AiSettings>('/api/ai-settings'),
  });
}

export function useWorkflowSettings() {
  return useQuery({
    queryKey: ['workflow-settings'],
    queryFn: () => api<WorkflowSettings>('/api/workflow-settings'),
  });
}

export function useEnvironment() {
  return useQuery({
    queryKey: ['environment'],
    queryFn: () => api<EnvironmentSettings>('/api/environment'),
  });
}

export function useNotificationSettings() {
  return useQuery({
    queryKey: ['notification-settings'],
    queryFn: () => api<NotificationSettingsView>('/api/notifications/settings'),
  });
}

export function useNotificationDeliveries(limit = 50) {
  return useQuery({
    queryKey: ['notification-deliveries', limit],
    queryFn: () =>
      api<{ deliveries: NotificationDeliveryView[] }>(
        `/api/notifications/deliveries?limit=${encodeURIComponent(String(limit))}`,
      ),
  });
}

export function useUpdateNotificationSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (update: NotificationSettingsUpdate) =>
      api<NotificationSettingsView>('/api/notifications/settings', {
        method: 'PUT',
        body: update,
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(['notification-settings'], data);
      void queryClient.invalidateQueries({ queryKey: ['notification-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['notification-deliveries', 50] });
    },
  });
}

export function useTestNotification() {
  return useMutation({
    mutationFn: (channelId: string) =>
      api<NotificationTestResult>(
        `/api/notifications/channels/${encodeURIComponent(channelId)}/test`,
        { method: 'POST', body: {} },
      ),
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

/**
 * One global SSE connection invalidates every cached query. SSE events are
 * only invalidation hints; components refetch the authoritative API state.
 */
export function useGlobalStream(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let source: EventSource | null = null;
    let disposed = false;
    const open = () => {
      source?.close();
      source = null;
      reportStreamSignal({ kind: 'connecting' });
      try {
        source = new EventSource('/api/stream');
        source.onopen = () => {
          // Only a reconnect refetches: the first connect is already covered by
          // the queries themselves firing on mount.
          const reconnected = hasStreamBeenLive();
          reportStreamSignal({ kind: 'open' });
          if (reconnected) void queryClient.invalidateQueries();
        };
        source.onmessage = (event) => {
          reportStreamSignal({ kind: 'message', data: String(event.data) });
          void queryClient.invalidateQueries();
        };
        source.onerror = () => {
          // EventSource reconnects on its own; the readyState tells "retrying"
          // apart from "gave up" so the board can say Reconnecting… vs Offline.
          reportStreamSignal({
            kind: 'error',
            readyState: source?.readyState ?? EVENT_SOURCE_CLOSED,
          });
        };
      } catch {
        source = null;
        reportStreamSignal({ kind: 'error', readyState: EVENT_SOURCE_CLOSED });
      }
    };
    open();
    const unbind = bindStreamOpener(open);
    // A workspace switch reconnects the stream so the connection binds to the
    // new current workspace on the server.
    const unsubscribe = workspaceEpochStore.subscribe(() => {
      if (!disposed) open();
    });
    return () => {
      disposed = true;
      unbind();
      unsubscribe();
      source?.close();
    };
  }, [queryClient]);
}


// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export interface TriggerListResponse {
  triggers: TriggerSummaryView[];
  meta: TriggerListMeta;
}

export function useTriggers() {
  return useQuery({
    queryKey: ['triggers'],
    queryFn: () => api<TriggerListResponse>('/api/triggers'),
  });
}

export function useTrigger(id: string) {
  return useQuery({
    queryKey: ['trigger', id],
    queryFn: () => api<TriggerDetailView>(`/api/triggers/${encodeURIComponent(id)}`),
    enabled: !!id,
  });
}

export function useTriggerActivity(
  id: string,
  params: { view: 'all' | 'created' | 'not_run'; limit: number; offset: number },
) {
  return useQuery({
    queryKey: ['trigger-activity', id, params.view, params.limit, params.offset],
    queryFn: () =>
      api<TriggerActivityPage>(
        `/api/triggers/${encodeURIComponent(id)}/activity?view=${params.view}&limit=${params.limit}&offset=${params.offset}`,
      ),
    enabled: !!id,
  });
}

export interface SchedulePreviewState {
  data?: TriggerPreviewResponse;
  error?: unknown;
  isFetching: boolean;
  /** The server could not answer (5xx / 400 shape errors / offline). */
  unavailable: boolean;
  /** Field-level validation error from a 422 response, when present. */
  fieldError: { field: string; reason: string | null; message: string } | null;
}

export function useSchedulePreview(schedule: ScheduleTriggerConfig | null): SchedulePreviewState {
  const [debounced, setDebounced] = useState<ScheduleTriggerConfig | null>(schedule);
  useEffect(() => {
    if (schedule === null) {
      setDebounced(null);
      return undefined;
    }
    const handle = setTimeout(() => setDebounced(schedule), 300);
    return () => clearTimeout(handle);
  }, [schedule]);
  const query = useQuery({
    queryKey: ['trigger-preview', JSON.stringify(debounced)],
    queryFn: () =>
      api<TriggerPreviewResponse>('/api/triggers/preview-schedule', {
        method: 'POST',
        body: { schedule: debounced },
      }),
    enabled: debounced !== null,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
  const error = query.error;
  const fieldError =
    error instanceof ApiClientError && error.status === 422 && (error.details as { field?: unknown })?.field
      ? {
          field: String((error.details as { field: unknown }).field),
          reason: ((error.details as { reason?: unknown }).reason as string | undefined) ?? null,
          message: error.message,
        }
      : null;
  const unavailable =
    Boolean(error) && !(error instanceof ApiClientError && error.status === 422);
  return {
    ...(query.data ? { data: query.data } : {}),
    ...(error ? { error } : {}),
    isFetching: query.isFetching,
    unavailable,
    fieldError,
  };
}

export function useCreateTrigger() {
  const queryClient = useQueryClient();
  return useMutation<TriggerDetailView, ApiClientError, TriggerCreateBody>({
    mutationFn: (body) =>
      api<TriggerDetailView>('/api/triggers', { method: 'POST', body }),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: ['triggers'] });
      void queryClient.invalidateQueries({ queryKey: ['trigger', view.id] });
    },
  });
}

export function useUpdateTrigger(id: string) {
  const queryClient = useQueryClient();
  return useMutation<TriggerDetailView, ApiClientError, TriggerUpdateBody & { revision: number }>({
    mutationFn: ({ revision, ...body }) =>
      api<TriggerDetailView>(`/api/triggers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body,
        ifMatch: revision,
      }),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: ['triggers'] });
      void queryClient.invalidateQueries({ queryKey: ['trigger', view.id] });
    },
  });
}

export function useSetTriggerEnabled(id: string) {
  const queryClient = useQueryClient();
  return useMutation<TriggerDetailView, ApiClientError, { enabled: boolean; revision: number }>({
    mutationFn: ({ enabled, revision }) =>
      api<TriggerDetailView>(
        `/api/triggers/${encodeURIComponent(id)}/${enabled ? 'resume' : 'pause'}`,
        { method: 'POST', body: {}, ifMatch: revision },
      ),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: ['triggers'] });
      void queryClient.invalidateQueries({ queryKey: ['trigger', view.id] });
    },
  });
}

export function useDeleteTrigger() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true }, ApiClientError, { id: string; revision: number }>({
    mutationFn: ({ id, revision }) =>
      api<{ ok: true }>(`/api/triggers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        body: {},
        ifMatch: revision,
      }),
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['triggers'] });
      void queryClient.removeQueries({ queryKey: ['trigger', variables.id] });
      void queryClient.removeQueries({ queryKey: ['trigger-activity', variables.id] });
    },
  });
}

export function useRunTriggerNow(id: string) {
  const queryClient = useQueryClient();
  return useMutation<
    { project_id: string; activity: TriggerActivityView },
    ApiClientError,
    { revision: number }
  >({
    mutationFn: ({ revision }) =>
      api<{ project_id: string; activity: TriggerActivityView }>(
        `/api/triggers/${encodeURIComponent(id)}/run-now`,
        { method: 'POST', body: {}, ifMatch: revision },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['triggers'] });
      void queryClient.invalidateQueries({ queryKey: ['trigger', id] });
      void queryClient.invalidateQueries({ queryKey: ['trigger-activity', id] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}
