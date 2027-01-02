import type { ReactNode } from 'react';
import {
  FailedIcon,
  RefreshIcon,
  SignalIcon,
} from '../../icons';
import {
  connectionAriaLabel,
  connectionLabel,
  formatClockTime,
  type StreamStatus,
} from '../../streamStatus';
import type { BoardMotion } from './boardMotion';

export interface BoardLiveBarProps {
  stream: StreamStatus;
  /** `dataUpdatedAt` of the last successful GET /api/projects; 0 = never. */
  dataAsOf: number;
  frozen: boolean;
  motion: BoardMotion;
  /** Text of the page's single live region. */
  announcement: string;
  /**
   * Narrow-layout page actions (Refresh, Pause/Resume) rendered beside the
   * `Reduce motion` pill so the header carries no actions-only row.
   */
  controls?: ReactNode;
}

function ConnectionGlyph({ state }: { state: StreamStatus['state'] }) {
  if (state === 'live') return <SignalIcon size={16} className="board-conn-icon" />;
  if (state === 'offline') return <FailedIcon size={16} className="board-conn-icon" />;
  return <RefreshIcon size={16} className="board-conn-icon" />;
}

/** Summary status bar (IX-3): connection badge, clocks, motion toggle, live region. */
export function BoardLiveBar({
  stream,
  dataAsOf,
  frozen,
  motion,
  announcement,
  controls,
}: BoardLiveBarProps) {
  const state = stream.state;
  const dataClock = formatClockTime(dataAsOf);
  const lastEventClock = formatClockTime(stream.lastEventAt);
  return (
    <div className="board-livebar">
      <div className="board-livebar-left">
        <span
          className={`board-conn board-conn-${state}`}
          role="img"
          aria-label={connectionAriaLabel(state)}
        >
          <ConnectionGlyph state={state} />
          <span className="board-conn-label">{connectionLabel(state)}</span>
        </span>
        <span className="board-last-event">
          {lastEventClock ? `Last event ${lastEventClock}` : 'No events yet'}
        </span>
        {frozen ? (
          <span className="board-data-asof">
            Updates paused · data as of {dataClock || '—'}
          </span>
        ) : state !== 'live' && dataClock ? (
          <span className="board-data-asof">Data as of {dataClock}</span>
        ) : null}
      </div>
      <div className="board-livebar-right">
        <button
          type="button"
          className="board-motion-toggle"
          aria-pressed={motion.pressed}
          disabled={motion.systemReduced}
          title={
            motion.systemReduced
              ? 'Your system already reduces motion'
              : 'Reduces decorative motion on this page'
          }
          onClick={motion.toggle}
        >
          Reduce motion
        </button>
        {controls}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
