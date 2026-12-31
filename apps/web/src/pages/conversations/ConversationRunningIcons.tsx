/**
 * Compact indicators for the conversation feed meta row: one for the
 * conversation itself running, one for a related project running. Both are
 * purely decorative (`aria-hidden`); the wrapping badge carries the
 * `aria-label` / `title` explanation.
 */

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
