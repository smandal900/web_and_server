// Keeping an upload alive when the connection drops: wait, then run the same step again. The step itself decides what is left
// to do (a chunked upload asks the server which pieces it has), so a retry never starts over.
import { ApiError } from '../api/client';

/** Waits between tries, in order; the last one repeats. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
/** The longest wait the server's own `Retry-After` (a 429) can ask for; a bigger number is cut to this. */
export const MAX_RETRY_AFTER_MS = 2 * 60_000;
/** Stop waiting for the connection when nothing got through for this long; the person can still press Retry. */
export const GIVE_UP_MS = 30 * 60_000;

/** An error that waiting can cure: no connection (0), a timeout (408), a piece the server still holds from an earlier try (409),
 *  too many requests (429), or a server or proxy that is restarting (502-504). A real refusal (400, 401, 404, 500 ...) is not. */
export const isTransient = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || [408, 409, 429, 502, 503, 504].includes(error.status));

/** Whether the server refused because this caller went over a limit (429): the wait is the server's, not the connection's. */
export const isRateLimited = (error: unknown) => error instanceof ApiError && error.status === 429;

/** How long to wait after a failure: the next step of the schedule, or what the server asked for in `Retry-After`, whichever is longer. */
export function retryDelayMs(failures: number, error: unknown): number {
  const scheduled = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
  const asked = error instanceof ApiError && error.retryAfterSeconds ? Math.min(error.retryAfterSeconds * 1000, MAX_RETRY_AFTER_MS) : 0;
  return Math.max(scheduled, asked);
}

/** Resolves after `ms`, as soon as the browser says it is online again, or when `signal` aborts (whichever is first).
 *  The timer stays as a fallback: a browser can say "online" while the link is down, or the other way round. */
export function waitBeforeRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener('online', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    window.addEventListener('online', finish);
    signal.addEventListener('abort', finish);
    if (signal.aborted) finish();
  });
}

export interface ReconnectOptions {
  signal: AbortSignal;
  /** The step failed and a new try is coming after a wait. */
  onWait?: (error: Error) => void;
  /** The wait is over, the step runs again. */
  onRetry?: () => void;
  /** Replaceable for tests. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

/**
 * Runs `step`; when it fails for a reason that waiting can cure (isTransient) it waits and runs it again, until it works, the
 * signal aborts, a real error comes, or nothing got through for GIVE_UP_MS. The step calls `progressed()` whenever it got
 * something through (a piece stored): that restarts the waits at the short end and the give-up clock.
 */
export async function retryWhenOnline<T>(step: (progressed: () => void) => Promise<T>, options: ReconnectOptions): Promise<T> {
  const { signal, onWait, onRetry, wait = waitBeforeRetry, now = Date.now } = options;
  let failures = 0;
  let lastProgress = now();
  const progressed = () => {
    failures = 0;
    lastProgress = now();
  };
  for (;;) {
    try {
      return await step(progressed);
    } catch (error) {
      if (signal.aborted || !isTransient(error) || now() - lastProgress > GIVE_UP_MS) throw error;
      onWait?.(error as Error);
      await wait(retryDelayMs(failures++, error), signal);
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      onRetry?.();
    }
  }
}
