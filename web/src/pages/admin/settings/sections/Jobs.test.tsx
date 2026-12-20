import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JobInfo } from '../../../../api/admin';
import Jobs, { percentOf } from './Jobs';

const jobs: JobInfo[] = [
  { id: 'faces', name: 'Recognize faces', text: 'Faces.', state: 'running', progress: { done: 1234, total: 5000 } },
  { id: 'documents', name: 'Find documents', text: 'Documents.', state: 'stopping', progress: { done: 10, total: 40 } },
  // a count left over in the status of a job that is over (an older server kept it): not shown
  { id: 'trash', name: 'Empty the old trash', text: 'Trash.', state: 'done', progress: { done: 903, total: 903 } },
  { id: 'duplicates', name: 'Find duplicate photos', text: 'Duplicates.', state: 'stopped', progress: { done: 5, total: 9 } },
  { id: 'previews', name: 'Delete old previews', text: 'Previews.', state: 'failed', progress: { done: 2, total: 9 } },
  { id: 'uploads', name: 'Clean up abandoned uploads', text: 'Uploads.', state: 'running' },
  { id: 'places', name: 'Name the places of photos', text: 'Places.', state: 'waiting', progress: { done: 1, total: 9 } },
  { id: 'similar', name: 'Group similar photos', text: 'Similar.', state: 'done', progress: { done: 0, total: 0 } },
  { id: 'create-previews', name: 'Create previews', text: 'Previews made.', state: 'paused', note: 'Created 3 previews before it paused' },
];

vi.mock('../../../../api/admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/admin')>()),
  getJobs: async () => ({ running: false, jobs }),
}));
vi.mock('../SchemaFields', () => ({ SchemaFields: () => null }));

describe('percentOf', () => {
  it('rounds down, and reads 100 only when it is all done', () => {
    expect(percentOf(0, 10)).toBe(0);
    expect(percentOf(1234, 5000)).toBe(24);
    expect(percentOf(9999, 10000)).toBe(99);
    expect(percentOf(10, 10)).toBe(100);
    expect(percentOf(12, 10)).toBe(100);
  });
});

describe('Jobs progress', () => {
  it('shows done of total with the percentage only for a job that runs or is stopping, and nothing for any other', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Jobs />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('1,234 / 5,000 (24%)')).toBeTruthy();
    expect(screen.getByText('10 / 40 (25%)')).toBeTruthy();
    expect(screen.queryByText(/903/)).toBeNull(); // done
    expect(screen.queryByText(/5 \/ 9/)).toBeNull(); // stopped
    expect(screen.queryByText(/2 \/ 9/)).toBeNull(); // failed
    expect(screen.queryByText(/1 \/ 9/)).toBeNull(); // waiting: its turn has not come
    expect(screen.queryByText(/0 \/ 0/)).toBeNull(); // no total
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
  });
});

describe('Jobs paused for an upload', () => {
  it('says the job is paused and starts again by itself, and still offers Stop for it', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Jobs />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Paused while a file uploads, it starts again when the uploads are over: Created 3 previews before it paused/)).toBeTruthy();
    // the paused job and the waiting and running ones can be stopped, the paused one is not offered "Run job"
    expect(screen.getAllByRole('button', { name: /Stop job/ }).length).toBeGreaterThanOrEqual(4);
  });
});
