import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotSupportedError } from '../api/client';
import * as api from '../api/assets';
import { downloadAssets } from './download';

vi.mock('../api/assets', () => ({
  createDownloadLink: vi.fn(),
  downloadZipUrl: (token: string) => `/api/download/zip/${token}`,
  originalUrl: (id: string) => `/api/assets/${id}/original`,
  saveFile: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('downloadAssets', () => {
  it('one photo is a plain link: no zip, no link made on the server', async () => {
    const notes = { preparing: vi.fn() };
    expect(await downloadAssets(['a'], undefined, notes)).toBe('single');
    expect(api.saveFile).toHaveBeenCalledWith('/api/assets/a/original', '');
    expect(api.createDownloadLink).not.toHaveBeenCalled();
    expect(notes.preparing).not.toHaveBeenCalled();
  });

  it('several photos are ONE link with a token, however many there are, and the user is told it is being prepared', async () => {
    vi.mocked(api.createDownloadLink).mockResolvedValue({ token: 'abc123', size: 5, name: '2024-01-05.zip' });
    const notes = { preparing: vi.fn() };
    const ids = Array.from({ length: 5000 }, (_, i) => `p${i}`);
    expect(await downloadAssets(ids, undefined, notes)).toBe('zip');
    expect(notes.preparing).toHaveBeenCalledOnce();
    expect(api.createDownloadLink).toHaveBeenCalledTimes(1);
    expect(api.createDownloadLink).toHaveBeenCalledWith(ids, undefined);
    expect(api.saveFile).toHaveBeenCalledTimes(1);
    expect(api.saveFile).toHaveBeenCalledWith('/api/download/zip/abc123', '');
  });

  it('what the photos are (an album, select all) goes to the link, so the server can name the zip; without it nothing extra is sent', async () => {
    vi.mocked(api.createDownloadLink).mockResolvedValue({ token: 'abc123', size: 5, name: 'Goa.zip' });
    await downloadAssets(['a', 'b'], undefined, {}, { albumId: 'alb1' });
    expect(api.createDownloadLink).toHaveBeenLastCalledWith(['a', 'b'], { albumId: 'alb1' });
    await downloadAssets(['a', 'b'], undefined, {}, { kind: 'all' });
    expect(api.createDownloadLink).toHaveBeenLastCalledWith(['a', 'b'], { kind: 'all' });
    await downloadAssets(['a', 'b']);
    expect(api.createDownloadLink).toHaveBeenLastCalledWith(['a', 'b'], undefined);
  });

  it('an error from the server (nothing to download, no access) is passed on, and nothing is saved', async () => {
    vi.mocked(api.createDownloadLink).mockRejectedValue(new Error('No assets to download'));
    await expect(downloadAssets(['x', 'y'])).rejects.toThrow('No assets to download');
    expect(api.saveFile).not.toHaveBeenCalled();
  });

  it('a server that cannot make zips gets the files one by one', async () => {
    vi.useFakeTimers();
    vi.mocked(api.createDownloadLink).mockRejectedValue(new NotSupportedError('POST /download/link'));
    const result = downloadAssets(['a', 'b'], 'key');
    await vi.runAllTimersAsync();
    expect(await result).toBe('each');
    expect(api.saveFile).toHaveBeenCalledTimes(2);
    expect(api.saveFile).toHaveBeenNthCalledWith(1, '/api/assets/a/original', '');
    expect(api.saveFile).toHaveBeenNthCalledWith(2, '/api/assets/b/original', '');
  });
});
