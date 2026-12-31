import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { MORE_NAV_GROUPS, type MoreNavItem } from './moreNav';
import { usePanelFocus, useOutsidePointerClose } from './focus';

export interface MoreMenuProps {
  open: boolean;
  /** Narrow = modal sheet (aria-modal + focus trap); desktop = non-modal dialog. */
  modal: boolean;
  inboxCount: number;
  onClose: () => void;
  onResetLayout: () => void;
  /** Trigger button that opened the panel (focus is restored here on close). */
  triggerRef: RefObject<HTMLButtonElement>;
  /** FR-12: recently visited destinations, most recent first (max 3). */
  moreRecent?: readonly MoreNavItem[];
  onRecordRecent?: (item: MoreNavItem) => void;
}

export function MoreMenu({
  open,
  modal,
  inboxCount,
  onClose,
  onResetLayout,
  triggerRef,
  moreRecent = [],
  onRecordRecent,
}: MoreMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');

  usePanelFocus({ open, modal, panelRef, triggerRef });
  useOutsidePointerClose({
    open,
    insideRefs: [panelRef, triggerRef],
    onOutside: onClose,
  });

  useEffect(() => {
    if (!open) setFilter('');
  }, [open]);

  const normalizedFilter = filter.trim().toLowerCase();
  const groups = useMemo(
    () =>
      MORE_NAV_GROUPS.map((group) => ({
        ...group,
        items: normalizedFilter
          ? group.items.filter((item) => item.label.toLowerCase().includes(normalizedFilter))
          : group.items,
      })).filter((group) => group.items.length > 0),
    [normalizedFilter],
  );
  const recent = normalizedFilter ? [] : moreRecent;
  const hasMatches = groups.length > 0;

  return (
    <>
      {open && modal ? (
        <button
          type="button"
          className="shell-more-scrim"
          aria-label="Close More"
          tabIndex={-1}
          onClick={onClose}
        />
      ) : null}
      <div
        id="shell-more-panel"
        className={`shell-more-panel${modal ? ' is-modal' : ''}`}
        role="dialog"
        aria-label="More"
        aria-modal={modal ? 'true' : undefined}
        hidden={!open}
        tabIndex={-1}
        ref={panelRef}
      >
        <div className="shell-more-title">More</div>
        <div className="shell-more-filter">
          <div className="shell-search">
            <input
              type="text"
              data-panel-autofocus
              aria-label="Filter navigation"
              placeholder="Filter navigation"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
        </div>
        {recent.length > 0 ? (
          <section className="shell-more-recent" aria-label="Recent destinations">
            <h3 className="shell-more-group-label">Recent</h3>
            <ul className="shell-more-group">
              {recent.map((item) => (
                <li key={`recent-${item.to}`}>
                  <button
                    type="button"
                    className="shell-more-link shell-more-recent-link"
                    onClick={() => {
                      onRecordRecent?.(item);
                      navigate(item.to);
                      onClose();
                    }}
                  >
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {hasMatches ? (
          groups.map((group) => (
            <section key={group.id} className="shell-more-section" aria-label={group.label}>
              <h3 className="shell-more-group-label">{group.label}</h3>
              <ul className="shell-more-group">
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      className={({ isActive }) =>
                        `shell-more-link${isActive ? ' active' : ''}`
                      }
                      onClick={() => {
                        onRecordRecent?.(item);
                        onClose();
                      }}
                    >
                      <span>{item.label}</span>
                      {item.to === '/inbox' && inboxCount > 0 ? (
                        <span className="badge shell-more-count-inline">{inboxCount}</span>
                      ) : null}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </section>
          ))
        ) : (
          <p className="muted small">No destinations match.</p>
        )}
        <div className="shell-more-footer">
          <button type="button" className="link-button" onClick={onResetLayout}>
            Reset layout
          </button>
        </div>
      </div>
    </>
  );
}
