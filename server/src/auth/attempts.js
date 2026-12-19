// Limits on guessing. Two kinds, both counted in the table auth_attempts (SQLite), so a restart of the server or the exit of an idle
// child does not give an attacker a fresh start:
//   - signing in, per ADDRESS (LOGIN_RULE): counted in the server itself (limitLoginByIp, before any child starts or any password is
//     hashed), because nobody is signed in yet, so there is no user to count against.
//   - checking a password or a PIN of a signed-in user (SECRET_RULE): per USER, counted in the route. A PIN has 4 to 6 digits (10,000
//     tries for 4), so a stolen session token must not be allowed to try them all. Every such check shares one counter per user,
//     so spreading the guesses over change-password, unlock and change-PIN does not multiply them.
// The numbers are appsettings.json rateLimit.*. The general "requests per minute" of a user is user-budget.js.
import net from 'node:net';
import { db } from '../core/db.js';
import { appSettings } from '../core/app-settings.js';
import { logEvent } from '../core/log.js';
import { nowSec } from '../core/util.js';
import { HttpError } from './auth.js';

const { rateLimit } = appSettings;
export const LOGIN_RULE = {
  scope: 'login-ip',
  max: rateLimit.loginAttemptsPerIp,
  windowSec: rateLimit.loginWindowMinutes * 60,
  what: 'sign-in attempts',
};
export const SECRET_RULE = {
  scope: 'secret-user',
  max: rateLimit.secretAttemptsPerUser,
  windowSec: rateLimit.secretWindowMinutes * 60,
  what: 'password or PIN attempts',
};

// ---- who is calling -------------------------------------------------------------------------------------------------------------

/** The addresses of reverse proxies this server sits behind (.env TRUSTED_PROXIES, comma separated). None by default. */
const parseProxies = (text) => new Set(String(text ?? '').split(',').map((a) => normalize(a)).filter(Boolean));

/** "::ffff:192.168.1.5" is 192.168.1.5; letters in lower case; a zone ("%eth0") dropped. */
function normalize(raw) {
  let ip = String(raw ?? '').trim().toLowerCase().replace(/%.*$/, '');
  if (ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return ip;
}

/** One person owns a whole IPv6 /64, so counting each address in it would give an attacker 2^64 fresh tries: the key is the /64. */
function limitKey(ip) {
  if (!net.isIPv6(ip)) return ip || 'unknown';
  const [head, tail] = ip.split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last] : first;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}

/**
 * The address a request is counted under. It is the address of the TCP connection, never a header the client wrote: X-Forwarded-For is
 * believed only when the connection comes from a proxy listed in TRUSTED_PROXIES, and then only the part the proxy added (read from the
 * right, up to the first address that is not a proxy), so a client that sends its own X-Forwarded-For gains nothing.
 */
export function clientIp(req, trusted = TRUSTED_PROXIES) {
  const direct = normalize(req.socket?.remoteAddress);
  if (!trusted.has(direct)) return limitKey(direct);
  const chain = String(req.headers?.['x-forwarded-for'] ?? '').split(',').map(normalize).filter(Boolean);
  let ip = direct;
  while (chain.length && trusted.has(ip)) ip = chain.pop();
  return limitKey(ip);
}
const TRUSTED_PROXIES = parseProxies(process.env.TRUSTED_PROXIES);

// ---- the ledger -----------------------------------------------------------------------------------------------------------------

const howLong = (seconds) => (seconds < 60 ? `${seconds} second${seconds === 1 ? '' : 's'}` : `${Math.ceil(seconds / 60)} minutes`);
const PRUNE_EVERY = 25;
let calls = 0;

/**
 * Count one attempt for `key` under `rule`, or refuse it. Call it BEFORE checking the secret: a refused attempt is never checked, so
 * an attacker who is over the limit learns nothing, not even whether the next guess would have been right.
 * Throws HttpError 429 (with Retry-After) when the key has already made `rule.max` attempts inside the window; the block ends when the
 * oldest of them leaves the window. Every refused request is the same cheap answer: no password is hashed.
 * @param {{ clear?: 'all' | 'one' }} [options] what `forgive()` removes: every attempt of the key (a user who proved the secret), or only
 *   this one (an address that signed in: it must not win back the tries it spent on other accounts).
 * @returns {{ forgive: () => void }} call it when the attempt was right
 */
export function guard(rule, key, { clear = 'all' } = {}) {
  const now = nowSec();
  if (++calls % PRUNE_EVERY === 0) db.prepare('DELETE FROM auth_attempts WHERE scope = ? AND at <= ?').run(rule.scope, now - rule.windowSec);

  const recent = db
    .prepare('SELECT at FROM auth_attempts WHERE scope = ? AND key = ? AND at > ? ORDER BY at DESC LIMIT ?')
    .all(rule.scope, key, now - rule.windowSec, rule.max);
  if (recent.length >= rule.max) {
    const wait = Math.max(1, recent[recent.length - 1].at + rule.windowSec - now);
    throw new HttpError(429, `Too many ${rule.what}. Try again in ${howLong(wait)}.`, { log: false, retryAfter: wait });
  }

  const { lastInsertRowid } = db.prepare('INSERT INTO auth_attempts (scope, key, at) VALUES (?, ?, ?)').run(rule.scope, key, now);
  // The attempt that uses the last try is the one worth a line in the error log (one line, not one per refused request after it).
  if (recent.length + 1 >= rule.max) {
    logEvent({
      level: 'warn',
      source: 'api',
      section: 'auth',
      status: 429,
      message: `${rule.max} ${rule.what} by ${rule.scope === 'login-ip' ? `address ${key}` : `user ${key}`} in ${howLong(rule.windowSec)}: more are refused until the oldest is ${howLong(rule.windowSec)} old`,
    });
  }
  return {
    forgive() {
      if (clear === 'all') db.prepare('DELETE FROM auth_attempts WHERE scope = ? AND key = ?').run(rule.scope, key);
      else db.prepare('DELETE FROM auth_attempts WHERE id = ?').run(lastInsertRowid);
    },
  };
}

// ---- signing in, per address ----------------------------------------------------------------------------------------------------

const LOGIN_ROUTES = new Set(['/login', '/admin-sign-up']);

/**
 * Express middleware for /api/auth, mounted in server.js BEFORE the request is handed to a child: the routes that take a password from
 * nobody-yet. Every POST to them counts for the caller's address, whatever the body holds (an empty or broken one too, so a flood of
 * rubbish cannot make the server hash for free), and an answer below 400 gives the attempt back.
 */
export function limitLoginByIp(req, res, next) {
  if (req.method !== 'POST') return next();
  // the same URL forms the router accepts: any letter case, a closing slash
  if (!LOGIN_ROUTES.has(req.path.replace(/\/+$/, '').toLowerCase())) return next();
  let attempt;
  try {
    attempt = guard(LOGIN_RULE, clientIp(req), { clear: 'one' });
  } catch (error) {
    return next(error);
  }
  res.once('finish', () => {
    if (res.statusCode < 400) attempt.forgive();
  });
  next();
}
