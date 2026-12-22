import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GridAsset } from '../components/timeline/gridAsset';
import { useAssetActions } from './useAssetActions';

const updateAssets = vi.fn(async () => undefined);
const getAuthStatus = vi.fn();
vi.mock('../api/assets', async (original) => ({ ...(await original<object>()), updateAssets: (...a: unknown[]) => updateAssets(...(a as [])) }));
vi.mock('../api/core', async (original) => ({ ...(await original<object>()), getAuthStatus: () => getAuthStatus() }));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock('../state/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('./useDownload', () => ({ useDownload: () => vi.fn() }));

const photo = { id: 'p1', isFavorite: false, isArchived: false, isLocked: false, stackCount: 0 } as unknown as GridAsset;
let here = '';
const Where = () => {
  const l = useLocation();
  here = l.pathname + l.search;
  return null;
};

function setup() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/photos?type=IMAGE']}>
        <Where />
        {children}
      </MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useAssetActions([photo], {}, () => undefined), { wrapper });
}

beforeEach(() => {
  updateAssets.mockClear();
  getAuthStatus.mockReset();
});

describe('Move to locked folder', () => {
  it('goes to the PIN screen, and back here afterwards, when the session is not unlocked', async () => {
    getAuthStatus.mockResolvedValue({ isElevated: false, password: true, pinCode: true });
    const { result } = setup();
    result.current.actions.lock.run();
    await waitFor(() => expect(here).toBe('/auth/pin-prompt?continue=%2Fphotos%3Ftype%3DIMAGE'));
    expect(updateAssets).not.toHaveBeenCalled();
  });

  it('also goes to the PIN screen when there is no PIN yet (that screen creates one)', async () => {
    getAuthStatus.mockResolvedValue({ isElevated: false, password: true, pinCode: false });
    const { result } = setup();
    result.current.actions.lock.run();
    await waitFor(() => expect(here).toContain('/auth/pin-prompt'));
    expect(updateAssets).not.toHaveBeenCalled();
  });

  it('moves the photo when the session is unlocked', async () => {
    getAuthStatus.mockResolvedValue({ isElevated: true, password: true, pinCode: true });
    const { result } = setup();
    result.current.actions.lock.run();
    await waitFor(() => expect(updateAssets).toHaveBeenCalledWith(['p1'], { visibility: 'locked' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Moved to locked folder'));
    expect(here).toBe('/photos?type=IMAGE');
  });
});
