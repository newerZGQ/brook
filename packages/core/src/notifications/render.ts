import type { NotificationChannelCapabilities, NotificationKind } from '@brook/contracts';
import type { AttentionItem } from './attention.js';
import type { OutboundNotification } from './spi.js';

/** Short, human-readable labels (whitelisted notification fields). */
const KIND_LABELS: Record<NotificationKind, string> = {
  agent_question: '需要回答',
  review_due: '等待评审',
  draft_ready: '草稿待提交',
  agent_failed: '节点失败',
  waiting_for_worker: '等待 worker',
};

export function kindLabel(kind: NotificationKind): string {
  return KIND_LABELS[kind] ?? kind;
}

/** Truncate to at most `maxChars` characters, ending with `…` when shortened. */
export function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * Deep link to the Brook UI page for the item. Empty `publicBaseUrl` means no
 * link at all (notifications are still sent).
 */
export function buildNotificationLink(
  publicBaseUrl: string,
  projectId: string,
  agentId: string,
): string | undefined {
  const base = publicBaseUrl.trim().replace(/\/+$/, '');
  if (!base) return undefined;
  return `${base}/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}`;
}

/**
 * Whitelisted summary source for one attention item. This is the only place
 * free text can enter a notification, and only `question.question` is free
 * text: failure notifications carry just the reason enum and fixed wording.
 */
export function summarySource(item: AttentionItem): string {
  const detail = item.detail;
  switch (detail.kind) {
    case 'agent_question':
      return `问题：${detail.questionText}`;
    case 'review_due':
      return `节点已完成本轮工作，等待你评审。${detail.aiDraft ? 'AI 已产出草稿。' : ''}`;
    case 'draft_ready':
      return 'AI 草稿已完成，等待你检查并提交。';
    case 'agent_failed':
      return `节点失败（原因：${detail.failureReason ?? 'agent_failed'}），coordinator 已不再自动重试。`;
    case 'waiting_for_worker':
      return `节点在等待可用的 worker（${detail.waitingReason ?? 'worker_unavailable'}）。`;
    default:
      return '';
  }
}

export function buildOutboundNotification(input: {
  item: AttentionItem;
  channelId: string;
  capabilities: NotificationChannelCapabilities;
  publicBaseUrl: string;
  summaryMaxChars: number;
}): OutboundNotification {
  const { item, channelId, capabilities, publicBaseUrl, summaryMaxChars } = input;
  const effective = Math.max(1, Math.min(summaryMaxChars, capabilities.maxBodyChars));
  const normalized = summarySource(item).replace(/\s+/g, ' ').trim();
  const summary = truncateText(normalized, effective);
  const link = buildNotificationLink(publicBaseUrl, item.projectId, item.agentId);
  return {
    deliveryKey: `${item.itemId}:${channelId}`,
    itemId: item.itemId,
    kind: item.kind,
    projectName: item.projectName,
    agentTitle: item.agentTitle,
    round: item.round,
    summary,
    ...(link ? { link } : {}),
    createdAt: item.createdAt,
  };
}
