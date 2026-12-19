import { useEffect, type ReactNode } from 'react';
import {
  askUserLevelHints,
  askUserLevelLabels,
  askUserLevelLimit,
  formatNodeStatus,
  nodeStatusLabels,
  type AskUserLevel,
  type NodeState,
  type ProjectStatus,
  type WorkflowDefinition,
} from '@brook/contracts';

const askUserLevels: AskUserLevel[] = ['off', 'low', 'medium', 'high'];

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function relativeTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return value;
  const seconds = Math.round(diff / 1000);
  if (seconds < 60) return `${Math.max(seconds, 0)}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return formatDateTime(value);
}

export function NodeStatusBadge({
  node,
}: {
  node: Pick<NodeState, 'status' | 'round' | 'phase'>;
}) {
  return (
    <span className={`badge status-${node.status}`}>
      {formatNodeStatus({ status: node.status, round: node.round, phase: node.phase })}
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <span className={`badge status-${status}`}>{nodeStatusLabels[status]}</span>;
}

export function PageHeader({
  title,
  subtitle,
  breadcrumb,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        {breadcrumb && <div className="breadcrumb">{breadcrumb}</div>}
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function ErrorBanner({
  message,
  onDismiss,
}: {
  message: string | null | undefined;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div className="banner error" role="alert">
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="link-button" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}

export function InfoBanner({ children }: { children: ReactNode }) {
  // The banner is a flex row (for dismiss buttons on error banners), so wrap the
  // content in a single child; otherwise inline text and <code> fragments become
  // separate flex items and get spread across the row.
  return (
    <div className="banner info">
      <span>{children}</span>
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="loading">{label}</div>;
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <h2>{title}</h2>
      {children && <div className="empty-description">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function AskUserLevelField({
  value,
  onChange,
}: {
  value: AskUserLevel | undefined;
  onChange: (level: AskUserLevel) => void;
}) {
  const current = value ?? 'off';
  return (
    <Field
      label="Agent questions"
      hint={`${askUserLevelHints[current]} Max per node round: ${askUserLevelLimit(
        current,
      )}. Old definitions without a level are treated as Off.`}
    >
      <select
        value={current}
        onChange={(event) => onChange(event.target.value as AskUserLevel)}
      >
        {askUserLevels.map((level) => (
          <option key={level} value={level}>
            {askUserLevelLabels[level]} — max {askUserLevelLimit(level)} per round
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation">
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function PassMethodLabel({ method }: { method: WorkflowDefinition['nodes'][number]['pass_method'] }) {
  switch (method) {
    case 'owner_submit':
      return <>Owner submit</>;
    case 'ai_ready':
      return <>Worker ready</>;
    case 'review':
      return <>Review</>;
  }
}

export function PassMethodExplanation({
  method,
}: {
  method: WorkflowDefinition['nodes'][number]['pass_method'];
}) {
  switch (method) {
    case 'owner_submit':
      return <>The owner edits the declared outputs and submits them explicitly.</>;
    case 'ai_ready':
      return <>The node passes automatically when its AI or script worker has produced all required outputs.</>;
    case 'review':
      return <>The owner reviews the current content and must Approve it explicitly.</>;
  }
}
