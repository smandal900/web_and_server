// How many files the upload queue runs at once follows the admin's setting (GET /server/config, parallelUploads).
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadProvider, useUpload } from './UploadProvider';

const mocks = vi.hoisted(() => ({ getServerConfig: vi.fn(), uploadSingle: vi.fn() }));
vi.mock('../api/core', async (original) => ({
  ...(await original<typeof import('../api/core')>()),
  getServerConfig: mocks.getServerConfig,
  getMediaTypes: async () => ({ image: ['.jpg'], video: [] }),
}));
vi.mock('../api/uploads', async (original) => ({
  ...(await original<typeof import('../api/uploads')>()),
  bulkUploadCheck: async (assets: Array<{ id: string }>) => ({ results: assets.map((a) => ({ id: a.id, action: 'accept' })) }),
  uploadSingle: mocks.uploadSingle,
}));
vi.mock('../lib/sha1', () => ({ sha1Hex: async () => 'hash' }));
vi.mock('./AuthProvider', () => ({ useAuth: () => ({ markActive: () => undefined }) }));
vi.mock('./ToastProvider', () => ({ useToast: () => ({ error: () => undefined, success: () => undefined }) }));

let qc: QueryClient;
let limit: number;
/** Uploads that were started and have not been answered yet. */
let running: Array<() => void>;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>
    <UploadProvider>{children}</UploadProvider>
  </QueryClientProvider>
);
const files = (count: number) => Array.from({ length: count }, (_, i) => new File(['x'], `p${i}.jpg`, { type: 'image/jpeg' }));
const serverConfig = () => ({ chunkSize: 10 * 1024 * 1024, parallelUploads: limit });

/** Let everything that can happen without a timer happen. */
const settle = () => act(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 5));
});
/** The admin saved another number: the next GET /server/config gives it. */
const adminChooses = async (value: number) => {
  limit = value;
  await act(() => qc.invalidateQueries({ queryKey: ['server-config'] }));
  await settle();
};
const finishOne = async () => {
  await act(async () => running.shift()!());
  await settle();
};

beforeEach(() => {
  vi.clearAllMocks();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  limit = 2;
  running = [];
  mocks.getServerConfig.mockImplementation(async () => serverConfig());
  mocks.uploadSingle.mockImplementation(
    () => new Promise((resolve) => running.push(() => resolve({ id: 'a', status: 'created' }))),
  );
});
afterEach(() => vi.useRealTimers());

async function start(count: number) {
  const view = renderHook(() => useUpload(), { wrapper });
  await waitFor(() => expect(qc.getQueryData(['server-config'])).toBeDefined());
  await waitFor(() => expect(qc.getQueryData(['media-types'])).toBeDefined());
  await act(async () => view.result.current.addFiles(files(count)));
  await settle();
  return view;
}
const done = (view: Awaited<ReturnType<typeof start>>) => view.result.current.items.filter((i) => i.status === 'done').length;

describe('files uploaded at the same time', () => {
  it.each([1, 2, 5])('runs as many as the server says: %i', async (value) => {
    limit = value;
    await start(8);
    expect(running.length).toBe(value);
  });

  it('runs 2 when the server does not say (an older server)', async () => {
    mocks.getServerConfig.mockResolvedValue({ chunkSize: 10 * 1024 * 1024 });
    await start(5);
    expect(running.length).toBe(2);
  });

  it('starts more at once when the number is raised during an upload', async () => {
    await start(8);
    expect(running.length).toBe(2);
    await adminChooses(4);
    expect(running.length).toBe(4);
  });

  it('lets the running ones finish when the number is lowered, and starts no new one until there is room', async () => {
    limit = 4;
    const view = await start(10);
    expect(running.length).toBe(4);
    await adminChooses(1);
    expect(mocks.uploadSingle).toHaveBeenCalledTimes(4); // nothing new was started, and nothing was stopped
    await finishOne();
    await finishOne();
    await finishOne();
    expect(mocks.uploadSingle).toHaveBeenCalledTimes(4); // one is still running: that is the whole allowance
    await finishOne();
    expect(mocks.uploadSingle).toHaveBeenCalledTimes(5);
    expect(running.length).toBe(1);
    expect(done(view)).toBe(4);
  });

  it('asks again by itself while uploading, so a change made on another device reaches this tab', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start(8);
    expect(running.length).toBe(2);
    limit = 3; // saved elsewhere: nothing tells this tab
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await settle();
    expect(running.length).toBe(3);
  });

  it('asks as soon as uploading starts, so a change made since the page was opened counts', async () => {
    const view = renderHook(() => useUpload(), { wrapper });
    await waitFor(() => expect(qc.getQueryData(['server-config'])).toBeDefined());
    await waitFor(() => expect(qc.getQueryData(['media-types'])).toBeDefined());
    mocks.getServerConfig.mockClear();
    await act(async () => view.result.current.addFiles(files(3)));
    await settle();
    expect(mocks.getServerConfig).toHaveBeenCalledTimes(1);
  });
});
