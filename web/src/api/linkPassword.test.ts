import { beforeEach, describe, expect, it } from 'vitest';
import { buildUrl } from './client';
import { linkPasswordFor, rememberLinkPassword } from './linkPassword';

beforeEach(() => sessionStorage.clear());

describe('shared link password', () => {
  it('adds the remembered password to a request that carries the link key', () => {
    rememberLinkPassword({ key: 'k1' }, 'se cret&1');
    expect(buildUrl('/assets/{id}/thumbnail', { id: 'a1' }, { size: 'preview', key: 'k1' })).toBe('/api/assets/a1/thumbnail?size=preview&key=k1&password=se+cret%261');
  });

  it('also finds it by slug', () => {
    rememberLinkPassword({ slug: 'a-z' }, '123456');
    expect(buildUrl('/shared-links/me', {}, { slug: 'a-z' })).toBe('/api/shared-links/me?slug=a-z&password=123456');
  });

  it('leaves other links and requests without a key alone', () => {
    rememberLinkPassword({ key: 'k1' }, 'pw');
    expect(buildUrl('/assets/{id}/thumbnail', { id: 'a1' }, { key: 'k2' })).toBe('/api/assets/a1/thumbnail?key=k2');
    expect(buildUrl('/timeline/buckets', {}, { size: 'MONTH' })).toBe('/api/timeline/buckets?size=MONTH');
  });

  it('does not add the password twice when the caller passes one', () => {
    rememberLinkPassword({ key: 'k1' }, 'old');
    expect(buildUrl('/shared-links/me', {}, { key: 'k1', password: 'typed' })).toBe('/api/shared-links/me?key=k1&password=typed');
  });

  it('forgets a password when given an empty one', () => {
    rememberLinkPassword({ key: 'k1' }, 'pw');
    rememberLinkPassword({ key: 'k1' }, '');
    expect(linkPasswordFor({ key: 'k1' })).toBeUndefined();
  });
});
