/**
 * The single source for icons and icon-only controls across the web app
 * (UI-R-44 / UI-R-45 / UI-R-69).
 *
 * Every glyph is decorative: the SVG carries `aria-hidden="true"` and
 * `focusable="false"`, and the surrounding control / wrapper owns the
 * accessible name. Interactive controls use the existing global `.icon-button`
 * class; its light-theme `color` is overridden per page scope where needed.
 */
import type { ComponentType, ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import type { ProjectStatus } from '@brook/contracts';

export interface IconProps {
  size?: number;
  className?: string;
}

function Icon({ size = 16, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Play / resume a run or a trigger. */
export function PlayIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M5.5 3.5 12 8l-6.5 4.5V3.5Z" />
    </Icon>
  );
}

/** Pause live updates / pause a trigger / paused bucket. */
export function PauseIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M6 3.5v9M10 3.5v9" />
    </Icon>
  );
}

export function TrashIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3.5M9.2 7v3.5" />
    </Icon>
  );
}

export function EditIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M10.5 2.8 13.2 5.5 6 12.7l-3.4.7.7-3.4 6.2-6.2Z" />
    </Icon>
  );
}

/** Close a dialog / clear search / clear filter. */
export function CloseIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function PlusIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M8 3.5v9M3.5 8h9" />
    </Icon>
  );
}

export function MoreDotsIcon({ size, className }: IconProps = {}) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width={size ?? 16}
      height={size ?? 16}
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
    </svg>
  );
}

export function BackIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M9.5 3.5 5 8l4.5 4.5" />
    </Icon>
  );
}

/** Manual refresh / connecting / reconnecting. */
export function RefreshIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.8v2.6h-2.6" />
    </Icon>
  );
}

export function FilterIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M2.5 3.5h11L9.5 8.2v4.3l-3 1.5V8.2L2.5 3.5Z" />
    </Icon>
  );
}

export function DuplicateIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <rect x="2.5" y="2.5" width="8" height="8" rx="1.5" />
      <path d="M5.5 13.5h6.5a1.5 1.5 0 0 0 1.5-1.5V5.5" />
    </Icon>
  );
}

/** Failed project / offline connection / agent_failed kind. */
export function FailedIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

/** Passed project / passed bucket. */
export function PassedIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M3.5 8.5l3 3 6-6.5" />
    </Icon>
  );
}

export function StoppedIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
    </Icon>
  );
}

/** Not started project / not started bucket. */
export function NotRunIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="8" cy="8" r="5" />
    </Icon>
  );
}

export function ChevronDownIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </Icon>
  );
}

/** Decorative row chevron. */
export function ChevronRightIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M6.2 3.6L10.6 8l-4.4 4.4" />
    </Icon>
  );
}

/** Collapse / expand a side panel or rail (points left). */
export function ChevronLeftIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M9.8 3.6L5.4 8l4.4 4.4" />
    </Icon>
  );
}

/** Running project / running bucket. */
export function RunningIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M6.6 5.4L10.6 8l-4 2.6z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** Live connection (registered as SignalIcon; three bars). */
export function SignalIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <rect x="2.4" y="10" width="2.4" height="3.6" rx="0.6" fill="currentColor" stroke="none" />
      <rect x="6.8" y="6.8" width="2.4" height="6.8" rx="0.6" fill="currentColor" stroke="none" />
      <rect x="11.2" y="3.4" width="2.4" height="10.2" rx="0.6" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** agent_question kind. */
export function QuestionIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M6.1 6.4a1.9 1.9 0 1 1 2.9 1.6c-.6.4-1 .8-1 1.5" />
      <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** owner_action_required kind: an external action link. */
export function ActionIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M8.6 3.6h3.8v3.8M12.4 3.6 7.2 8.8" />
      <path d="M11.6 9.4v3H3.6v-8h3" />
    </Icon>
  );
}

/** review_due / draft_ready / gate_blocked kinds. */
export function GateIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <path d="M8 2.4l5.6 5.6L8 13.6 2.4 8z" />
      <rect x="6.4" y="6.4" width="3.2" height="3.2" />
    </Icon>
  );
}

/** Leading search decoration in a filter input. */
export function SearchIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2l3.4 3.4" />
    </Icon>
  );
}

/** Schedule trigger source: a clock face. */
export function ScheduleIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.8V8l2.2 1.4" />
    </Icon>
  );
}

