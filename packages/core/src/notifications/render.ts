import type {
  FailureReason,
  GateBlockedReason,
  NotificationChannelCapabilities,
  NotificationKind,
  WaitingReason,
} from '@brook/contracts';
import { safeHttpUrl } from '@brook/contracts';
import type { AttentionItem, AttentionItemKind } from '../attention.js';
import type { NotificationDetailFact, OutboundNotification } from './spi.js';

/** Short, human-readable labels (whitelisted notification fields). */
const KIND_LABELS: Record<AttentionItemKind, string> = {
  agent_question: '需要回答',
  owner_action_required: '需要你处理',
  review_due: '等待评审',
  draft_ready: '草稿待提交',
  owner_work_required: '需要你完成',
  gate_blocked: '等待你决定',
  agent_failed: '节点失败',
  waiting_for_worker: '等待 worker',
};

export function kindLabel(kind: NotificationKind): string {
  return KIND_LABELS[kind] ?? kind;
}

/** Fixed wording for each failure reason enum (never free text). */
const FAILURE_REASON_LABELS: Record<FailureReason, string> = {
  rejected: '评审被驳回',
  aborted_by_owner: '被 owner 停止',
  dispatch_cancelled: '等待被取消',
  missing_inputs: '缺少所需输入',
  missing_outputs: '缺少声明的产出',
  agent_failed: '节点执行失败',
  loop_stopped: '循环段被停止',
};

const GATE_BLOCKED_LABELS: Record<GateBlockedReason, string> = {
  max_returns_reached: '达到最大退回次数',
  coordinator_unavailable: '没有可用的 coordinator',
  coordinator_no_decision: 'coordinator 没有给出决策',
  coordinator_noop: 'coordinator 决定不再重试',
  invalid_target: '重试目标无效',
  owner_stopped: '被 owner 停止',
};

const WAITING_REASON_LABELS: Record<WaitingReason, string> = {
  worker_unavailable: '没有可用的 worker',
};

function reasonText<T extends string>(
  labels: Record<T, string> | undefined,
  reason: T | null | undefined,
  fallback: string,
): string {
  if (!reason) return fallback;
  const label = labels?.[reason];
  return label ? `${label}（${reason}）` : reason;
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
    case 'owner_action_required':
      return detail.message;
    case 'review_due':
      return detail.aiDraft
        ? '节点已完成本轮工作，等待你评审。AI 已产出草稿。'
        : detail.automatedWorker
          ? '节点已完成本轮工作，等待你评审。'
          : '节点没有自动化 worker，等待你完成本轮工作并评审。';
    case 'draft_ready':
      return 'AI 草稿已完成，等待你检查并提交。';
    case 'owner_work_required':
      return '节点没有自动化 worker，等待你完成本轮工作并提交。';
    case 'gate_blocked':
      return `节点在 coordinator gate 阻塞（原因：${detail.blockedReason}），等待你的决定。`;
    case 'agent_failed':
      return `节点失败（原因：${detail.failureReason ?? 'agent_failed'}），coordinator 已不再自动重试。`;
    case 'waiting_for_worker':
      return `节点在等待可用的 worker（${detail.waitingReason ?? 'worker_unavailable'}）。`;
    default:
      return '';
  }
}

/**
 * The richer, text-only part of a notification: what the state means and what
 * the owner can do about it. Still whitelisted — only enums (turned into fixed
 * wording), fixed sentences and the already-minimized question text; the owner
 * can only act inside Brook, so every action hint points there.
 */
