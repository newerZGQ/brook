import { z } from 'zod';

/**
 * A persisted "owner action request": an agent asks the project owner to do
 * something outside the workflow (for example review and merge a pull
 * request). It is the external-action sibling of `AgentQuestion`: stored per
 * agent under `progress/owner-requests/<agentId>.json`, projected into the
 * single owner-attention dimension (`owner_action_required`) and never part of
 * the agent state machine.
 *
 * `title` and `message` are agent-authored free text with the same trust level
 * as a question: single line and bounded. `url` is optional and must be an
 * http/https URL without userinfo.
 */

export const OWNER_REQUEST_ID_MAX = 200;
export const OWNER_REQUEST_TITLE_MAX = 500;
export const OWNER_REQUEST_MESSAGE_MAX = 2000;
export const OWNER_REQUEST_URL_MAX = 2000;

export const ownerRequestStatusSchema = z.enum(['open', 'resolved', 'closed']);
export type OwnerRequestStatus = z.infer<typeof ownerRequestStatusSchema>;

/**
 * `owner` is reserved: the MVP has no owner-acknowledge action (owner requests
 * disappear when resolved by `agent` or the round ends).
 */
export const ownerRequestResolvedBySchema = z.enum(['owner', 'agent', 'round_end']);
export type OwnerRequestResolvedBy = z.infer<typeof ownerRequestResolvedBySchema>;

export const ownerRequestSchema = z.object({
  schema: z.literal('owner-request/v1'),
  id: z.string().min(1).max(OWNER_REQUEST_ID_MAX),
  agent_id: z.string().min(1),
  round: z.number().int().nonnegative(),
  attempt_id: z.string().min(1),
  title: z.string().min(1).max(OWNER_REQUEST_TITLE_MAX),
  message: z.string().min(1).max(OWNER_REQUEST_MESSAGE_MAX),
  /** Optional external http/https link the owner should open. */
  url: z.string().max(OWNER_REQUEST_URL_MAX).nullable().default(null),
  created_at: z.string(),
  status: ownerRequestStatusSchema,
  resolved_at: z.string().nullable().default(null),
  resolved_by: ownerRequestResolvedBySchema.nullable().default(null),
});
export type OwnerRequest = z.infer<typeof ownerRequestSchema>;

/** Collapse all whitespace runs (including newlines) into single spaces and trim. */
export function singleLineText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Single-line, trimmed free text truncated to at most `maxChars` characters. */
export function normalizeOwnerRequestText(value: unknown, maxChars: number): string {
  const text = singleLineText(value);
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return '…'.slice(0, maxChars);
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * Validate an optional external link: only http/https, no userinfo
 * (`user:pass@host`), no whitespace/control characters, bounded length.
 * Returns the trimmed original URL (not re-serialized) or null when invalid.
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > OWNER_REQUEST_URL_MAX) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  return text;
}
