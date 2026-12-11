import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotSupportedError } from '../api/client';
import * as api from '../api/assets';
import { downloadAssets } from './download';

vi.mock('../api/assets', () => ({
  downloadArchive: vi.fn(),
  getDownloadInfo: vi.fn(),
  originalUrl: (id: string) => `/api/assets/${id}/original`,
  saveFile: vi.fn(),
}));

const blob = (text: string) => new Blob([text]);
const archive = (ids: string[]) => ({ assetIds: ids, size: ids.length });

beforeEach(() => {
  vi.useFakeTimers();
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(api.downloadArchive).mockResolvedValue(blob('zip'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Runs the download to the end, letting the pauses between files pass. */
async function finish<T>(promise: Promise<T>) {
  await vi.runAllTimersAsync();
  return promise;
}

describe('downloadAssets', () => {
  it('one photo is a plain link: no zip, no questions to the server', async () => {
    const notes = { preparing: vi.fn(), split: vi.fn() };
    expect(await downloadAssets(['a'], undefined, notes)).toBe('single');
    expect(api.saveFile).toHaveBeenCalledWith('/api/assets/a/original', '');
    expect(api.getDownloadInfo).not.toHaveBeenCalled();
    expect(notes.preparing).not.toHaveBeenCalled();
  });

  it('several photos that fit are one photos.zip, and the user is told it is being prepared', async () => {
    vi.mocked(api.getDownloadInfo).mockResolvedValue({ archives: [archive(['a', 'b'])], totalSize: 2 });
    const notes = { preparing: vi.fn(), split: vi.fn() };
    expect(await finish(downloadAssets(['a', 'b'], undefined, notes))).toBe('zip');
    expect(notes.preparing).toHaveBeenCalledOnce();
    expect(notes.split).not.toHaveBeenCalled();
    expect(api.downloadArchive).toHaveBeenCalledTimes(1);
    expect(api.downloadArchive).toHaveBeenCalledWith(['a', 'b']);
    expect(api.saveFile).toHaveBeenCalledWith('blob:test', 'photos.zip');
  });

  it('photos that do not fit in one zip come as several numbered zips, one after the other', async () => {
    vi.mocked(api.getDownloadInfo).mockResolvedValue({ archives: [archive(['a', 'b']), archive(['c']), archive(['d', 'e'])], totalSize: 5 });
    const order: string[] = [];
    vi.mocked(api.downloadArchive).mockImplementation(async (ids) => (order.push(`fetch ${ids.join('')}`), blob(ids.join(''))));
    vi.mocked(api.saveFile).mockImplementation((_href, name) => void order.push(`save ${name}`));
    const notes = { preparing: vi.fn(), split: vi.fn() };

    expect(await finish(downloadAssets(['a', 'b', 'c', 'd', 'e'], undefined, notes))).toBe('zip');
    expect(notes.split).toHaveBeenCalledWith(3);
    expect(order).toEqual(['fetch ab', 'save photos-1.zip', 'fetch c', 'save photos-2.zip', 'fetch de', 'save photos-3.zip']);
  });

  it('an error while splitting is passed on, so the caller can show it', async () => {
    vi.mocked(api.getDownloadInfo).mockResolvedValue({ archives: [archive(['a']), archive(['b'])], totalSize: 2 });
    vi.mocked(api.downloadArchive).mockResolvedValueOnce(blob('1')).mockRejectedValueOnce(new Error('disk gone'));
    const result = downloadAssets(['a', 'b']).catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await result).toBe('disk gone');
    expect(api.saveFile).toHaveBeenCalledTimes(1); // the first zip was already saved
  });

  it('a server that cannot make zips gets the files one by one', async () => {
    vi.mocked(api.getDownloadInfo).mockRejectedValue(new NotSupportedError('POST /download/info'));
    expect(await finish(downloadAssets(['a', 'b'], 'key'))).toBe('each');
    expect(api.saveFile).toHaveBeenCalledTimes(2);
    expect(api.saveFile).toHaveBeenNthCalledWith(1, '/api/assets/a/original', '');
    expect(api.saveFile).toHaveBeenNthCalledWith(2, '/api/assets/b/original', '');
  });

  it('an empty answer from the server still asks for the zip, so the server explains why there is nothing', async () => {
    vi.mocked(api.getDownloadInfo).mockResolvedValue({ archives: [], totalSize: 0 });
    vi.mocked(api.downloadArchive).mockRejectedValue(new Error('No assets to download'));
    const result = downloadAssets(['x', 'y']).catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await result).toBe('No assets to download');
  });
});
