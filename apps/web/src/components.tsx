import { useEffect, useId, useRef, type ReactNode, type Ref } from 'react';
import { CloseIcon } from './icons';
import { useRegisterPageTitle } from './shell/pageTitle';
import {
  askUserLevelHints,
  askUserLevelLabels,
  askUserLevelLimit,
  formatAgentStatus,
  agentStatusLabels,
  type AskUserLevel,
  type AgentState,
  type ProjectStatus,
  type ProjectWorkflow,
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

export function AgentStatusBadge({
  agent,
}: {
  agent: Pick<AgentState, 'status' | 'round' | 'phase'> & {
    gate?: AgentState['gate'];
  };
}) {
  return (
    <>
      <span className={`badge status-${agent.status}`}>
        {formatAgentStatus({ status: agent.status, round: agent.round, phase: agent.phase })}
      </span>
      <GateBadge agent={agent} />
    </>
  );
}

/**
 * Coordinator gate badge. Colors alone never carry the meaning: every state
 * also has an icon and a text label so it stays readable in grayscale.
 */
export function GateBadge({
  agent,
}: {
  agent: Pick<AgentState, 'status' | 'phase'> & { gate?: AgentState['gate'] };
}) {
  const gate = agent.gate;
  const role = gate?.role ?? null;
  if (agent.phase !== 'awaiting_gate' && !role) return null;
  const blocked = Boolean(gate?.blocked_reason);
  const icon = role === 'requester' ? '↩' : role === 'target' ? '⟲' : '◌';
  const base =
    role === 'requester'
      ? `Requested upstream change${gate?.peer_agent_id ? ` · waiting for ${gate.peer_agent_id}` : ''}`
      : role === 'target'
        ? `Returned to re-run · ${gate?.returns ?? 0} / ${gate?.max_returns ?? '?'}`
        : 'Awaiting coordinator';
  const label = blocked ? `${base} · waiting for owner (${gate?.blocked_reason})` : base;
  const className = role ? `gate-badge ${role}` : 'gate-badge awaiting';
  // Only a blocked gate announces itself: a live region on every badge would
  // re-announce on each poll. Unblocked badges stay silent for screen readers.
  const liveProps = blocked ? { role: 'status', 'aria-live': 'polite' as const } : {};
  return (
    <span className={`${className}${blocked ? ' blocked' : ''}`} title={label} {...liveProps}>
      <span aria-hidden="true">{blocked ? '!' : icon}</span> {label}
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <span className={`badge status-${status}`}>{agentStatusLabels[status]}</span>;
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
  // The narrow toolbar shows the page title in its centered slot.
  useRegisterPageTitle(typeof title === 'string' ? title : undefined);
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
  onRetry,
  action,
}: {
  message: string | null | undefined;
  onDismiss?: () => void;
  /** Renders the `Try again` text action. */
  onRetry?: () => void;
  /** Extra action such as `Reload` for a stale revision. */
  action?: ReactNode;
}) {
  if (!message) return null;
  return (
    <div className="banner error" role="alert">
      <span>{message}</span>
      <span className="banner-actions">
        {action}
        {onRetry && (
          <button type="button" className="link-button" onClick={onRetry}>
            Try again
          </button>
        )}
        {onDismiss && (
          <button type="button" className="link-button" onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </span>
    </div>
  );
}

/** Text button / link used for the banner actions keeps the shared look. */
export function BannerAction({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="link-button" onClick={onClick}>
      {children}
    </button>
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
  return (
    <div className="loading" role="status" aria-live="polite">
      {label}
    </div>
  );
}

export interface IconButtonProps {
  label: string;
  title?: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  expanded?: boolean;
  controls?: string;
  haspopup?: 'menu' | 'dialog';
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}

/**
 * Icon-only button. Every instance carries an action-shaped `aria-label` and a
 * `title`, and stays a 44x44 touch target.
 */
export function IconButton({
  label,
  title,
  children,
  onClick,
  disabled,
  expanded,
  controls,
  haspopup,
  className,
  buttonRef,
}: IconButtonProps) {
  return (
    <button
      type="button"
      ref={buttonRef}
      className={`icon-button${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={title ?? label}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-haspopup={haspopup}
      aria-disabled={disabled ? true : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function StatusIcon({
  tone,
  children,
}: {
  tone: 'green' | 'red' | 'amber' | 'muted';
  children: ReactNode;
}) {
  return (
    <span className={`status-icon tone-${tone}`} aria-hidden="true">
      {children}
    </span>
  );
}

export function CountBadge({ count }: { count: number }) {
  if (!count || count <= 0) return null;
  return <span className="badge count-badge">{count}</span>;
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
      hint={askUserLevelHints[current]}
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

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Move focus into the dialog (the element marked `data-autofocus`, else the
  // first focusable element) and restore it to the trigger on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    if (dialog) {
      const target =
        dialog.querySelector<HTMLElement>('[data-autofocus]') ??
        dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      target?.focus();
    }
    return () => {
      if (previous && typeof previous.focus === 'function') previous.focus();
    };
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
        (element) => !element.hasAttribute('disabled'),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div className="modal-overlay" role="presentation">
      <div
        ref={dialogRef}
        className={`modal ${wide ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" title="Close" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function PassMethodLabel({ method }: { method: ProjectWorkflow['agents'][number]['pass_method'] }) {
  switch (method) {
    case 'owner_submit':
      return <>Owner submit</>;
    case 'ai_ready':
      return <>Automation ready</>;
    case 'review':
      return <>Review</>;
  }
}
