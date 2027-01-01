import { Link } from 'react-router-dom';
import { BOARD_BUCKET_LABELS, type BoardGroupModel } from './boardDerive';
import { BoardRow } from './BoardRow';

export interface BoardGroupsProps {
  /** Already capped groups in fixed bucket order. */
  groups: BoardGroupModel[];
  inboxAvailable: boolean;
  /** Total projects on the board; the `View all {total} projects` name uses it. */
  projectTotal: number;
  /** Hidden rows = filteredCount - renderedCount; > 0 shows `View all`. */
  hiddenCount: number;
  onShowAll(): void;
}

export interface BoardGroupProps {
  group: BoardGroupModel;
  inboxAvailable: boolean;
}

/** One bucket section: heading + (Needs you only) Open Inbox + row list. */
export function BoardGroup({ group, inboxAvailable }: BoardGroupProps) {
  const headingId = `board-group-${group.bucket}`;
  return (
    <section className="board-group" aria-labelledby={headingId}>
      <div className="board-group-head">
        <h2 id={headingId}>{BOARD_BUCKET_LABELS[group.bucket]}</h2>
        {group.bucket === 'needs_you' ? (
          <Link className="link-button board-open-inbox" to="/inbox">
            Open Inbox
          </Link>
        ) : null}
      </div>
      <ul className="board-rows">
        {group.rows.map((row) => (
          <BoardRow key={row.project.id} row={row} inboxAvailable={inboxAvailable} />
        ))}
      </ul>
    </section>
  );
}

/** Grouped project list (IX-6) with the `View all` cap escape hatch (IX-11). */
export function BoardGroups({
  groups,
  inboxAvailable,
  projectTotal,
  hiddenCount,
  onShowAll,
}: BoardGroupsProps) {
  return (
    <div className="board-groups">
      {groups.map((group) => (
        <BoardGroup key={group.bucket} group={group} inboxAvailable={inboxAvailable} />
      ))}
      {hiddenCount > 0 ? (
        <button
          type="button"
          className="link-button board-view-all"
          aria-label={`View all ${projectTotal} projects`}
          onClick={onShowAll}
        >
          View all
        </button>
      ) : null}
    </div>
  );
}
