import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';
import { Switch, TextField } from './Fields';
import { Menu } from './Menu';
import { Accordion, AccordionGroup } from './Misc';
import { Modal } from './Modal';

describe('Accordion', () => {
  it('closed: a grey card with a neutral border and no body', () => {
    render(<Accordion title="Section" subtitle="about it"><p>Body text</p></Accordion>);
    const button = screen.getByRole('button', { name: /Section/ });
    const section = button.closest('section')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Body text')).toBeNull();
    expect(section.className).toContain('border-line');
    expect(section.className).toContain('bg-panel-2');
    expect(section.className).not.toContain('border-primary');
    expect(button.className).not.toContain('bg-primary');
  });

  it('open: the border, the title bar and the body each get a colour of their own, different from the closed card', () => {
    render(<Accordion title="Section" subtitle="about it" defaultOpen><p>Body text</p></Accordion>);
    const button = screen.getByRole('button', { name: /Section/ });
    const section = button.closest('section')!;
    const body = screen.getByText('Body text').parentElement!;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    // the border: a SOFT tint of the primary colour. The full colour (`border-primary`) was reported as far too prominent.
    const tokens = (el: Element) => el.className.split(/\s+/);
    expect(tokens(section)).toContain('border-primary/30');
    expect(tokens(section)).not.toContain('border-primary');
    expect(tokens(section)).not.toContain('border-line');
    expect(button.className).toContain('bg-primary/15'); // the title bar: tinted with the primary colour
    expect(section.className).toContain('bg-primary/10'); // the body: a light tint of the primary colour, not the closed card's grey and not the page colour
    expect(section.className).not.toContain('bg-bg');
    expect(section.className).not.toContain('bg-panel-2');
    expect(tokens(body)).toContain('border-primary/30'); // the line between title and body is just as soft as the border
    expect(tokens(body)).not.toContain('border-primary');
    expect(screen.getByText('Section').className).toContain('font-semibold');
  });

  it('goes from closed to open and back, and the colours follow', () => {
    render(<Accordion title="Section"><p>Body text</p></Accordion>);
    const button = screen.getByRole('button', { name: /Section/ });
    const section = button.closest('section')!;
    fireEvent.click(button);
    expect(section.className.split(/\s+/)).toContain('border-primary/30');
    expect(button.className).toContain('bg-primary/15');
    expect(screen.getByText('Body text')).toBeTruthy();
    fireEvent.click(button);
    expect(section.className).toContain('border-line');
    expect(button.className).not.toContain('bg-primary/15');
    expect(screen.queryByText('Body text')).toBeNull();
  });
});