/** GitHub event trigger source: a branch node (not a brand mark). */
export function GitHubEventIcon({ size, className }: IconProps = {}) {
  return (
    <Icon size={size} className={className}>
      <circle cx="4.5" cy="4" r="1.6" />
      <circle cx="4.5" cy="12" r="1.6" />
      <circle cx="11.5" cy="7.5" r="1.6" />
      <path d="M4.5 5.6v4.8M9.9 7.5H7.2a2.7 2.7 0 0 0-2.7 2.7" />
    </Icon>
  );
}

/** Opens the conversations drawer (narrow toolbar). */
export function ConversationListIcon({ className }: IconProps = {}) {
  return (
    <svg
      className={className ? `shell-toolbar-icon ${className}` : 'shell-toolbar-icon'}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.5 4h11M2.5 8h11M2.5 12h11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Opens the right sidebar (project information). */
export function SidebarPanelIcon({ className }: IconProps = {}) {
  return (
    <svg
      className={className ? `shell-toolbar-icon ${className}` : 'shell-toolbar-icon'}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="2"
        y="2.75"
        width="12"
        height="10.5"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M10 2.75v10.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** Opens the More panel. */
export function ToolbarMoreIcon({ className }: IconProps = {}) {
  return (
    <svg
      className={className ? `shell-toolbar-icon ${className}` : 'shell-toolbar-icon'}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
    </svg>
  );
}

/** The conversation (its assistant turn) is still running: a spinning arc. */
export function SessionRunningIcon({ className }: IconProps = {}) {
  return (
    <svg
      className={
        className
          ? `conversations-list-running-icon conversations-list-running-icon-spin ${className}`
          : 'conversations-list-running-icon conversations-list-running-icon-spin'
      }
      viewBox="0 0 16 16"
      width="11"
      height="11"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="2"
      />
      <path
        d="M8 2a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A related project is running: a play mark inside a ring. */
export function ProjectRunningIcon({ className }: IconProps = {}) {
  return (
    <svg
      className={
        className
          ? `conversations-list-running-icon ${className}`
          : 'conversations-list-running-icon'
      }
      viewBox="0 0 16 16"
      width="11"
      height="11"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6.5 5.2 10.7 8 6.5 10.8V5.2Z" fill="currentColor" />
    </svg>
  );
}

export interface IconButtonProps {
  /** Action-shaped accessible name (UI-R-31): never the glyph shape. */
  label: string;
  title?: string;
  /** Glyph passed as a prop (board controls) or as children (Modal / More). */
  icon?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  expanded?: boolean;
  controls?: string;
  haspopup?: 'dialog' | 'menu';
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}

/**
 * Icon-only button. Every instance carries an action-shaped `aria-label` and a
 * `title`, and stays a 44x44 touch target. `title` falls back to `label` when
 * the caller only provides the accessible name.
 */
export function IconButton({
  label,
  title,
  icon,
  children,
  onClick,
  disabled,
  loading,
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
      className={className ? `icon-button ${className}` : 'icon-button'}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      disabled={Boolean(disabled) || Boolean(loading)}
      aria-disabled={disabled ? true : undefined}
      aria-busy={loading ? true : undefined}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-haspopup={haspopup}
    >
      {icon ?? children}
    </button>
  );
}

/** Icon-only link (same naming contract as IconButton). */
export function IconLink({
  label,
  title,
  icon,
  to,
  className,
}: {
  label: string;
  title: string;
  icon: ReactNode;
  to: string;
  className?: string;
}) {
  return (
    <Link
      className={className ? `icon-button ${className}` : 'icon-button'}
      to={to}
      aria-label={label}
      title={title}
    >
      {icon}
    </Link>
  );
}

const STATUS_GLYPHS: Record<ProjectStatus, ComponentType<IconProps>> = {
  not_run: NotRunIcon,
  running: RunningIcon,
  paused: PauseIcon,
  passed: PassedIcon,
  failed: FailedIcon,
};

/**
 * Status shape for a project status. With `label` the shape is exposed as an
 * image named by the caller; without it the shape is purely decorative (the
 * text beside it already carries the status).
 */
export function StatusIcon({
  status,
  size = 16,
  label,
  className,
}: {
  status: ProjectStatus;
  size?: 14 | 16 | 20;
  label?: string;
  className?: string;
}) {
  const Glyph = STATUS_GLYPHS[status];
  if (label) {
    return (
      <span className={className} role="img" aria-label={label}>
        <Glyph size={size} />
      </span>
    );
  }
  return <Glyph size={size} className={className} />;
}

/** Small numeric badge; hidden when there is nothing to count. */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (!count || count <= 0) return null;
  return (
    <span className={className ? `badge count-badge ${className}` : 'badge count-badge'}>
      {count}
    </span>
  );
}
