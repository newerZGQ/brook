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
  const enabledItems = items;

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

  const moveFocus = (nextIndex: number) => {
    if (enabledItems.length === 0) return;
    const wrapped = (nextIndex + enabledItems.length) % enabledItems.length;
    setFocusIndex(wrapped);
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveFocus(focusIndex + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveFocus(focusIndex - 1);
        break;
      case 'Home':
        event.preventDefault();
        setFocusIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setFocusIndex(enabledItems.length - 1);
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
          setFocusIndex(0);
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