describe('AccordionGroup: only one accordion open at a time', () => {
  const state = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) }).getAttribute('aria-expanded');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
  const three = (defaultOpenId?: string) => render(
    <AccordionGroup defaultOpenId={defaultOpenId}>
      <Accordion id="a" title="Alpha"><p>alpha body</p></Accordion>
      <Accordion id="b" title="Bravo"><p>bravo body</p></Accordion>
      <Accordion id="c" title="Charlie"><p>charlie body</p></Accordion>
    </AccordionGroup>,
  );

  it('opening one closes the one that was open', () => {
    three();
    click('Alpha');
    expect(state('Alpha')).toBe('true');
    expect(screen.getByText('alpha body')).toBeTruthy();
    click('Bravo');
    expect(state('Bravo')).toBe('true');
    expect(state('Alpha')).toBe('false');
    expect(screen.queryByText('alpha body')).toBeNull(); // really gone, not only hidden
    expect(screen.getByText('bravo body')).toBeTruthy();
    click('Charlie');
    expect([state('Alpha'), state('Bravo'), state('Charlie')]).toEqual(['false', 'false', 'true']);
    expect(screen.getAllByText(/ body$/).length).toBe(1);
  });

  it('clicking the open one closes it, and then none is open', () => {
    three();
    click('Bravo');
    click('Bravo');
    expect([state('Alpha'), state('Bravo'), state('Charlie')]).toEqual(['false', 'false', 'false']);
    expect(screen.queryByText(/ body$/)).toBeNull();
  });

  it('starts with the accordion named by defaultOpenId open and the rest closed; with none named all start closed', () => {
    const view = three('c');
    expect([state('Alpha'), state('Bravo'), state('Charlie')]).toEqual(['false', 'false', 'true']);
    view.unmount();
    three();
    expect([state('Alpha'), state('Bravo'), state('Charlie')]).toEqual(['false', 'false', 'false']);
  });

  it('inside a group the group decides: a defaultOpen on a member does not open a second one', () => {
    render(
      <AccordionGroup defaultOpenId="a">
        <Accordion id="a" title="Alpha"><p>alpha body</p></Accordion>
        <Accordion id="b" title="Bravo" defaultOpen><p>bravo body</p></Accordion>
      </AccordionGroup>,
    );
    expect([state('Alpha'), state('Bravo')]).toEqual(['true', 'false']);
  });

  it('two groups on one page do not affect each other', () => {
    render(
      <>
        <AccordionGroup><Accordion id="x" title="Xray"><p>x body</p></Accordion></AccordionGroup>
        <AccordionGroup><Accordion id="x" title="Yankee"><p>y body</p></Accordion></AccordionGroup>
      </>,
    );
    click('Xray');
    click('Yankee');
    expect([state('Xray'), state('Yankee')]).toEqual(['true', 'true']);
  });

  describe('keeping the clicked header where it was on the screen', () => {
    afterEach(() => vi.restoreAllMocks());
    const rect = (top: number) => ({ top, bottom: top + 50, left: 0, right: 0, width: 0, height: 50, x: 0, y: top, toJSON() {} }) as DOMRect;
    const scrollerWith = (scrollTop: { v: number }) => {
      const scroller = screen.getByTestId('scroller');
      Object.defineProperty(scroller, 'scrollTop', { get: () => scrollTop.v, set: (n: number) => { scrollTop.v = n; }, configurable: true });
    };

    it('when a taller section above it closes, the page is scrolled by the same amount so the header does not jump', () => {
      const scrollTop = { v: 700 };
      render(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <AccordionGroup defaultOpenId="a">
            <Accordion id="a" title="Alpha"><p>alpha body</p></Accordion>
            <Accordion id="b" title="Bravo"><p>bravo body</p></Accordion>
          </AccordionGroup>
        </div>,
      );
      scrollerWith(scrollTop);
      // fake layout: Bravo's header is 1000px down the page while Alpha is open and 400px down once Alpha has closed
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const isBravo = this.tagName === 'BUTTON' && !!this.textContent?.startsWith('Bravo');
        return rect(isBravo ? (state('Alpha') === 'true' ? 1000 : 400) - scrollTop.v : 0);
      });
      click('Bravo'); // before: 300px down the screen. Without the fix it would now be 400 - 700 = 300px ABOVE the screen.
      expect(state('Bravo')).toBe('true');
      expect(scrollTop.v).toBe(100);
      expect(400 - scrollTop.v).toBe(300); // Bravo's header is where it was, 300px down
    });

    it('does not scroll when nothing moved, when closing, or for accordions that are not in a group', () => {
      const scrollTop = { v: 700 };
      render(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <AccordionGroup defaultOpenId="a">
            <Accordion id="a" title="Alpha"><p>alpha body</p></Accordion>
            <Accordion id="b" title="Bravo"><p>bravo body</p></Accordion>
          </AccordionGroup>
          <Accordion title="Loose"><p>loose body</p></Accordion>
        </div>,
      );
      scrollerWith(scrollTop);
      // this fake layout would make any scroll correction visible: a header reads 300 when closed and 100 when open
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return rect(this.getAttribute('aria-expanded') === 'true' ? 100 : 300);
      });
      click('Alpha'); // closing the open one of a group
      expect(scrollTop.v).toBe(700);
      click('Loose'); // an accordion outside any group
      expect(scrollTop.v).toBe(700);
      click('Loose');
      expect(scrollTop.v).toBe(700);
    });
  });

  it('accordions that are not in a group stay independent: several can be open at once', () => {
    render(
      <>
        <Accordion title="Alpha"><p>alpha body</p></Accordion>
        <Accordion title="Bravo"><p>bravo body</p></Accordion>
      </>,
    );
    click('Alpha');
    click('Bravo');
    expect([state('Alpha'), state('Bravo')]).toEqual(['true', 'true']);
  });
});

