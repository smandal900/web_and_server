// Where a dropdown list goes. The list is drawn on top of the page (components/ui/Menu.tsx) and fixed to the window, so no table or
// scrolling panel can cut it off; this works out its corner from the button that opened it.

/** Space kept between the list and its button, and between the list and the edge of the window (pixels). */
export const MENU_GAP = 4;
export const MENU_EDGE = 8;
/** The list is never made shorter than this, even in a very small window; it scrolls instead. */
const MIN_HEIGHT = 96;

export interface MenuPlace {
  top: number;
  left: number;
  /** How tall the list may be before it scrolls: all the room on the side it opens to. */
  maxHeight: number;
}

/**
 * Under the button, lined up with its right edge (`align` 'right') or its left edge. When the list does not fit below and there is
 * more room above, it opens upward. It is moved sideways when needed so that it stays inside the window.
 * `anchor` is the button's box and `size` the list's own size, both in window coordinates; `view` is the window.
 */
export function placeMenu(
  anchor: { top: number; bottom: number; left: number; right: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
  align: 'left' | 'right',
): MenuPlace {
  const below = view.height - anchor.bottom - MENU_GAP - MENU_EDGE;
  const above = anchor.top - MENU_GAP - MENU_EDGE;
  const up = size.height > below && above > below;
  const room = Math.max(up ? above : below, MIN_HEIGHT);
  const height = Math.min(size.height, room);
  const top = up ? anchor.top - MENU_GAP - height : anchor.bottom + MENU_GAP;
  const wanted = align === 'right' ? anchor.right - size.width : anchor.left;
  const left = Math.max(MENU_EDGE, Math.min(wanted, view.width - size.width - MENU_EDGE));
  return { top, left, maxHeight: room };
}
