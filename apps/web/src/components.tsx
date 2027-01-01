import {
  useEffect,
  useId,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { CloseIcon, IconButton, StatusIcon as ProjectStatusIcon } from './icons';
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

export { IconButton, type IconButtonProps } from './icons';
export { CountBadge } from './icons';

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

export function ProjectStatusBadge({
  status,
  icon = true,
}: {
  status: ProjectStatus;
  icon?: boolean;
}) {
  return (
    <span className={`badge status-${status}`}>
      {icon && <ProjectStatusIcon status={status} size={14} />}
      {agentStatusLabels[status]}
    </span>
  );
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
      {(action || onRetry || onDismiss) && (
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
      )}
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
      <span className="loading-spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

/** Tone-tinted status glyph wrapper used by trigger activity rows. */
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

/**
 * Label + control + supporting text. The error sits right under the control
 * and the hint stays visible below it, so a format reminder is never lost at
 * the moment a value turns invalid. Callers keep the field quiet until the
 * owner actually edits or submits (no message on an untouched empty field:
 * that used to appear on blur and push the next control out of a click).
 */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error && <span className="field-error">{error}</span>}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/**
 * One titled block of a long form: the same surface as `.card`, but the title
 * lives in normal flow (`h2` + description) instead of a fieldset `legend`,
 * which painted on the block border and overlapped the first row of controls.
 */
export function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="form-section">
      <div className="form-section-head">
        <h2>{title}</h2>
        {description && <p className="form-section-description">{description}</p>}
      </div>
      <div className="form-section-body">{children}</div>
    </section>
  );
}

/**
 * A block inside a `FormSection` (or another `FormGroup`), separated by a rule
 * so that related controls sit together and unrelated ones are visibly apart.
 */
export function FormGroup({
  title,
  description,
  children,
}: {
  title?: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const headed = Boolean(title || description);
  return (
    <div className="form-group">
      {headed && (
        <div className="form-group-head">
          {title && <h3>{title}</h3>}
          {description && <p className="form-group-description">{description}</p>}
        </div>
      )}
      <div className="form-group-body">{children}</div>
    </div>
  );
}

/**
 * Radio/checkbox group. Carries the group semantics with `role="radiogroup"`
 * and a visible label, so the options no longer borrow `.checkbox` (12px,
 * nowrap) and the group has no legend to collide with.
 */
export function ChoiceGroup({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="choice-group" role="radiogroup" aria-label={label}>
      <span className="field-label">{label}</span>
      <div className="choice-row">{children}</div>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

/** One option of a `ChoiceGroup`. Disabled options keep a readable label. */
export function ChoiceOption({
  children,
  disabled,
  ...input
}: {
  children: ReactNode;
  disabled?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'children'>) {
  return (
    <label className={`choice${disabled ? ' disabled' : ''}`}>
      <input type="radio" {...input} disabled={disabled} />
      <span>{children}</span>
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
