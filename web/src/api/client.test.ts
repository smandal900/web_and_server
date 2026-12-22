import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, setUnauthorizedHandler } from './client';
import { E } from './endpoints';

function answer(status: number, message: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message, statusCode: status }), { status, headers: { 'content-type': 'application/json' } })));
}

afterEach(() => {
  setUnauthorizedHandler();
  vi.unstubAllGlobals();
});

describe('a 401 from the server', () => {
  it('means the session ended: the unauthorized handler runs', async () => {
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    answer(401, 'Unauthorized');
    await expect(call(E.users.me)).rejects.toMatchObject({ status: 401 });
    expect(ended).toHaveBeenCalledOnce();
  });

  it('"Elevated session required" does not: the person is signed in, they only have not entered the PIN', async () => {
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    answer(401, 'Elevated session required');
    await expect(call(E.users.me)).rejects.toMatchObject({ status: 401, message: 'Elevated session required' });
    expect(ended).not.toHaveBeenCalled();
  });
});
