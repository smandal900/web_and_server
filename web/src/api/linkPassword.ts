// The password of a password-protected shared link, kept for this browser tab only.
// The server has no login step for shared links: it wants `?password=` next to `?key=` / `?slug=` on every
// request that belongs to the link (the link itself, thumbnails, originals, video, downloads, uploads).
// So the page remembers what the visitor typed and `buildUrl` adds it to those requests.

const PREFIX = 'shared-link-password:';

const storage = () => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined; // storage can be blocked by the browser
  }
};

/** Remember the password for a link, by its key or its slug. An empty password forgets it. */
export function rememberLinkPassword(identity: { key?: string; slug?: string }, password: string) {
  for (const [kind, id] of [['key', identity.key], ['slug', identity.slug]] as const) {
    if (!id) continue;
    if (password) storage()?.setItem(`${PREFIX}${kind}:${id}`, password);
    else storage()?.removeItem(`${PREFIX}${kind}:${id}`);
  }
}

/** The remembered password for the key/slug in a request's query, if there is one. */
export function linkPasswordFor(query: Record<string, unknown> | undefined): string | undefined {
  if (!query) return undefined;
  for (const kind of ['key', 'slug'] as const) {
    const id = query[kind];
    if (typeof id !== 'string' || !id) continue;
    const found = storage()?.getItem(`${PREFIX}${kind}:${id}`);
    if (found) return found;
  }
  return undefined;
}
