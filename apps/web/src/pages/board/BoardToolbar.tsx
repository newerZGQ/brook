import type { RefObject } from 'react';
import { CloseIcon, IconButton, SearchIcon } from '../../icons';
import type { BoardBucket } from './boardDerive';

export interface BoardToolbarProps {
  search: string;
  onSearch(value: string): void;
  onClearSearch(): void;
  selected: BoardBucket | null;
  onClearFilter(): void;
  /** Visible rows after filter/search. */
  showing: number;
  /** Total projects on the board. */
  total: number;
  /** A status filter or a search is active. */
  filtered: boolean;
  inputRef: RefObject<HTMLInputElement>;
}

/** Search + result count + clear-filter row above the grouped list (IX-5). */
export function BoardToolbar({
  search,
  onSearch,
  onClearSearch,
  selected,
  onClearFilter,
  showing,
  total,
  filtered,
  inputRef,
}: BoardToolbarProps) {
  return (
    <div className="board-toolbar">
      <div className="board-search">
        <SearchIcon size={16} className="board-search-icon" />
        <input
          ref={inputRef}
          type="text"
          className="board-search-input"
          aria-label="Filter projects"
          placeholder="Filter projects…"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        />
        {search !== '' ? (
          <IconButton
            label="Clear search"
            title="Clear search"
            icon={<CloseIcon />}
            className="board-clear-search"
            onClick={() => {
              onClearSearch();
              inputRef.current?.focus();
            }}
          />
        ) : null}
      </div>
      <div className="board-toolbar-meta">
        <span className="board-count" aria-live="off">
          {filtered ? `Showing ${showing} of ${total} projects` : `${total} projects`}
        </span>
        {selected !== null ? (
          <IconButton
            label="Clear filter"
            title="Clear filter"
            icon={<CloseIcon />}
            className="board-clear-filter"
            onClick={onClearFilter}
          />
        ) : null}
      </div>
    </div>
  );
}
