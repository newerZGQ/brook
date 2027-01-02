import type { InboxItemKind } from '@brook/contracts';
import {
  ActionIcon,
  FailedIcon,
  GateIcon,
  NotRunIcon,
  PassedIcon,
  PauseIcon,
  QuestionIcon,
  RunningIcon,
  ScheduleIcon,
} from '../../icons';
import {
  BOARD_BUCKET_LABELS,
  BOARD_BUCKET_ORDER,
  bucketGlyph,
  tileAriaLabel,
  type BoardBucket,
  type BoardGlyph,
} from './boardDerive';

function TileGlyph({ glyph }: { glyph: BoardGlyph }) {
  switch (glyph) {
    case 'question':
      return <QuestionIcon size={20} className="board-glyph" />;
    case 'action':
      return <ActionIcon size={20} className="board-glyph" />;
    case 'gate':
      return <GateIcon size={20} className="board-glyph" />;
    case 'waiting':
      return <ScheduleIcon size={20} className="board-glyph" />;
    case 'failed':
      return <FailedIcon size={20} className="board-glyph" />;
    case 'running':
      return <RunningIcon size={20} className="board-glyph" />;
    case 'paused':
      return <PauseIcon size={20} className="board-glyph" />;
    case 'not_run':
      return <NotRunIcon size={20} className="board-glyph" />;
    case 'passed':
      return <PassedIcon size={20} className="board-glyph" />;
  }
}

export interface BoardTilesProps {
  counts: Record<BoardBucket, number>;
  inboxAvailable: boolean;
  selected: BoardBucket | null;
  /** Kind of the first pending item inside the Needs you bucket (D-14). */
  firstPendingKind: InboxItemKind | null;
  onToggle(bucket: BoardBucket): void;
}

/** Summary tiles that double as the status filter (IX-4). */
export function BoardTiles({
  counts,
  inboxAvailable,
  selected,
  firstPendingKind,
  onToggle,
}: BoardTilesProps) {
  return (
    <div className="board-tiles">
      {BOARD_BUCKET_ORDER.map((bucket) => {
        const unavailable = bucket === 'needs_you' && !inboxAvailable;
        const count = unavailable ? null : counts[bucket];
        const glyph = bucketGlyph(bucket, bucket === 'needs_you' ? firstPendingKind : null);
        return (
          <button
            key={bucket}
            type="button"
            className={`board-tile board-tile-${bucket}`}
            data-bucket={bucket}
            aria-pressed={selected === bucket}
            aria-label={tileAriaLabel(bucket, count)}
            title={`Filter: ${BOARD_BUCKET_LABELS[bucket]}`}
            onClick={() => onToggle(bucket)}
          >
            <TileGlyph glyph={glyph} />
            <span className="board-tile-count">{count === null ? '—' : count}</span>
            <span className="board-tile-label">{BOARD_BUCKET_LABELS[bucket]}</span>
          </button>
        );
      })}
    </div>
  );
}
