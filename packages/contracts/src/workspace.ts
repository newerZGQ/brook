import { z } from 'zod';

/**
 * A workspace is the isolation unit of one deployment. It is unrelated to
 * Brook's existing "project" (projects.json / projects/<prj_id>/ / /api/projects),
 * which keeps its own ids (`prj_*`) and schema (`project/v1`).
 */
export const WORKSPACE_DEFAULT_ID = 'ws_default';
export const WORKSPACE_ID_RE = /^ws_[a-z0-9]{1,40}$/;
export const WORKSPACE_NAME_MAX_LENGTH = 60;

export const workspaceStatusSchema = z.enum(['active', 'archived']);
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

export const workspaceEntrySchema = z.object({
  id: z.string().regex(WORKSPACE_ID_RE),
  name: z.string().trim().min(1).max(WORKSPACE_NAME_MAX_LENGTH),
  createdAt: z.string(),
  status: workspaceStatusSchema.default('active'),
});
export type WorkspaceEntry = z.infer<typeof workspaceEntrySchema>;

/** `workspaces-index.yaml` (deployment level). */
export const workspaceRegistrySchema = z.object({
  schema: z.literal('workspace-registry/v1').default('workspace-registry/v1'),
  defaultWorkspace: z.string().regex(WORKSPACE_ID_RE).default(WORKSPACE_DEFAULT_ID),
  current: z.string().regex(WORKSPACE_ID_RE),
  workspaces: z.array(workspaceEntrySchema).min(1),
});
export type WorkspaceRegistryFile = z.infer<typeof workspaceRegistrySchema>;

/** `workspaces/<id>/workspace.yaml` */
export const workspaceMetaSchema = z.object({
  schema: z.literal('workspace/v1').default('workspace/v1'),
  id: z.string().regex(WORKSPACE_ID_RE),
  name: z.string().trim().min(1).max(WORKSPACE_NAME_MAX_LENGTH),
  createdAt: z.string(),
  copiedFrom: z.string().regex(WORKSPACE_ID_RE).optional(),
});
export type WorkspaceMeta = z.infer<typeof workspaceMetaSchema>;

/** Summary returned to the UI: never contains a disk path or config content. */
export const workspaceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: workspaceStatusSchema,
  createdAt: z.string(),
  current: z.boolean(),
});
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;

export const workspaceListResponseSchema = z.object({
  current: z.string(),
  workspaces: z.array(workspaceSummarySchema),
});
export type WorkspaceListResponse = z.infer<typeof workspaceListResponseSchema>;

export const workspaceResponseSchema = z.object({
  workspace: workspaceSummarySchema,
  workspaces: z.array(workspaceSummarySchema),
});
export type WorkspaceResponse = z.infer<typeof workspaceResponseSchema>;

export const createWorkspaceBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'workspace name is required')
    .max(WORKSPACE_NAME_MAX_LENGTH, `workspace name must be at most ${WORKSPACE_NAME_MAX_LENGTH} characters`),
  copyAssetsFrom: z.string().regex(WORKSPACE_ID_RE).optional(),
});
export type CreateWorkspaceBody = z.infer<typeof createWorkspaceBodySchema>;

export const setCurrentWorkspaceBodySchema = z.object({
  workspaceId: z.string().min(1),
});
export type SetCurrentWorkspaceBody = z.infer<typeof setCurrentWorkspaceBodySchema>;