describe('ui components', () => {
  it('Switch reports the new value', () => {
    const onChange = vi.fn();
    render(<Switch label="Memories" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Memories' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('TextField is controlled', () => {
    const onChange = vi.fn();
    render(<TextField label="Name" value="Ann" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bob' } });
    expect(onChange).toHaveBeenCalledWith('Bob');
  });

  it('Modal closes on Escape', () => {
    const onClose = vi.fn();
    render(<Modal title="Hello" onClose={onClose}>body</Modal>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('ConfirmDialog runs the action, then closes', async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<ConfirmDialog title="Delete?" message="Sure" confirmText="Delete" onConfirm={onConfirm} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onConfirm).toHaveBeenCalled();
  });

  it('Menu hides hidden items and runs the chosen one', () => {
    const run = vi.fn();
    render(<Menu trigger={({ toggle }) => <button onClick={toggle}>open</button>} items={[{ label: 'A', onClick: run }, { label: 'B', hidden: true }]} />);
    fireEvent.click(screen.getByText('open'));
    expect(screen.queryByText('B')).toBeNull();
    fireEvent.click(screen.getByText('A'));
    expect(run).toHaveBeenCalled();
  });
});

describe('Menu: a list that no table or panel around its button can cut off', () => {
  const realWindow = { width: window.innerWidth, height: window.innerHeight };
  afterEach(() => {
    vi.restoreAllMocks();
    window.innerWidth = realWindow.width;
    window.innerHeight = realWindow.height;
  });
  // fake layout: the button's box (the object can be changed later to "scroll" the page), the list's own size, and a window of 1000 x 700
  const layout = (anchor: { top: number; bottom: number; left: number; right: number }, size = { width: 192, height: 100 }) => {
    window.innerWidth = 1000;
    window.innerHeight = 700;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ ...anchor, width: anchor.right - anchor.left, height: anchor.bottom - anchor.top, x: anchor.left, y: anchor.top, toJSON() {} }) as DOMRect,
    );
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(size.width);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(size.height);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(size.height);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(size.height);
  };
  const items = [{ label: 'Edit' }, { label: 'Remove' }, { label: 'Gone', hidden: true }];
  const trigger = ({ toggle }: { toggle: () => void }) => <button onClick={toggle}>open</button>;
  const open = () => fireEvent.click(screen.getByText('open'));
  const menu = () => screen.getByRole('menu');
  // the text of the focused button; anything else (the page body after the focused list is gone) is named by its tag, not by its text
  const focused = () => (document.activeElement?.tagName === 'BUTTON' ? document.activeElement.textContent : document.activeElement?.tagName);

  it('is drawn on the page itself, not inside a table or panel that clips (overflow) around the button', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    render(
      <div data-testid="clip" style={{ overflow: 'auto' }}>
        <Menu trigger={trigger} items={items} />
      </div>,
    );
    open();
    expect(menu().parentElement).toBe(document.body);
    expect(screen.getByTestId('clip').contains(menu())).toBe(false);
    expect(menu().className).toContain('fixed'); // fixed to the window, so a scrolled panel cannot move or cut it
  });

  it('sits under the button with its right edge on the button\'s right edge, and the hidden item is not in it', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    render(<Menu trigger={trigger} items={items} />);
    open();
    expect(menu().style.top).toBe('140px'); // 136 + the 4 px gap
    expect(menu().style.left).toBe('344px'); // 536 - 192
    expect(menu().style.visibility).toBe('');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Remove']);
  });

  it('with align left, the left edges line up', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    render(<Menu trigger={trigger} items={items} align="left" />);
    open();
    expect(menu().style.left).toBe('500px');
  });

  it('near the bottom of the window it opens upward, above the button', () => {
    layout({ top: 650, bottom: 686, left: 500, right: 536 });
    render(<Menu trigger={trigger} items={items} />);
    open();
    expect(menu().style.top).toBe('546px'); // 650 - 4 - the list's 100
  });

  it('follows the button when the page is scrolled, and when the window is resized', () => {
    const anchor = { top: 100, bottom: 136, left: 500, right: 536 };
    layout(anchor);
    render(
      <div data-testid="panel" style={{ overflow: 'auto' }}>
        <Menu trigger={trigger} items={items} />
      </div>,
    );
    open();
    expect(menu().style.top).toBe('140px');
    anchor.top = 40; // the page scrolled 60 px
    anchor.bottom = 76;
    fireEvent.scroll(window);
    expect(menu().style.top).toBe('80px');
    anchor.top = 20; // and the panel around the button scrolled 20 px more (a scroll event does not bubble: only a capturing listener sees it)
    anchor.bottom = 56;
    fireEvent.scroll(screen.getByTestId('panel'));
    expect(menu().style.top).toBe('60px');
    anchor.left = 700; // the window got narrower, the button moved
    anchor.right = 736;
    fireEvent(window, new Event('resize'));
    expect(menu().style.left).toBe('544px');
  });

  it('stops following once it is closed (no list, no listeners left that move it)', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    render(<Menu trigger={trigger} items={items} />);
    open();
    open(); // the button toggles it shut
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.scroll(window); // must not throw or bring it back
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a click outside closes it; a click inside the list (which is outside the button) does not', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    render(
      <>
        <Menu trigger={trigger} items={items} />
        <p>elsewhere</p>
      </>,
    );
    open();
    fireEvent.mouseDown(menu());
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('choosing an item runs it and closes the list', () => {
    layout({ top: 100, bottom: 136, left: 500, right: 536 });
    const run = vi.fn();
    render(<Menu trigger={trigger} items={[{ label: 'Edit', onClick: run }]} />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  describe('keyboard (the list is not next to its button in the page, so Tab alone could not reach it)', () => {
    it('opening puts the focus on the first item; the arrow keys move through the items and wrap around', () => {
      layout({ top: 100, bottom: 136, left: 500, right: 536 });
      render(<Menu trigger={trigger} items={[{ label: 'One' }, { label: 'Two', disabled: true }, { label: 'Three' }]} />);
      open();
      expect(focused()).toBe('One');
      fireEvent.keyDown(menu(), { key: 'ArrowDown' });
      expect(focused()).toBe('Three'); // the disabled one is skipped
      fireEvent.keyDown(menu(), { key: 'ArrowDown' });
      expect(focused()).toBe('One'); // wraps
      fireEvent.keyDown(menu(), { key: 'ArrowUp' });
      expect(focused()).toBe('Three');
    });

    it('Esc closes it and the focus goes back to the button', () => {
      layout({ top: 100, bottom: 136, left: 500, right: 536 });
      render(<Menu trigger={trigger} items={items} />);
      open();
      expect(focused()).toBe('Edit');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(focused()).toBe('open');
    });

    it('Tab closes it and the focus goes back to the button, so the next Tab moves on from there', () => {
      layout({ top: 100, bottom: 136, left: 500, right: 536 });
      render(<Menu trigger={trigger} items={items} />);
      open();
      fireEvent.keyDown(menu(), { key: 'Tab' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(focused()).toBe('open');
    });

    it('an outside click does not steal the focus from what was clicked', () => {
      layout({ top: 100, bottom: 136, left: 500, right: 536 });
      render(
        <>
          <Menu trigger={trigger} items={items} />
          <input aria-label="other" />
        </>,
      );
      open();
      const other = screen.getByLabelText('other');
      other.focus();
      fireEvent.mouseDown(other);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(other);
    });
  });
});
