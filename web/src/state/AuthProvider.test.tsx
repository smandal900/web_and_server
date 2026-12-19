import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { AuthProvider, useAuth } from './AuthProvider';

const mocks = vi.hoisted(() => ({ getMe: vi.fn(), login: vi.fn(), logout: vi.fn(), keepAlive: vi.fn() }));
vi.mock('../api/core', () => ({ getMe: mocks.getMe, login: mocks.login, logout: mocks.logout, keepAlive: mocks.keepAlive }));

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>
    <AuthProvider>{children}</AuthProvider>
  </QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.getMe.mockRejectedValueOnce(new ApiError(401, 'Authentication required')).mockResolvedValue({ id: 'u1', isAdmin: false });
  mocks.login.mockResolvedValue({});
  mocks.keepAlive.mockResolvedValue({ expiresInSeconds: null });
});

describe('AuthProvider logout', () => {
  it('makes the user null for the pages that are open, and drops the cached data', async () => {
    mocks.getMe.mockReset().mockResolvedValue({ id: 'u1', isAdmin: false });
    mocks.logout.mockResolvedValue({ redirectUri: '/auth/login' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual({ id: 'u1', isAdmin: false }));
    qc.setQueryData(['albums'], [{ id: 'a1' }]);

    await act(() => result.current.logout());

    await waitFor(() => expect(result.current.user).toBeNull());
    expect(qc.getQueryData(['albums'])).toBeUndefined();
  });
});

describe('AuthProvider when the server asks to slow down', () => {
  it('waits the time the server named and asks again, with the spinner (isLoading) up the whole time', async () => {
    mocks.getMe.mockReset().mockRejectedValueOnce(new ApiError(429, 'Too many requests. Try again in 1 second.', 1)).mockResolvedValue({ id: 'u1', isAdmin: false });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(mocks.getMe).toHaveBeenCalledTimes(1));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isError).toBe(false);
    await waitFor(() => expect(result.current.user).toEqual({ id: 'u1', isAdmin: false }), { timeout: 3000 });
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
  });

  it('shows another failure at once, without asking again', async () => {
    mocks.getMe.mockReset().mockRejectedValue(new ApiError(500, 'boom'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeInstanceOf(ApiError);
  });
});

describe('AuthProvider login', () => {
  it('sends rememberMe, and a caller that says nothing (the first-admin page) is remembered', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toBeNull());
    await act(() => result.current.login('a@b.c', 'pw', false));
    expect(mocks.login).toHaveBeenLastCalledWith({ email: 'a@b.c', password: 'pw', rememberMe: false });
    await act(() => result.current.login('a@b.c', 'pw'));
    expect(mocks.login).toHaveBeenLastCalledWith({ email: 'a@b.c', password: 'pw', rememberMe: true });
  });

  it('drops what the closed pages of an earlier login cached, but keeps what a page is using right now', async () => {
    // An earlier login ended by itself: its pages are gone, their data is still cached.
    qc.setQueryData(['timeline', 'month'], { photos: ['someone else'] });
    qc.setQueryData(['albums'], [{ id: 'a1' }]);
    const { result } = renderHook(
      () => ({ auth: useAuth(), config: useQuery({ queryKey: ['public-config'], queryFn: async () => ({ ok: true }) }) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.auth.user).toBeNull());
    await waitFor(() => expect(result.current.config.data).toEqual({ ok: true })); // the login page's own query

    await act(() => result.current.auth.login('a@b.c', 'pw', true));

    expect(qc.getQueryData(['timeline', 'month'])).toBeUndefined();
    expect(qc.getQueryData(['albums'])).toBeUndefined();
    expect(qc.getQueryData(['public-config'])).toEqual({ ok: true });
    await waitFor(() => expect(result.current.auth.user).toEqual({ id: 'u1', isAdmin: false }));
  });
});
