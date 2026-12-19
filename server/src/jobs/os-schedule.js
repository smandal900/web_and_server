// The daily run of the housekeeping jobs by the operating system's own scheduler instead of the server's timer (schedule.js): cron
// on Linux (and macOS), Task Scheduler on Windows. What it starts is scripts/run-jobs.js, which needs no running server.
//
// The admin's "Daily start time" stays the one place the time is chosen: the admin page (routes/admin.js) calls installOsSchedule
// again when it changes, and `node scripts/jobs-schedule.js install` takes the time from there.
//
// While the system scheduler is set up, the settings row `jobs-os-schedule` says so ({ time, at: when it was set up, a timestamp in seconds }) and the server's own timer does
// not start the jobs, or they would run twice. The row is only a note: verifyOsSchedule, at server start, takes it away again when
// the entry itself is gone (crontab edited by hand, a reinstalled system), so the jobs can never end up scheduled by nobody.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../core/db.js';
import { logEvent } from '../core/log.js';
import { DATA_DIR } from '../core/paths.js';
import { nowSec } from '../core/util.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(SERVER_DIR, 'scripts', 'run-jobs.js');
const TASK = 'ImmichWebJobs'; // the name in Windows Task Scheduler
const MARK = '# immich-web-jobs'; // ends the crontab line, so the line can be found again
const KEY = 'jobs-os-schedule';

