import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset } from '../../api/types';
import Documents from './Documents';

const api = vi.hoisted(() => ({ getDocuments: vi.fn(), deleteAssets: vi.fn(), dismissDocuments: vi.fn() }));
vi.mock('../../api/library', () => ({ getDocuments: api.getDocuments, dismissDocuments: api.dismissDocuments }));
vi.mock('../../api/assets', () => ({ deleteAssets: api.deleteAssets, thumbnailUrl: (id: string) => `/thumb/${id}` }));
vi.mock('../../hooks/useRun', () => ({ useRun: () => async (fn: () => Promise<unknown>) => (await fn(), { ok: true }) }));

const HOUR = 3_600_000;
/** scan-1 is the newest, one hour apart (the server sends them best match first, so the scores fall the same way). */
const doc = (i: number, n: number, taken = Date.UTC(2026, 0, 2) + (n - i) * HOUR) =>
  ({ id: `d${i}`, originalFileName: `scan-${i}.jpg`, fileCreatedAt: new Date(taken).toISOString(), localDateTime: new Date(taken).toISOString(), exifInfo: { fileSizeInByte: 2048 } }) as unknown as Asset;
const docs = (n: number) => Array.from({ length: n }, (_, i) => doc(i + 1, n));

function show(n: number, assets = docs(n), scores: Record<string, number> = Object.fromEntries(assets.map((a, i) => [a.id, 100 - i]))) {
  api.getDocuments.mockResolvedValue({ assets, scores, waiting: 0 });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Documents />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const names = () => screen.queryAllByText(/^scan-\d+\.jpg$/).map((e) => e.textContent);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('Documents page', () => {
  it('starts in the list view with 24 entries per page', async () => {
    show(30);
    await screen.findByText('scan-1.jpg');
    expect(screen.getByRole('table')).toBeTruthy();
    expect(names()).toHaveLength(24);
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect((screen.getByLabelText('Entries per page') as HTMLSelectElement).value).toBe('24');
  });

  it('switches to the thumbnail view and keeps that choice', async () => {
    const first = show(5);
    await screen.findByText('scan-1.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'Thumbnail view' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(localStorage.getItem('documents-view')).toBe('thumbnails');

    first.unmount();
    show(5);
    await screen.findByText('scan-1.jpg');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'List view' })).toBeTruthy();
  });

  it('pages through the list and changes the entries per page', async () => {
    show(30);
    await screen.findByText('scan-1.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(names()).toEqual(['scan-25.jpg', 'scan-26.jpg', 'scan-27.jpg', 'scan-28.jpg', 'scan-29.jpg', 'scan-30.jpg']);
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);

    // a new page size starts again at page 1
    fireEvent.change(screen.getByLabelText('Entries per page'), { target: { value: '12' } });
    expect(names()).toHaveLength(12);
    expect(names()[0]).toBe('scan-1.jpg');
    expect(screen.getByText('Page 1 of 3')).toBeTruthy();
    expect(localStorage.getItem('documents-page-size')).toBe('12');

    fireEvent.click(screen.getByRole('button', { name: 'Last page' }));
    expect(names()).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'First page' }));
    expect(names()[0]).toBe('scan-1.jpg');
  });

  it('remembers the entries per page', async () => {
    localStorage.setItem('documents-page-size', '48');
    show(60);
    await screen.findByText('scan-1.jpg');
    expect(names()).toHaveLength(48);
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
  });

  it('ignores a saved page size that is not on offer', async () => {
    localStorage.setItem('documents-page-size', '7');
    show(30);
    await screen.findByText('scan-1.jpg');
    expect(names()).toHaveLength(24);
  });

  it('keeps chosen documents chosen on other pages and counts them all', async () => {
    show(30);
    await screen.findByText('scan-1.jpg');
    const row = (name: string) => screen.getByText(name).closest('tr')!;
    fireEvent.click(within(row('scan-1.jpg')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(within(row('scan-25.jpg')).getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Delete 2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect((within(row('scan-1.jpg')).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('chooses in the thumbnail view too', async () => {
    localStorage.setItem('documents-view', 'thumbnails');
    show(3);
    await screen.findByText('scan-1.jpg');
    const tile = screen.getByText('scan-2.jpg').closest('li')!;
    fireEvent.click(within(tile).getByRole('checkbox'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete 1' })).toBeTruthy());
  });

  describe('Select all on this page', () => {
    const all = () => screen.getByLabelText('Select all on this page') as HTMLInputElement;

    it('chooses every item of the page shown, and only those', async () => {
      show(30);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(all());
      expect(screen.getByRole('button', { name: 'Delete 24' })).toBeTruthy();
      expect(all().checked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(all().checked).toBe(false); // the other page has none chosen yet
      expect(all().indeterminate).toBe(false);
    });

    it('clears only the page shown and keeps what was chosen on other pages', async () => {
      show(30);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(all()); // 24 on page 1
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      fireEvent.click(all()); // + 6 on page 2
      expect(screen.getByRole('button', { name: 'Delete 30' })).toBeTruthy();
      fireEvent.click(all()); // clears page 2 again
      expect(screen.getByRole('button', { name: 'Delete 24' })).toBeTruthy();
      expect(all().checked).toBe(false);
    });

    it('is half filled when only some of the page are chosen, and a click then chooses the rest', async () => {
      show(30);
      await screen.findByText('scan-1.jpg');
      const row = screen.getByText('scan-3.jpg').closest('tr')!;
      fireEvent.click(within(row).getByRole('checkbox'));
      expect(all().checked).toBe(false);
      expect(all().indeterminate).toBe(true);
      fireEvent.click(all());
      expect(screen.getByRole('button', { name: 'Delete 24' })).toBeTruthy();
      expect(all().indeterminate).toBe(false);
      expect(all().checked).toBe(true);
    });

    it('follows the entries per page, and works in the thumbnail view', async () => {
      localStorage.setItem('documents-view', 'thumbnails');
      show(30);
      await screen.findByText('scan-1.jpg');
      fireEvent.change(screen.getByLabelText('Entries per page'), { target: { value: '12' } });
      fireEvent.click(all());
      expect(screen.getByRole('button', { name: 'Delete 12' })).toBeTruthy();
    });
  });

  describe('sorting', () => {
    const date = () => screen.getByLabelText('Date') as HTMLSelectElement;
    const score = () => screen.getByLabelText('Score') as HTMLSelectElement;

    it('starts with the newest first and the high-scoring first', async () => {
      show(30);
      await screen.findByText('scan-1.jpg');
      expect(date().value).toBe('newest');
      expect(score().value).toBe('high');
      expect(names().slice(0, 2)).toEqual(['scan-1.jpg', 'scan-2.jpg']);
      expect([...date().options].map((o) => o.textContent)).toEqual(['Newest first', 'Oldest first']);
      expect([...score().options].map((o) => o.textContent)).toEqual(['High-scoring first', 'Low-score first']);
    });

    it('oldest first reverses the list, back at page 1, and is remembered', async () => {
      const first = show(30);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      fireEvent.change(date(), { target: { value: 'oldest' } });
      expect(screen.getByText('Page 1 of 2')).toBeTruthy();
      expect(names().slice(0, 2)).toEqual(['scan-30.jpg', 'scan-29.jpg']);
      expect(localStorage.getItem('documents-date-order')).toBe('oldest');

      first.unmount();
      show(30);
      await screen.findByText('scan-30.jpg');
      expect(date().value).toBe('oldest');
    });

    it('the date decides first: a newer low-score document comes before an older high-score one', async () => {
      const older = doc(1, 2, Date.UTC(2026, 0, 1));
      const newer = doc(2, 2, Date.UTC(2026, 0, 5));
      show(2, [older, newer], { d1: 99, d2: 71 });
      await screen.findByText('scan-1.jpg');
      expect(names()).toEqual(['scan-2.jpg', 'scan-1.jpg']);
      fireEvent.change(score(), { target: { value: 'low' } });
      expect(names()).toEqual(['scan-2.jpg', 'scan-1.jpg']); // the score never overrides the date
      fireEvent.change(date(), { target: { value: 'oldest' } });
      expect(names()).toEqual(['scan-1.jpg', 'scan-2.jpg']);
    });

    it('the score orders documents of the same date, either way, and is remembered', async () => {
      const taken = Date.UTC(2026, 0, 3);
      const a = doc(1, 3, taken);
      const b = doc(2, 3, taken);
      const c = doc(3, 3, taken);
      const first = show(3, [a, b, c], { d1: 80, d2: 95, d3: 70 });
      await screen.findByText('scan-1.jpg');
      expect(names()).toEqual(['scan-2.jpg', 'scan-1.jpg', 'scan-3.jpg']); // high-scoring first
      fireEvent.change(score(), { target: { value: 'low' } });
      expect(names()).toEqual(['scan-3.jpg', 'scan-1.jpg', 'scan-2.jpg']);
      expect(localStorage.getItem('documents-score-order')).toBe('low');

      first.unmount();
      show(3, [a, b, c], { d1: 80, d2: 95, d3: 70 });
      await screen.findByText('scan-1.jpg');
      expect(score().value).toBe('low');
    });

    it('ignores a saved choice that is not on offer, and still shows documents without a score', async () => {
      localStorage.setItem('documents-date-order', 'sideways');
      localStorage.setItem('documents-score-order', 'x');
      show(2, docs(2), {});
      await screen.findByText('scan-1.jpg');
      expect(date().value).toBe('newest');
      expect(score().value).toBe('high');
      expect(names()).toHaveLength(2);
    });

    it('keeps the chosen documents chosen when the order changes', async () => {
      show(5);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(within(screen.getByText('scan-2.jpg').closest('tr')!).getByRole('checkbox'));
      fireEvent.change(date(), { target: { value: 'oldest' } });
      expect(screen.getByRole('button', { name: 'Delete 1' })).toBeTruthy();
      expect((within(screen.getByText('scan-2.jpg').closest('tr')!).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    });
  });

  describe('Not a document', () => {
    const button = (count: number) => screen.getByRole('button', { name: `Not a document (${count})` }) as HTMLButtonElement;

    it('is off until something is chosen', async () => {
      show(3);
      await screen.findByText('scan-1.jpg');
      expect(button(0).disabled).toBe(true);
      fireEvent.click(within(screen.getByText('scan-1.jpg').closest('tr')!).getByRole('checkbox'));
      expect(button(1).disabled).toBe(false);
    });

    it('sends every chosen id, also from other pages, then clears the choice and reloads the list', async () => {
      api.dismissDocuments.mockResolvedValue({ dismissed: 2 });
      show(30);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(within(screen.getByText('scan-1.jpg').closest('tr')!).getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      fireEvent.click(within(screen.getByText('scan-25.jpg').closest('tr')!).getByRole('checkbox'));
      fireEvent.click(button(2));
      await waitFor(() => expect(api.dismissDocuments).toHaveBeenCalledWith(['d1', 'd25']));
      await waitFor(() => expect(button(0).disabled).toBe(true));
      expect(api.deleteAssets).not.toHaveBeenCalled(); // nothing is moved to the trash
    });

    it('works in the thumbnail view too', async () => {
      localStorage.setItem('documents-view', 'thumbnails');
      api.dismissDocuments.mockResolvedValue({ dismissed: 1 });
      show(3);
      await screen.findByText('scan-1.jpg');
      fireEvent.click(within(screen.getByText('scan-2.jpg').closest('li')!).getByRole('checkbox'));
      fireEvent.click(button(1));
      await waitFor(() => expect(api.dismissDocuments).toHaveBeenCalledWith(['d2']));
    });
  });

  it('hides the pager when there is nothing to show', async () => {
    show(0);
    await screen.findByText('No documents found');
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
    expect(screen.queryByLabelText('Select all on this page')).toBeNull();
  });
});
