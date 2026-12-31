/**
 * Icon glyphs for the narrow toolbar triggers. Decorative only: every trigger
 * keeps its own `aria-label` / `title`, so the SVG is hidden from a11y trees.
 */

/** Opens the conversations drawer. */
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
export function MoreDotsIcon() {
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
