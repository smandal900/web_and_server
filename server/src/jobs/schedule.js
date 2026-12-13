// When the housekeeping jobs run: once a day at the time set in System settings > Jobs (jobs.startTime, "HH:MM", the server's
// local time). The setting is saved by whichever process answers the admin page, so the server reads it again every 30 s and a
// change counts without a restart. A run that fell due while the computer slept starts when it wakes up; one that fell due
// while the server was off waits for the next day.
// This is the server's own timer. When the system scheduler is set up (os-schedule.js: cron, Task Scheduler) it starts the jobs
// at the same time instead, and this timer lets it, so they do not run twice.
import { DEFAULT_ADMIN_CONFIG, getAdminConfig, isTimeOfDay } from '../core/system-config.js';
import { osScheduleTime } from './os-schedule.js';

const CHECK_EVERY_MS = 30_000;

/** The first moment after `from` at which the local clock shows `time` ("HH:MM"). */
export function nextRunAt(time, from) {
  const [hours, minutes] = time.split(':').map(Number);
  const next = new Date(from);
  next.setHours(hours, minutes, 0, 0);
  if (next <= from) {
    next.setDate(next.getDate() + 1);
    next.setHours(hours, minutes, 0, 0); // again: the day before may have moved it (daylight saving time)
  }
  return next;
}

const configuredTime = () => {
  const time = getAdminConfig().jobs.startTime;
  return isTimeOfDay(time) ? time : DEFAULT_ADMIN_CONFIG.jobs.startTime;
};

/** Call `run` every day at the configured time, for as long as the process lives. */
export function scheduleDailyJobs(run) {
  let time;
  let next;
  const check = () => {
    try {
      const now = new Date();
      const wanted = configuredTime();
      const due = wanted === time && now >= next;
      if (due || wanted !== time) {
        time = wanted;
        next = nextRunAt(time, now);
      }
      if (due && !osScheduleTime()) run();
    } catch (error) {
      console.warn(`[jobs] could not check the start time: ${error.message}`); // the next check tries again
    }
  };
  check();
  setInterval(check, CHECK_EVERY_MS).unref();
}
