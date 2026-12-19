import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { GIVE_UP_MS, MAX_RETRY_AFTER_MS, RETRY_DELAYS_MS, isRateLimited, isTransient, retryDelayMs, retryWhenOnline, waitBeforeRetry } from './reconnect';

const offline = () => new ApiError(0, 'Cannot reach the server. Check your connection.');

/** A fake clock and a wait that does not wait: it records the delays and moves the clock forward. */
function fakes() {
  let time = 0;
  const waits: number[] = [];
  return {
    waits,
    advance: (ms: number) => (time += ms),
    now: () => time,
    wait: async (ms: number) => {
      waits.push(ms);
      time += ms;
    },
  };
}

describe('isTransient', () => {
  it('is true for a lost connection, a busy server and a piece still held from an earlier try', () => {
    for (const status of [0, 408, 409, 429, 502, 503, 504]) expect(isTransient(new ApiError(status, 'x'))).toBe(true);
  });
  it('is false for a real refusal and for anything that is not an ApiError', () => {
    for (const status of [400, 401, 403, 404, 413, 500]) expect(isTransient(new ApiError(status, 'x'))).toBe(false);
    expect(isTransient(new Error('boom'))).toBe(false);
    expect(isTransient(new DOMException('Cancelled', 'AbortError'))).toBe(false);
  });
});

describe('rate limits (429)', () => {
  const limited = (seconds?: number) => new ApiError(429, 'Too many uploads. Try again in 20 seconds.', seconds);

  it('isRateLimited is true only for a 429', () => {
    expect(isRateLimited(limited())).toBe(true);
    expect(isRateLimited(offline())).toBe(false);
    expect(isRateLimited(new Error('x'))).toBe(false);
  });

  it('waits what the server asked for when that is longer than the schedule, else the schedule', () => {
    expect(retryDelayMs(0, limited(20))).toBe(20_000); // the schedule says 2 s, the server says 20 s
    expect(retryDelayMs(4, limited(5))).toBe(RETRY_DELAYS_MS[4]); // the schedule (30 s) is already longer
    expect(retryDelayMs(0, limited())).toBe(RETRY_DELAYS_MS[0]); // no Retry-After: the schedule
    expect(retryDelayMs(1, offline())).toBe(RETRY_DELAYS_MS[1]);
  });

  it('cuts an enormous Retry-After to MAX_RETRY_AFTER_MS', () => {
    expect(retryDelayMs(0, limited(3600))).toBe(MAX_RETRY_AFTER_MS);
  });

  it('retryWhenOnline waits for the Retry-After of a 429 instead of trying again after 2 seconds', async () => {
    const f = fakes();
    let calls = 0;
    await retryWhenOnline(
      async () => {
        if (++calls < 3) throw limited(20);
      },
      { signal: new AbortController().signal, wait: f.wait, now: f.now },
    );
    expect(f.waits).toEqual([20_000, 20_000]);
  });
});

describe('retryWhenOnline', () => {
  it('returns the result at once when the step works, without waiting', async () => {
    const f = fakes();
    const result = await retryWhenOnline(async () => 'ok', { signal: new AbortController().signal, wait: f.wait, now: f.now });
    expect(result).toBe('ok');
    expect(f.waits).toEqual([]);
  });

  it('waits and runs the step again after a lost connection, then reports the wait and the new try', async () => {
    const f = fakes();
    const events: string[] = [];
    let calls = 0;
    const result = await retryWhenOnline(
      async () => {
        if (++calls < 3) throw offline();
        return 'done';
      },
      { signal: new AbortController().signal, wait: f.wait, now: f.now, onWait: () => events.push('wait'), onRetry: () => events.push('retry') },
    );
    expect(result).toBe('done');
    expect(calls).toBe(3);
    expect(f.waits).toEqual([RETRY_DELAYS_MS[0], RETRY_DELAYS_MS[1]]);
    expect(events).toEqual(['wait', 'retry', 'wait', 'retry']);
  });

  it('throws a real error at once, without waiting', async () => {
    const f = fakes();
    await expect(
      retryWhenOnline(
        async () => {
          throw new ApiError(400, 'Missing chunks: 11');
        },
        { signal: new AbortController().signal, wait: f.wait, now: f.now },
      ),
    ).rejects.toThrow('Missing chunks: 11');
    expect(f.waits).toEqual([]);
  });

  it('waits longer each time and keeps the longest delay, and progress puts the waits back at the short end', async () => {
    const f = fakes();
    let calls = 0;
    await retryWhenOnline(
      async (progressed) => {
        calls++;
        if (calls === 8) return;
        if (calls === 6) progressed(); // a piece got through, then the connection dropped again
        throw offline();
      },
      { signal: new AbortController().signal, wait: f.wait, now: f.now },
    );
    const [a, b, c, d, e] = RETRY_DELAYS_MS;
    expect(f.waits).toEqual([a, b, c, d, e, a, b]);
  });

  it('gives up with the last error when nothing got through for too long', async () => {
    const f = fakes();
    let calls = 0;
    await expect(
      retryWhenOnline(
        async () => {
          calls++;
          f.advance(GIVE_UP_MS / 2); // every try takes a long time to fail
          throw offline();
        },
        { signal: new AbortController().signal, wait: f.wait, now: f.now },
      ),
    ).rejects.toThrow('Cannot reach the server');
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(10);
  });

  it('does not give up while pieces keep getting through', async () => {
    const f = fakes();
    let calls = 0;
    const result = await retryWhenOnline(
      async (progressed) => {
        calls++;
        f.advance(GIVE_UP_MS / 2);
        progressed();
        if (calls < 6) throw offline();
        return calls;
      },
      { signal: new AbortController().signal, wait: f.wait, now: f.now },
    );
    expect(result).toBe(6);
  });

  it('stops with AbortError when it is cancelled during the wait, and runs nothing more', async () => {
    const controller = new AbortController();
    let calls = 0;
    await expect(
      retryWhenOnline(
        async () => {
          calls++;
          throw offline();
        },
        { signal: controller.signal, wait: async () => controller.abort(), now: () => 0 },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });

  it('rethrows the error as it is when the signal was already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const f = fakes();
    await expect(retryWhenOnline(async () => Promise.reject(offline()), { signal: controller.signal, wait: f.wait, now: f.now })).rejects.toBeInstanceOf(ApiError);
    expect(f.waits).toEqual([]);
  });
});

describe('waitBeforeRetry', () => {
  it('ends when the browser says it is online again, long before the timer', async () => {
    vi.useFakeTimers();
    try {
      let ended = false;
      void waitBeforeRetry(30_000, new AbortController().signal).then(() => (ended = true));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended).toBe(false);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(ended).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends after the delay, and when it is cancelled', async () => {
    vi.useFakeTimers();
    try {
      let timed = false;
      void waitBeforeRetry(5_000, new AbortController().signal).then(() => (timed = true));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(timed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(timed).toBe(true);

      const controller = new AbortController();
      let cancelled = false;
      void waitBeforeRetry(60_000, controller.signal).then(() => (cancelled = true));
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