export function detailFacts(
  item: AttentionItem,
  subjectMaxChars = 200,
): NotificationDetailFact[] {
  const detail = item.detail;
  switch (detail.kind) {
    case 'agent_question':
      return [
        {
          label: '当前状态',
          value: `节点在等待你回答问题（第 ${item.round} 轮），回答后会继续这一轮。`,
        },
        {
          label: '处理方式',
          value: '在 Brook 的 Inbox 或节点页回答它；直接回复本邮件不会被处理。',
        },
      ];
    case 'owner_action_required':
      return [
        { label: '需要你处理', value: detail.title, maxChars: subjectMaxChars },
        {
          label: '处理方式',
          value: detail.url
            ? '请打开下面的链接处理；也可以在 Brook 的 Inbox 中查看该请求。'
            : '在 Brook 的 Inbox 中查看并处理该请求；本邮件只做通知。',
        },
      ];
    case 'review_due':
      return [
        {
          label: '当前状态',
          value: detail.aiDraft
            ? `AI 已完成第 ${item.round} 轮草稿，等待你评审。`
            : detail.automatedWorker
              ? `节点已完成第 ${item.round} 轮工作，等待你评审。`
              : `节点没有自动化 worker，第 ${item.round} 轮工作需要你完成后评审。`,
        },
        {
          label: '处理方式',
          value: '在 Brook 里打开该节点评审并 Approve 或 Reject；本邮件只做通知。',
        },
      ];
    case 'draft_ready':
      return [
        {
          label: '当前状态',
          value: `AI 草稿已完成（第 ${item.round} 轮），等待你检查并提交。`,
        },
        {
          label: '处理方式',
          value: '在 Brook 里打开该节点检查草稿并提交本轮内容；本邮件只做通知。',
        },
      ];
    case 'owner_work_required':
      return [
        {
          label: '当前状态',
          value: `节点没有自动化 worker，第 ${item.round} 轮工作需要你亲自完成。`,
        },
        {
          label: '处理方式',
          value: '在 Brook 里打开该节点完成本轮工作并提交；本邮件只做通知。',
        },
      ];
    case 'gate_blocked':
      return [
        {
          label: '阻塞原因',
          value: reasonText(GATE_BLOCKED_LABELS, detail.blockedReason, 'coordinator gate 已阻塞'),
        },
        {
          label: '处理方式',
          value:
            'gate 已停下等你决定：在 Brook 里打开该节点，接受放行 / 再给一次退回机会 / 停止节点。',
        },
      ];
    case 'agent_failed':
      return [
        {
          label: '失败原因',
          value: reasonText(FAILURE_REASON_LABELS, detail.failureReason, '节点执行失败'),
        },
        {
          label: '处理方式',
          value: 'coordinator 已不再自动重试；在 Brook 里决定 Retry 还是 Stop。',
        },
      ];
    case 'waiting_for_worker':
      return [
        {
          label: '等待原因',
          value: reasonText(WAITING_REASON_LABELS, detail.waitingReason, '没有可用的 worker'),
        },
        {
          label: '处理方式',
          value: '在 Brook 里查看 worker 状态，或取消这次等待。',
        },
      ];
    default:
      return [];
  }
}

export function buildOutboundNotification(input: {
  item: AttentionItem;
  channelId: string;
  capabilities: NotificationChannelCapabilities;
  publicBaseUrl: string;
  summaryMaxChars: number;
  /** Cap for the owner-request title fact; defaults to the policy default. */
  subjectMaxChars?: number;
}): OutboundNotification {
  const { item, channelId, capabilities, publicBaseUrl, summaryMaxChars } = input;
  const subjectMaxChars = input.subjectMaxChars ?? 200;
  const effective = Math.max(1, Math.min(summaryMaxChars, capabilities.maxBodyChars));
  const normalized = summarySource(item).replace(/\s+/g, ' ').trim();
  const summary = truncateText(normalized, effective);
  const link = buildNotificationLink(publicBaseUrl, item.projectId, item.agentId);
  const detailUrl =
    item.detail.kind === 'owner_action_required' ? item.detail.url : undefined;
  const actionUrl = safeHttpUrl(item.url ?? detailUrl);
  const details = detailFacts(item, subjectMaxChars).map((fact) => {
    const cap = Math.max(
      1,
      Math.min(fact.maxChars ?? effective, capabilities.maxBodyChars),
    );
    return {
      label: fact.label,
      value: truncateText(fact.value.replace(/\s+/g, ' ').trim(), cap),
    };
  });
  return {
    deliveryKey: `${item.itemId}:${channelId}`,
    itemId: item.itemId,
    kind: item.kind,
    projectName: item.projectName,
    agentTitle: item.agentTitle,
    round: item.round,
    summary,
    details,
    ...(link ? { link } : {}),
    ...(actionUrl ? { actionUrl } : {}),
    createdAt: item.createdAt,
  };
}
