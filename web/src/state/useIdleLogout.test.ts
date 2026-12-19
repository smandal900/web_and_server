import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { useIdleLogout } from './useIdleLogout';

const mocks = vi.hoisted(() => ({ keepAlive: vi.fn() }));
vi.mock('../api/core', () => ({ keepAlive: mocks.keepAlive }));

// The hook only finds out that a login has ended (a 401). Sending the page to the login screen is what `call` does for every 401
// (setUnauthorizedHandler in AuthProvider), so it is not part of these tests.

const MINUTE = 60_000;
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const touch = (type = 'pointermove') => window.dispatchEvent(new Event(type));
const calls = () => mocks.keepAlive.mock.calls.map(([active]) => active);

/** A page opened by a logged-in user whose login ends after 30 minutes without activity. */
async function open(expiresInSeconds: number | null = 1800) {
  mocks.keepAlive.mockResolvedValue({ expiresInSeconds });
  const view = renderHook(() => useIdleLogout(true));
  await advance(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.keepAlive.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('useIdleLogout', () => {
  it('asks once when the page opens, and says the user is active', async () => {
    await open();
    expect(calls()).toEqual([true]);
  });

  it('does nothing while nobody is logged in', async () => {
    renderHook(() => useIdleLogout(false));
    touch();
    await advance(40 * MINUTE);
    expect(mocks.keepAlive).not.toHaveBeenCalled();
  });

  it('stops watching a login that never runs out (a remembered one)', async () => {
    await open(null);
    await advance(40 * MINUTE);
    touch('keydown');
    await advance(0);
    expect(calls()).toEqual([true]);
  });

  it('tells the server about activity at most once a minute', async () => {
    await open();
    await advance(10_000);
    touch();
    await advance(0);
    expect(calls()).toEqual([true]); // too soon after the first one
    await advance(50_000); // the minute is over: the next check reports it
    expect(calls()).toEqual([true, true]);
  });

  it('reports at once when the user comes back after a quiet while', async () => {
    await open();
    await advance(20 * MINUTE);
    touch('wheel');
    await advance(0);
    expect(calls()).toEqual([true, true]);
  });

  it('says nothing while the user does nothing, asks at the deadline, and stops once the login has ended', async () => {
    await open();
    await advance(29 * MINUTE + 45_000);
    expect(calls()).toEqual([true]);
    mocks.keepAlive.mockRejectedValueOnce(new ApiError(401, 'Invalid user token'));
    await advance(30_000);
    expect(calls()).toEqual([true, false]); // asked only, did not say "active"
    await advance(5 * MINUTE); // the login is gone: no more questions
    touch();
    await advance(0);
    expect(calls()).toEqual([true, false]);
  });

  it('keeps going when another tab kept the login alive, and asks again later', async () => {
    await open();
    mocks.keepAlive.mockResolvedValue({ expiresInSeconds: 20 * 60 });
    await advance(31 * MINUTE);
    expect(calls()).toEqual([true, false]);
    await advance(15 * MINUTE); // 46 minutes: the new deadline is at 50
    expect(calls()).toEqual([true, false]);
    await advance(5 * MINUTE);
    expect(calls()).toEqual([true, false, false]);
  });

  it('keeps going when the server cannot be reached, and tries again at the next check', async () => {
    await open();
    mocks.keepAlive.mockRejectedValueOnce(new ApiError(0, 'Cannot reach the server.'));
    await advance(30 * MINUTE); // the deadline: the question fails
    expect(calls()).toEqual([true, false]);
    mocks.keepAlive.mockResolvedValue({ expiresInSeconds: 1800 });
    await advance(15_000); // the next check asks again
    expect(calls()).toEqual([true, false, false]);
  });

  it('counts a playing video as activity', async () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'paused', { get: () => false, configurable: true });
    Object.defineProperty(video, 'ended', { get: () => false, configurable: true });
    document.body.append(video);
    await open();
    await advance(MINUTE);
    expect(calls()).toEqual([true, true]);
  });

  it('does not count a paused video', async () => {
    const video = document.createElement('video'); // jsdom: paused
    document.body.append(video);
    await open();
    await advance(5 * MINUTE);
    expect(calls()).toEqual([true]);
  });

  it('counts markActive(), for an upload that runs without anyone touching the page', async () => {
    const { result } = await open();
    await advance(2 * MINUTE);
    expect(calls()).toEqual([true]);
    act(() => result.current());
    await advance(15_000);
    expect(calls()).toEqual([true, true]);
  });

  it('stops listening when the user logs out', async () => {
    mocks.keepAlive.mockResolvedValue({ expiresInSeconds: 1800 });
    const view = renderHook(({ on }) => useIdleLogout(on), { initialProps: { on: true } });
    await advance(0);
    view.rerender({ on: false });
    await advance(5 * MINUTE);
    touch();
    await advance(0);
    expect(calls()).toEqual([true]);
  });
});
