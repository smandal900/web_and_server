import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { DbTablePage } from '../../api/types';
import Database from './Database';

const api = vi.hoisted(() => ({ getDbTables: vi.fn(), getDbTable: vi.fn() }));
vi.mock('../../api/admin', () => api);

const TABLES = [
  { name: 'albums', columns: 3, rows: 0 },
  { name: 'error_logs', columns: 2, rows: 250 },
  { name: 'users', columns: 4, rows: 2 },
];
const LONG = 'Error: something failed\n    at one (a.js:1)\n    at two (b.js:2)';

const pageOf = (name: string, over: Partial<DbTablePage> = {}): DbTablePage => ({
  name,
  columns: [
    { name: 'id', type: 'INTEGER', primaryKey: true },
    { name: 'note', type: 'TEXT', primaryKey: false },
  ],
  rows: [[1, 'first']],
  total: 1,
  page: 1,
  size: 100,
  ...over,
});

const USERS = pageOf('users', {
  columns: [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'password_hash', type: 'TEXT', primaryKey: false },
    { name: 'pin_hash', type: 'TEXT', primaryKey: false },
    { name: 'stack', type: 'TEXT', primaryKey: false },
    { name: 'blobby', type: 'BLOB', primaryKey: false },
    { name: 'blank', type: 'TEXT', primaryKey: false },
  ],
  rows: [['u1', { hidden: true }, null, LONG, { blob: 512 }, '']],
  total: 2,
});

function draw(at = '/admin/database') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/admin/database/:table?" element={<Database />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The header button of a table's section (its name starts the button's text). */
const header = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) });
/** Open a table's section and wait for its rows' region. */
async function open(name: string) {
  fireEvent.click(await header(name));
  return screen.findByRole('region', { name });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getDbTables.mockResolvedValue({ tables: TABLES });
  api.getDbTable.mockImplementation(async (name: string) => (name === 'users' ? USERS : name === 'albums' ? pageOf(name, { rows: [], total: 0 }) : pageOf(name, { rows: [[1, 'a']], total: 250 })));
});

