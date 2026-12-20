// Whether a file is being uploaded right now, so the housekeeping jobs can step aside (jobs/control.js `checkStop`) and carry on when
// the uploads are over (jobs/resume.js). The uploads are answered by the transfer child, the jobs run in the jobs child or in
// scripts/run-jobs.js, so this cannot live in memory: it is the settings row "uploads-activity", { busy, at } (seconds).
//
// The server (the one process that sees every upload request, server.js) writes it: when the first upload request starts (busy),
// when the last one ends (not busy), and every HEARTBEAT_MS while it is busy. Whoever reads it treats a "busy" that is older than
// STALE_SECONDS as not busy, so a server that died during an upload cannot keep the jobs waiting for ever.
import { db } from '../core/db.js';
import { nowSec } from '../core/util.js';

const KEY = 'uploads-activity';
const HEARTBEAT_MS = 10_000;
const STALE_SECONDS = 30;

/** How long no upload may have been going before the paused jobs carry on: a backup is many files with short gaps between them. */
export const QUIET_SECONDS = 60;

let count = 0; // upload requests in flight (only the process that calls uploadStarted keeps it)
let heartbeat = null;

const save = (busy) => {
  try {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify({ busy, at: nowSec() }));
  } catch (error) {
    console.warn(`[jobs] could not save the upload activity: ${error.message}`); // an upload must never fail for this
  }
};

/** An upload request begins. Call uploadEnded() once for each. */
export function uploadStarted() {
  if (count++ > 0) return;
  save(true);
  heartbeat = setInterval(() => save(true), HEARTBEAT_MS);
  heartbeat.unref();
}

/** An upload request is over (answered, or the client left). */
export function uploadEnded() {
  if (count === 0 || --count > 0) return;
  clearInterval(heartbeat);
  heartbeat = null;
  save(false);
}

const read = () => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  return row ? JSON.parse(row.value) : null;
};

/** Is an upload going on right now (as far as the last heartbeat tells)? */
export function uploadsBusy() {
  const activity = read();
  return !!activity?.busy && nowSec() - activity.at < STALE_SECONDS;
}

/** How many seconds no upload has been going: 0 while one is; Infinity when none was ever seen. */
export function uploadsQuietFor() {
  const activity = read();
  if (!activity) return Infinity;
  if (activity.busy && nowSec() - activity.at < STALE_SECONDS) return 0;
  return Math.max(0, nowSec() - activity.at);
}
