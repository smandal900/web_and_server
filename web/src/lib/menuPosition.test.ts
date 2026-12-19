import { describe, expect, it } from 'vitest';
import { MENU_EDGE, MENU_GAP, placeMenu } from './menuPosition';

// a 36 px high button, and a list 192 wide and 100 high, in a window of 1000 x 700
const view = { width: 1000, height: 700 };
const list = { width: 192, height: 100 };
const button = (top: number, left = 500) => ({ top, bottom: top + 36, left, right: left + 36 });

describe('placeMenu', () => {
  it('opens under the button, its right edge on the right edge of the button', () => {
    const b = button(100, 500);
    expect(placeMenu(b, list, view, 'right')).toEqual({ top: 136 + MENU_GAP, left: 536 - 192, maxHeight: 700 - 136 - MENU_GAP - MENU_EDGE });
  });

  it("with align left, its left edge is on the button's left edge", () => {
    expect(placeMenu(button(100, 500), list, view, 'left').left).toBe(500);
  });

  it('opens upward, right above the button, when there is no room below but there is above', () => {
    const b = button(640); // 20 px of room below, 620 above
    const p = placeMenu(b, list, view, 'right');
    expect(p.top).toBe(640 - MENU_GAP - 100);
    expect(p.top + 100 + MENU_GAP).toBe(b.top); // the list ends just above the button
  });

  it('stays below when it fits there, even if there is more room above', () => {
    expect(placeMenu(button(300), list, view, 'right').top).toBe(336 + MENU_GAP);
  });

  it('stays below when there is no room anywhere, and the better side is the one below', () => {
    const tiny = { width: 1000, height: 200 };
    expect(placeMenu(button(60), { width: 192, height: 400 }, tiny, 'right').top).toBe(96 + MENU_GAP); // room below 92, above 48
  });

  it('is kept inside the window: not past the left edge, not past the right edge', () => {
    expect(placeMenu(button(100, 10), list, view, 'right').left).toBe(MENU_EDGE); // a button at the far left: wanted -146
    expect(placeMenu(button(100, 980), list, view, 'left').left).toBe(1000 - 192 - MENU_EDGE); // a button at the far right
  });

  it('a list taller than the room is capped to the room (it scrolls), never below a small minimum', () => {
    const p = placeMenu(button(300), { width: 192, height: 900 }, view, 'right');
    expect(p.maxHeight).toBe(700 - 336 - MENU_GAP - MENU_EDGE);
    const small = placeMenu(button(60), { width: 192, height: 900 }, { width: 1000, height: 150 }, 'right');
    expect(small.maxHeight).toBe(96);
  });

  it('opening upward with a tall list: it ends above the button and is capped to the room above', () => {
    const p = placeMenu(button(500), { width: 192, height: 900 }, view, 'right'); // below 152, above 488
    expect(p.maxHeight).toBe(500 - MENU_GAP - MENU_EDGE);
    expect(p.top).toBe(MENU_EDGE); // as tall as the room allows, so it starts at the top margin
  });
});
