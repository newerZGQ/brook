import type { ReactNode } from 'react';

export interface IconProps {
  size?: number;
}

/**
 * The single source of icons for the whole web app. Every glyph is decorative
 * (`aria-hidden` + `focusable="false"`): the surrounding control carries the
 * accessible name.
 */
function Icon({ size = 16, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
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

export function PlayIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M5.5 3.5 12 8l-6.5 4.5V3.5Z" />
    </Icon>
  );
}

export function PauseIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M6 3.5v9M10 3.5v9" />
    </Icon>
  );
}

export function TrashIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3.5M9.2 7v3.5" />
    </Icon>
  );
}

export function EditIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M10.5 2.8 13.2 5.5 6 12.7l-3.4.7.7-3.4 6.2-6.2Z" />
    </Icon>
  );
}

export function CloseIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function PlusIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M8 3.5v9M3.5 8h9" />
    </Icon>
  );
}

export function MoreDotsIcon({ size }: IconProps = {}) {
  return (
    <svg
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

export function BackIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M9.5 3.5 5 8l4.5 4.5" />
    </Icon>
  );
}

export function RefreshIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.8v2.6h-2.6" />
    </Icon>
  );
}

export function FilterIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M2.5 3.5h11L9.5 8.2v4.3l-3 1.5V8.2L2.5 3.5Z" />
    </Icon>
  );
}

export function DuplicateIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <rect x="2.5" y="2.5" width="8" height="8" rx="1.5" />
      <path d="M5.5 13.5h6.5a1.5 1.5 0 0 0 1.5-1.5V5.5" />
    </Icon>
  );
}

export function FailedIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function PassedIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M3.5 8.5l3 3 6-6.5" />
    </Icon>
  );
}

export function StoppedIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
    </Icon>
  );
}

export function NotRunIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <circle cx="8" cy="8" r="5" />
    </Icon>
  );
}

export function ChevronDownIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </Icon>
  );
}

/** Schedule trigger source: a clock face. */
export function ScheduleIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.8V8l2.2 1.4" />
    </Icon>
  );
}

/** GitHub event trigger source: a branch node (not a brand mark). */
export function GitHubEventIcon({ size }: IconProps = {}) {
  return (
    <Icon size={size}>
      <circle cx="4.5" cy="4" r="1.6" />
      <circle cx="4.5" cy="12" r="1.6" />
      <circle cx="11.5" cy="7.5" r="1.6" />
      <path d="M4.5 5.6v4.8M9.9 7.5H7.2a2.7 2.7 0 0 0-2.7 2.7" />
    </Icon>
  );
}

/** Opens the conversations drawer (narrow toolbar). */
export function ConversationListIcon() {
  return (
    <svg
      className="shell-toolbar-icon"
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
export function SidebarPanelIcon() {
  return (
    <svg
      className="shell-toolbar-icon"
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
export function ToolbarMoreIcon() {
  return (
    <svg
      className="shell-toolbar-icon"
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
export function SessionRunningIcon() {
  return (
    <svg
      className="conversations-list-running-icon conversations-list-running-icon-spin"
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
export function ProjectRunningIcon() {
  return (
    <svg
      className="conversations-list-running-icon"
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
