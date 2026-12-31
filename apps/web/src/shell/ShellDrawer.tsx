import { useRef, type ReactNode, type RefObject } from 'react';
import { usePanelFocus } from './focus';

export interface ShellDrawerProps {
  id: string;
  label: string;
  side: 'left' | 'right';
  open: boolean;
  onClose: () => void;
  triggerRef: RefObject<HTMLElement>;
  children: ReactNode;
}

/**
 * Narrow-viewport overlay drawer. The container is always mounted (hidden when
 * closed) so aria-controls never points at a missing element.
 */
export function ShellDrawer({
  id,
  label,
  side,
  open,
  onClose,
  triggerRef,
  children,
}: ShellDrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  usePanelFocus({ open, modal: true, panelRef, triggerRef });

  return (
    <>
      {open ? (
        <button
          type="button"
          className="shell-drawer-scrim"
          aria-label={`Close ${label}`}
          tabIndex={-1}
          onClick={onClose}
        />
      ) : null}
      <div
        id={id}
        className={`shell-drawer side-${side}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        hidden={!open}
        tabIndex={-1}
        ref={panelRef}
      >
        {children}
      </div>
    </>
  );
}