describe('the Database admin page', () => {
  it('lists every table as a closed section with its row and column counts, and asks for no rows yet', async () => {
    draw();
    await header('albums');
    const sections = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'));
    expect(sections.map((b) => b.textContent)).toEqual(['albums0 rows · 3 columns', 'error_logs250 rows · 2 columns', 'users2 rows · 4 columns']);
    expect(sections.map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false']);
    expect(api.getDbTable).not.toHaveBeenCalled();
    expect(screen.queryByRole('tab')).toBeNull(); // sections, not tabs
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('opens a table to show its rows (asking for page 1 only then) and hides them again when it is closed', async () => {
    draw();
    const region = await open('users');
    expect(api.getDbTable).toHaveBeenCalledTimes(1);
    expect(api.getDbTable).toHaveBeenCalledWith('users', 1, 100);
    expect(within(region).getByText('u1')).toBeTruthy();
    expect((await header('users')).getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(await header('users'));
    expect(screen.queryByRole('region', { name: 'users' })).toBeNull();
    expect((await header('users')).getAttribute('aria-expanded')).toBe('false');
  });

  it('starts with the table named in the address open and the others closed, and the note about hidden credentials is there', async () => {
    draw('/admin/database/users');
    expect(await screen.findByRole('region', { name: 'users' })).toBeTruthy();
    expect((await header('users')).getAttribute('aria-expanded')).toBe('true');
    expect((await header('error_logs')).getAttribute('aria-expanded')).toBe('false');
    expect(api.getDbTable).toHaveBeenCalledTimes(1);
    expect(api.getDbTable).toHaveBeenCalledWith('users', 1, 100);
    expect(screen.getByText(/never shown/)).toBeTruthy();
  });

  it('keeps one table open at a time: opening another closes the one that was open', async () => {
    draw();
    await open('users');
    expect(api.getDbTable).toHaveBeenCalledWith('users', 1, 100);
    await open('error_logs');
    expect(api.getDbTable).toHaveBeenCalledWith('error_logs', 1, 100);
    expect(screen.queryByRole('region', { name: 'users' })).toBeNull(); // its rows are gone, not only hidden
    expect((await header('users')).getAttribute('aria-expanded')).toBe('false');
    expect((await header('error_logs')).getAttribute('aria-expanded')).toBe('true');
    const openOnes = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-expanded') === 'true');
    expect(openOnes.length).toBe(1);
    // and the closed one is not asked for again until it is opened again
    expect(api.getDbTable).toHaveBeenCalledTimes(2);
  });

  it('clicking the open table closes it and leaves none open', async () => {
    draw();
    await open('users');
    fireEvent.click(await header('users'));
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-expanded') === 'true').length).toBe(0);
    expect(screen.queryByRole('region', { name: 'users' })).toBeNull();
  });

  it('shows each kind of value in its own way: a hidden credential, NULL, a BLOB by size, empty text', async () => {
    draw('/admin/database/users');
    const region = await screen.findByRole('region', { name: 'users' });
    const row = within(region).getAllByRole('row')[1];
    expect(within(row).getByText('hidden')).toBeTruthy();
    expect(within(row).getByText('NULL')).toBeTruthy();
    expect(within(row).getByText('BLOB, 512 B')).toBeTruthy();
    expect(within(row).getByText('(empty text)')).toBeTruthy();
    expect(within(row).getByText('u1')).toBeTruthy();
    // the column names are shown as they are in the database, with their type and the key marked
    expect(within(region).getByText('password_hash')).toBeTruthy();
    expect(within(region).getAllByTitle('Primary key').length).toBe(1);
  });

  it('cuts a long text short until its row is clicked, then shows all of it', async () => {
    draw('/admin/database/users');
    const region = await screen.findByRole('region', { name: 'users' });
    const row = within(region).getAllByRole('row')[1];
    const text = within(row).getByText((c) => c.startsWith('Error: something failed'));
    expect(text.className).toContain('truncate');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(text.className).not.toContain('truncate');
    expect(text.className).toContain('whitespace-pre-wrap');
    fireEvent.click(row);
    expect(text.className).toContain('truncate');
  });

  it('highlights a hovered or expanded row with a tint of the primary colour, never with the neutral grey', async () => {
    // The open accordion body is a light primary tint. In dark mode the neutral `panel-2` grey is DARKER than that tint, so a
    // highlight made with it showed up as a near-black patch (found in a real browser, not by the other tests).
    draw('/admin/database/users');
    const region = await screen.findByRole('region', { name: 'users' });
    const row = within(region).getAllByRole('row')[1];
    expect(row.className).toContain('hover:bg-primary/10');
    expect(row.className).not.toContain('panel-2');
    expect(row.className).not.toContain('bg-primary/15'); // not highlighted until it is expanded
    fireEvent.click(row);
    expect(row.className).toContain('bg-primary/15');
    expect(row.className).not.toContain('panel-2');
    fireEvent.click(row);
    expect(row.className).not.toContain('bg-primary/15');
  });

  it('pages through a big table: 250 rows is 3 pages of 100, with first, previous, next and last', async () => {
    draw('/admin/database/error_logs');
    const region = await screen.findByRole('region', { name: 'error_logs' });
    const here = within(region);
    expect((await here.findAllByText('Page 1 of 3')).length).toBe(2); // above and below the rows
    expect(here.getAllByRole('button', { name: 'Previous' })[0].hasAttribute('disabled')).toBe(true);
    expect(here.getAllByRole('button', { name: 'First page' })[0].hasAttribute('disabled')).toBe(true);

    fireEvent.click(here.getAllByRole('button', { name: 'Next' })[0]);
    expect((await here.findAllByText('Page 2 of 3')).length).toBe(2);
    expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 2, 100);

    fireEvent.click(here.getAllByRole('button', { name: 'Last page' })[0]);
    expect((await here.findAllByText('Page 3 of 3')).length).toBe(2);
    expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 3, 100);
    expect(here.getAllByRole('button', { name: 'Next' })[0].hasAttribute('disabled')).toBe(true);

    fireEvent.click(here.getAllByRole('button', { name: 'First page' })[0]);
    expect((await here.findAllByText('Page 1 of 3')).length).toBe(2);
  });

  it('keeps the rows of the page before, dimmed and marked busy, while the next page is on its way', async () => {
    draw('/admin/database/error_logs');
    const region = await screen.findByRole('region', { name: 'error_logs' });
    await within(region).findAllByText('Page 1 of 3');
    let arrive!: (page: DbTablePage) => void;
    api.getDbTable.mockImplementationOnce(() => new Promise<DbTablePage>((resolve) => (arrive = resolve)));
    fireEvent.click(within(region).getAllByRole('button', { name: 'Next' })[0]);

    const busy = await waitFor(() => {
      const el = region.querySelector('[aria-busy="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(busy.className).toContain('opacity-50');
    expect(within(busy).getByText('a')).toBeTruthy(); // page 1's row is still there, not an empty table or a spinner
    expect(region.querySelector('[aria-busy="false"]')).toBeNull();

    arrive(pageOf('error_logs', { rows: [[101, 'on page 2']], total: 250, page: 2 }));
    expect(await within(region).findByText('on page 2')).toBeTruthy();
    expect(region.querySelector('[aria-busy="true"]')).toBeNull();
    expect(region.querySelector('[aria-busy="false"]')!.className).not.toContain('opacity-50');
  });

  it('starts at page 1 again when a table is closed and opened again', async () => {
    draw('/admin/database/error_logs');
    const region = await screen.findByRole('region', { name: 'error_logs' });
    await within(region).findAllByText('Page 1 of 3');
    fireEvent.click(within(region).getAllByRole('button', { name: 'Next' })[0]);
    await within(region).findAllByText('Page 2 of 3');

    fireEvent.click(await header('error_logs')); // close
    expect(screen.queryByRole('region', { name: 'error_logs' })).toBeNull();
    const again = await open('error_logs');
    expect((await within(again).findAllByText('Page 1 of 3')).length).toBe(2);
    expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 100);
  });

  it('opening another table closes the one on page 2, which starts at page 1 again when it is opened later', async () => {
    draw('/admin/database/error_logs');
    const logs = await screen.findByRole('region', { name: 'error_logs' });
    await within(logs).findAllByText('Page 1 of 3');
    fireEvent.click(within(logs).getAllByRole('button', { name: 'Next' })[0]);
    await within(logs).findAllByText('Page 2 of 3');
    await open('users');
    expect(screen.queryByRole('region', { name: 'error_logs' })).toBeNull();
    const again = await open('error_logs');
    expect((await within(again).findAllByText('Page 1 of 3')).length).toBe(2);
    expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 100);
  });

  it('goes back to the last page that still exists when rows were deleted meanwhile', async () => {
    draw('/admin/database/error_logs');
    const region = await screen.findByRole('region', { name: 'error_logs' });
    await within(region).findAllByText('Page 1 of 3');
    fireEvent.click(within(region).getAllByRole('button', { name: 'Last page' })[0]);
    await within(region).findAllByText('Page 3 of 3');
    // 250 rows became 120: page 3 is gone
    api.getDbTable.mockImplementation(async (name: string, page: number) => pageOf(name, { rows: page > 2 ? [] : [[1, 'a']], total: 120, page }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await within(region).findAllByText('Page 2 of 2')).length).toBe(2);
  });

  it('says that an empty table is empty, with no table of rows', async () => {
    draw();
    fireEvent.click(await header('albums'));
    expect(await screen.findByText('This table is empty')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('region', { name: 'albums' })).toBeNull();
    expect((await header('albums')).getAttribute('aria-expanded')).toBe('true');
  });

  it('shows no page buttons when everything fits on one page', async () => {
    draw('/admin/database/users');
    const region = await screen.findByRole('region', { name: 'users' });
    expect(within(region).queryByRole('button', { name: 'Next' })).toBeNull();
  });

  describe('Entries per page', () => {
    // like the real server: answers with the page size it was asked for
    const honouringSize = (total: number) =>
      api.getDbTable.mockImplementation(async (name: string, page: number, size: number) => pageOf(name, { rows: [[page, `row-${size}`]], total, page, size }));
    const sizeSelect = (region: HTMLElement) => within(region).getByLabelText('Entries per page') as HTMLSelectElement;

    it('offers 25, 50, 100 and 200, starting at 100', async () => {
      draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      expect(sizeSelect(region).value).toBe('100');
      expect([...sizeSelect(region).options].map((o) => o.value)).toEqual(['25', '50', '100', '200']);
    });

    it('asks the server for the new size, starting again at page 1, and the page count follows', async () => {
      honouringSize(250);
      draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      fireEvent.click(within(region).getAllByRole('button', { name: 'Next' })[0]);
      expect((await within(region).findAllByText('Page 2 of 3')).length).toBe(2);

      fireEvent.change(sizeSelect(region), { target: { value: '25' } });
      expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 25);
      expect((await within(region).findAllByText('Page 1 of 10')).length).toBe(2);
      expect(await within(region).findByText('row-25')).toBeTruthy();

      fireEvent.change(sizeSelect(region), { target: { value: '200' } });
      expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 200);
      expect((await within(region).findAllByText('Page 1 of 2')).length).toBe(2);
    });

    it('closes the opened row when the size changes', async () => {
      honouringSize(250);
      draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      const row = (await within(region).findByText('row-100')).closest('tr')!;
      fireEvent.click(row);
      expect(row.getAttribute('aria-expanded')).toBe('true');
      fireEvent.change(sizeSelect(region), { target: { value: '50' } });
      const after = (await within(region).findByText('row-50')).closest('tr')!;
      expect(after.getAttribute('aria-expanded')).toBe('false');
    });

    it('is remembered, and every table opened later uses it', async () => {
      honouringSize(250);
      const first = draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      fireEvent.change(sizeSelect(region), { target: { value: '50' } });
      await within(region).findByText('row-50');
      expect(localStorage.getItem('database-page-size')).toBe('50');

      first.unmount();
      draw('/admin/database/error_logs');
      const again = await screen.findByRole('region', { name: 'error_logs' });
      expect(sizeSelect(again).value).toBe('50');
      expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 50);
    });

    it('ignores a remembered size that is not on offer', async () => {
      localStorage.setItem('database-page-size', '7');
      draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      expect(sizeSelect(region).value).toBe('100');
      expect(api.getDbTable).toHaveBeenLastCalledWith('error_logs', 1, 100);
    });

    it('is there for a table of one page that is longer than 25 rows, with no page buttons above the rows', async () => {
      honouringSize(60);
      draw('/admin/database/error_logs');
      const region = await screen.findByRole('region', { name: 'error_logs' });
      expect(sizeSelect(region).value).toBe('100');
      expect(within(region).getAllByText('Page 1 of 1')).toHaveLength(1); // only the bar below the rows
      fireEvent.change(sizeSelect(region), { target: { value: '25' } });
      expect((await within(region).findAllByText('Page 1 of 3')).length).toBe(2);
    });

    it('is not shown for a table of 25 rows or fewer', async () => {
      draw('/admin/database/users');
      const region = await screen.findByRole('region', { name: 'users' });
      expect(within(region).queryByLabelText('Entries per page')).toBeNull();
    });
  });

  it('Refresh reads the counts and the open tables again', async () => {
    draw('/admin/database/users');
    await screen.findByRole('region', { name: 'users' });
    expect((await header('users')).textContent).toBe('users2 rows · 4 columns');
    api.getDbTables.mockResolvedValue({ tables: [TABLES[0], TABLES[1], { name: 'users', columns: 4, rows: 5 }] });
    api.getDbTable.mockImplementation(async (name: string) => pageOf(name, { rows: [[1, 'after refresh']], total: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(async () => expect((await header('users')).textContent).toBe('users5 rows · 4 columns'));
    expect(await screen.findByText('after refresh')).toBeTruthy();
  });

  it('says what went wrong, in words, when a table cannot be read', async () => {
    api.getDbTable.mockRejectedValue(new ApiError(500, 'The database is busy'));
    draw();
    await header('users');
    fireEvent.click(await header('users'));
    expect((await screen.findByRole('alert')).textContent).toBe('The database is busy');
    expect((await header('users')).getAttribute('aria-expanded')).toBe('true');
  });

  it('says what went wrong when the list of tables cannot be read', async () => {
    api.getDbTables.mockRejectedValue(new ApiError(403, 'Forbidden'));
    draw();
    expect((await screen.findByRole('alert')).textContent).toBe('Forbidden');
  });
});
