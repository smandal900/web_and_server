import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../../lib/cx';
import { placeMenu, type MenuPlace } from '../../lib/menuPosition';
import { Icon } from './Icon';

export interface MenuItem {
  label: string;
  icon?: string;
  onClick?: () => void;
  danger?: boolean;
  /** Hide the item without removing it from the list. */
  hidden?: boolean;
  disabled?: boolean;
  /** Draw a thin line above this item. */
  divider?: boolean;
  /** Show a check mark (for choice lists). */
  checked?: boolean;
}

interface MenuProps {
  /** The button that opens the menu. It receives `open`/`toggle`. */
  trigger: (api: { open: boolean; toggle: () => void }) => ReactNode;
  items: MenuItem[];
  align?: 'left' | 'right';
  className?: string;
}

const ENABLED_ITEMS = 'button:not(:disabled)';

/**
 * A dropdown list of actions. Closes on outside click, Esc, Tab, or after choosing an item.
 *
 * The list is drawn on top of the page, fixed to the window and placed from the button's position (lib/menuPosition.ts), not inside
 * the button's own box: a table or a scrolling panel around the button (`overflow` auto) would cut an ordinary dropdown off, which hid
 * the three-dots menu on the admin Users page. Because the list is therefore not next to the button in the page, the keyboard is
 * handled here: the first item gets the focus when it opens, the arrow keys move between items, Tab and Esc close it and give the
 * focus back to the button.
 */
export function Menu({ trigger, items, align = 'right', className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<MenuPlace | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const visible = items.filter((i) => !i.hidden);

  /** Close; when the focus is in the list (the keyboard is in use) it goes back to the button instead of being lost. */
  const close = () => {
    if (list.current?.contains(document.activeElement)) root.current?.querySelector<HTMLElement>('button')?.focus();
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!root.current?.contains(target) && !list.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Placed before the browser paints, so the list never shows at the wrong place; it follows the button when the page scrolls or resizes.
  useLayoutEffect(() => {
    if (!open) return setPlace(null);
    const update = () => {
      const anchor = root.current?.getBoundingClientRect();
      const box = list.current;
      if (!anchor || !box) return;
      const size = { width: box.offsetWidth, height: box.scrollHeight + box.offsetHeight - box.clientHeight }; // its own height, not the capped one
      const next = placeMenu(anchor, size, { width: window.innerWidth, height: window.innerHeight }, align);
      setPlace((p) => (p && p.top === next.top && p.left === next.left && p.maxHeight === next.maxHeight ? p : next));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true); // true: also the scrolling of a panel around the button
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, align, visible.length]);

  // The list is invisible until it has its place, and an invisible element cannot take the focus: so this waits for the place.
  const placed = place !== null;
  useEffect(() => {
    if (placed) list.current?.querySelector<HTMLElement>(ENABLED_ITEMS)?.focus({ preventScroll: true });
  }, [placed]);

  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return close(); // the browser then moves on from the button
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    const buttons = Array.from(list.current?.querySelectorAll<HTMLElement>(ENABLED_ITEMS) ?? []);
    if (buttons.length === 0) return;
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % buttons.length : at <= 0 ? buttons.length - 1 : at - 1;
    buttons[next].focus();
  };

  return (
    <div ref={root} className={cx('relative inline-block', className)}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open &&
        createPortal(
          <ul
            ref={list}
            role="menu"
            onKeyDown={onListKey}
            style={place ?? { top: 0, left: 0, visibility: 'hidden' }}
            // z-[9100]: above dialogs (9000), below the drop-a-file overlay and the toasts
            className="fixed z-[9100] min-w-48 overflow-y-auto rounded-xl border border-line bg-bg py-1 text-sm shadow-xl"
          >
            {visible.map((item, i) => (
              <li key={`${item.label}-${i}`} role="none" className={cx(item.divider && i > 0 && 'mt-1 border-t border-line pt-1')}>
                <button
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    setOpen(false);
                    item.onClick?.();
                  }}
                  className={cx(
                    'flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-panel focus-visible:bg-panel disabled:opacity-40',
                    item.danger && 'text-danger',
                  )}
                >
                  {item.icon && <Icon path={item.icon} size={20} />}
                  <span className="flex-1">{item.label}</span>
                  {item.checked && <span aria-hidden="true">✓</span>}
                </button>
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}