/** Run a command and wait for it. Never rejects: a command that cannot start answers { code: -1 } with the reason in stderr. */
export const execute = (command, args, { input = '', env = process.env } = {}) =>
  new Promise((resolve) => {
    const proc = spawn(command, args, { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => (stdout += chunk));
    proc.stderr.on('data', (chunk) => (stderr += chunk));
    proc.stdin.on('error', () => {}); // the command ended before it read its input: its exit code says why
    proc.on('error', (error) => resolve({ code: -1, stdout, stderr: error.message }));
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
    proc.stdin.end(input);
  });

// --- cron ---

/**
 * The crontab line that starts the jobs every day at `time` ("HH:MM"). Its output goes to a log file: cron would try to mail it.
 * cron starts a command with a bare PATH (/usr/bin:/bin), where the jobs would not find ffmpeg / ffprobe when they are installed
 * somewhere else (mypi: the folders in the service's PATH), so the line carries the PATH of the process that sets it up: the
 * server itself (the admin page), or the shell that runs scripts/jobs-schedule.js, which must have the PATH the service has.
 */
export function cronLine(time, { node = process.execPath, script = SCRIPT, log = path.join(DATA_DIR, 'jobs-cron.log'), searchPath = process.env.PATH } = {}) {
  for (const value of [node, script, log, searchPath ?? '']) {
    if (/["$`\\%\n]/.test(value)) throw new Error(`The path ${value} has a character a crontab line cannot hold safely`);
  }
  const [hours, minutes] = time.split(':').map(Number);
  return `${minutes} ${hours} * * * ${searchPath ? `PATH="${searchPath}" ` : ''}"${node}" "${script}" >> "${log}" 2>&1 ${MARK}`;
}

/** A crontab without this program's line (the other lines are kept as they are). */
export const withoutCronLine = (text) => text.split('\n').filter((line) => !line.includes(MARK)).join('\n');

/** The "HH:MM" this program's crontab line starts at; null when the crontab has none. */
export function cronLineTime(text) {
  const match = text.split('\n').find((line) => line.includes(MARK))?.match(/^\s*(\d{1,2})\s+(\d{1,2})\s/);
  return match ? `${match[2].padStart(2, '0')}:${match[1].padStart(2, '0')}` : null;
}

function cronBackend(run, paths) {
  const read = async () => {
    const { code, stdout, stderr } = await run('crontab', ['-l']);
    if (code === 0) return stdout;
    if (/no crontab/i.test(stderr)) return ''; // the user has none yet
    throw new Error(code === -1 ? 'crontab is not installed (Debian / Raspberry Pi OS: sudo apt install cron)' : `crontab -l failed: ${stderr.trim()}`);
  };
  const write = async (text) => {
    const { code, stderr } = await run('crontab', ['-'], { input: text });
    if (code !== 0) throw new Error(`crontab could not save the schedule: ${stderr.trim() || `exit code ${code}`}`);
  };
  return {
    how: 'cron (crontab)',
    async install(time) {
      const kept = withoutCronLine(await read());
      await write(`${kept && !kept.endsWith('\n') ? `${kept}\n` : kept}${cronLine(time, paths)}\n`);
    },
    async remove() {
      const text = await read();
      if (text.includes(MARK)) await write(withoutCronLine(text));
    },
    time: async () => cronLineTime(await read()),
  };
}

// --- Windows Task Scheduler (through PowerShell: schtasks cannot set the options below) ---

const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

// Values reach the script through environment variables, never pasted into its text.
// StartWhenAvailable: a run that fell due while the PC was off or asleep starts when it is back. AllowStartIfOnBatteries and
// DontStopIfGoingOnBatteries: a laptop on battery would skip the task otherwise (the default of a new task). ExecutionTimeLimit zero:
// no time limit (the default, 3 days, would end a long face-recognition run and leave it marked as running).
// The start is set by hand, as local time without a zone: -At alone makes a UTC time ("...Z", "synchronize across time zones"), which
// moves the run by an hour when daylight saving time changes. It is the NEXT time the clock shows `time`, so registering the task never
// counts as a missed start that runs at once.
const INSTALL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$action = New-ScheduledTaskAction -Execute $env:JOBS_NODE -Argument ('"' + $env:JOBS_SCRIPT + '"') -WorkingDirectory $env:JOBS_DIR
$parts = $env:JOBS_TIME.Split(':')
$at = (Get-Date).Date.AddHours([int]$parts[0]).AddMinutes([int]$parts[1])
if ($at -le (Get-Date)) { $at = $at.AddDays(1) }
$trigger = New-ScheduledTaskTrigger -Daily -At $at
$trigger.StartBoundary = $at.ToString('yyyy-MM-ddTHH:mm:ss')
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName '${TASK}' -Action $action -Trigger $trigger -Settings $settings -Description 'Daily housekeeping jobs of the photo server (scripts/run-jobs.js)' -Force | Out-Null`;

function windowsBackend(run) {
  const powershell = async (script, env = {}) => {
    const { code, stdout, stderr } = await run('powershell.exe', [...POWERSHELL, script], { env: { ...process.env, ...env } });
    if (code !== 0) throw new Error(`Windows Task Scheduler: ${(stderr || stdout).trim() || `exit code ${code}`}`);
    return stdout.trim();
  };
  return {
    how: 'Windows Task Scheduler',
    install: (time) => powershell(INSTALL_SCRIPT, { JOBS_NODE: process.execPath, JOBS_SCRIPT: SCRIPT, JOBS_DIR: SERVER_DIR, JOBS_TIME: time }),
    remove: () => powershell(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue`),
    async time() {
      const found = await powershell(`$t = Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue; if ($t) { $t.Triggers[0].StartBoundary }`);
      if (!found) return null;
      const start = new Date(found); // local time as written by install; a UTC one ("...Z", made by hand) is converted to local
      return Number.isNaN(start.getTime()) ? null : `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    },
  };
}

/**
 * The scheduler of this system: { how, install(time), remove(), time() } (time: when its entry starts the jobs, null when it has none).
 * `run` and `platform` are only given by the tests; so is `paths` (what cronLine takes: node, script, log).
 */
export const createBackend = (run = execute, platform = process.platform, paths = {}) =>
  platform === 'win32' ? windowsBackend(run) : cronBackend(run, paths);

// --- the note in the database, and what the rest of the server asks ---

/** The "HH:MM" the system scheduler was set up to start the jobs at; null when the server's own timer does it. */
export const osScheduleTime = () => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  return row ? JSON.parse(row.value).time : null;
};

const setNote = (time) =>
  db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(KEY, JSON.stringify({ time, at: nowSec() }));
const clearNote = () => db.prepare('DELETE FROM settings WHERE key = ?').run(KEY);

/** Start the jobs every day at `time` ("HH:MM") by the system scheduler (replacing an earlier entry). Returns what scheduler it is. */
export async function installOsSchedule(time, backend = createBackend()) {
  await backend.install(time);
  setNote(time);
  return backend.how;
}

/** Go back to the server's own timer. */
export async function removeOsSchedule(backend = createBackend()) {
  await backend.remove();
  clearNote();
}

export async function osScheduleStatus(backend = createBackend()) {
  return { how: backend.how, noted: osScheduleTime(), entry: await backend.time() };
}

/**
 * At server start: the note says the system scheduler runs the jobs, but is its entry still there? If it is not (or cannot be
 * looked at), the note goes, so the server's own timer starts the jobs again instead of nobody.
 */
export async function verifyOsSchedule(backend = createBackend()) {
  if (!osScheduleTime()) return;
  let reason = `${backend.how} has no entry for it`;
  try {
    if (await backend.time()) return;
  } catch (error) {
    reason = error.message;
  }
  clearNote();
  const message = `The jobs were set up to start by the system scheduler, but it is gone (${reason}). The server starts them itself again; run "npm run jobs:schedule -- install" in the server folder to set the system scheduler up again.`;
  console.warn(`[jobs] ${message}`);
  logEvent({ level: 'warn', source: 'service', section: 'jobs', message });
}
