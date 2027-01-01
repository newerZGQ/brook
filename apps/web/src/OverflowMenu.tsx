import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { IconButton } from './components';
import { MoreDotsIcon } from './icons';

export interface OverflowMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface OverflowMenuProps {
  /** Accessible name of the trigger button, e.g. `More actions for Daily review`. */
  label: string;
  title?: string;
  items: OverflowMenuItem[];
  align?: 'left' | 'right';
}

/** Indices of items that can actually take focus (`disabled` buttons cannot). */
export function focusableMenuIndexes(items: Array<{ disabled?: boolean }>): number[] {
  const indexes: number[] = [];
  items.forEach((item, index) => {
    if (!item.disabled) indexes.push(index);
  });
  return indexes;
}

/**
 * Next item to focus for a menu key. Disabled items are skipped so the arrow
 * keys, `Home` and `End` never land on a button that refuses focus.
 */
export function nextMenuFocusIndex(
  items: Array<{ disabled?: boolean }>,
  current: number,
  move: 'next' | 'prev' | 'first' | 'last',
): number {
  const focusable = focusableMenuIndexes(items);
  if (focusable.length === 0) return current;
  if (move === 'first') return focusable[0]!;
  if (move === 'last') return focusable[focusable.length - 1]!;
  const position = focusable.indexOf(current);
  if (position === -1) {
    return move === 'next' ? focusable[0]! : focusable[focusable.length - 1]!;
  }
  const step = move === 'next' ? 1 : -1;
  return focusable[(position + step + focusable.length) % focusable.length]!;
}

/**
 * Overflow ("⋯") menu shared by trigger cards and the detail page header.
 * Keyboard contract: Enter/Space opens, arrows/Home/End move, Escape closes and
 * returns focus to the trigger, Tab closes without trapping focus, outside
 * clicks close.
 */
export function OverflowMenu({ label, title, items, align = 'right' }: OverflowMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);

  // The menu node stays in the DOM (hidden while closed) so aria-controls
  // always resolves.

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const node = menuRef.current?.querySelector<HTMLButtonElement>(
      `[data-menu-index="${focusIndex}"]`,
    );
    node?.focus();
  }, [open, focusIndex]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const moveFocus = (move: 'next' | 'prev' | 'first' | 'last') => {
    setFocusIndex(nextMenuFocusIndex(items, focusIndex, move));
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveFocus('next');
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveFocus('prev');
        break;
      case 'Home':
        event.preventDefault();
        moveFocus('first');
        break;
      case 'End':
        event.preventDefault();
        moveFocus('last');
        break;
      case 'Escape':
        event.preventDefault();
        close();
        break;
      case 'Tab':
        // Close without trapping focus.
        setOpen(false);
        break;
      default:
        break;
    }
  };

  return (
    <span className="overflow-menu">
      <IconButton
        buttonRef={buttonRef}
        label={label}
        title={title ?? 'More actions'}
        haspopup="menu"
        expanded={open}
        controls={menuId}
        onClick={() => {
          setFocusIndex(nextMenuFocusIndex(items, 0, 'first'));
          setOpen((current) => !current);
        }}
      >
        <MoreDotsIcon />
      </IconButton>
      <div
        ref={menuRef}
        id={menuId}
        className={`overflow-menu-list align-${align}`}
        role="menu"
        aria-label={label}
        hidden={!open}
        onKeyDown={handleMenuKeyDown}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-menu-index={index}
            className={`overflow-menu-item${item.danger ? ' danger' : ''}${
              item.id === 'delete' ? ' separated' : ''
            }`}
            aria-disabled={item.disabled ? true : undefined}
            disabled={item.disabled}
            onClick={() => {
              setOpen(false);
              item.onSelect();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </span>
  );
}
