// How many API requests one signed-in user may make per minute (appsettings.json rateLimit.userRequestsPerMinute): a token bucket per
// user id. A stolen session token, or a script that scrapes the library, runs into it; a person using the web app or the phone app
// never gets near it. Thumbnails are not counted at all (isThumbnailRequest).
//
// In memory, per process, on purpose: it only has to stop a flood, so losing the counts when the app child exits (idle) costs nothing,
// and nothing is written to the disk for every request. What must survive a restart (guessing a PIN or a password) is in attempts.js.
// It counts only where it was switched on (enableUserBudget): the app child, which answers the API and the thumbnails. The transfer
// child (uploads, downloads of originals) is not limited here: one backup is thousands of requests of its own.
import { appSettings } from '../core/app-settings.js';

const SWEEP_ABOVE = 1000; // users in the map before the idle ones are dropped (the map would otherwise only ever grow)

/**
 * A budget of `perMinute` requests per key: a full bucket of that size, refilled evenly over a minute.
 * @returns {(key: string, now?: number) => number} charges one request: 0 when allowed, else the seconds to wait for the next one
 */
export function createBudget(perMinute) {
  const perMs = perMinute / 60_000;
  const buckets = new Map(); // key -> { tokens, at }
  return (key, now = Date.now()) => {
    let bucket = buckets.get(key);
    if (!bucket) buckets.set(key, (bucket = { tokens: perMinute, at: now }));
    bucket.tokens = Math.min(perMinute, bucket.tokens + (now - bucket.at) * perMs);
    bucket.at = now;
    if (buckets.size > SWEEP_ABOVE) {
      for (const [k, b] of buckets) if (k !== key && b.tokens + (now - b.at) * perMs >= perMinute) buckets.delete(k); // refilled = same as new
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return 0;
    }
    return Math.ceil((1 - bucket.tokens) / perMs / 1000);
  };
}

/**
 * Thumbnails (`GET .../thumbnail`: photos, people) are not counted. A screen or a search result asks for dozens at once, an image tag
 * cannot try again after a 429 (the tile stays grey until the page is reloaded), and a thumbnail is a small file the browser keeps for
 * a day: it is no flood. Everything else a signed-in user asks for is still counted.
 */
export const isThumbnailRequest = (req) => req.method === 'GET' && /\/thumbnail$/.test(req.path);

const charge = createBudget(appSettings.rateLimit.userRequestsPerMinute);
let enabled = false;

/** Start counting in this process (called by the app child, and by the server when it answers the API itself). */
export const enableUserBudget = () => {
  enabled = true;
};

/** Charge one request to this user. @returns {number} 0 when allowed, else the seconds the user must wait */
export const chargeUser = (userId) => (enabled ? charge(userId) : 0);
