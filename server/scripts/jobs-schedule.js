#!/usr/bin/env node
// Sets up the system scheduler to start the housekeeping jobs every day: cron on Linux, Task Scheduler on Windows (the code is
// src/jobs/os-schedule.js). While it is set up, the server's own timer (src/jobs/schedule.js) leaves the jobs to it.
//
//   node scripts/jobs-schedule.js install [HH:MM]   start the jobs daily at this time; without one, at the time in System settings > Jobs
//   node scripts/jobs-schedule.js remove            go back to the server's own timer
//   node scripts/jobs-schedule.js status
//
// Run it as the user the server runs as: it is that user's crontab / tasks. Changing the start time on the admin page changes the
// system entry too.
import './load-env.js';
import { closeDb } from '../src/core/db.js';
import { getAdminConfig, isTimeOfDay, setAdminConfig } from '../src/core/system-config.js';
import { installOsSchedule, osScheduleStatus, removeOsSchedule } from '../src/jobs/os-schedule.js';

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'install') {
    const config = getAdminConfig();
    const time = argument ?? config.jobs.startTime;
    if (!isTimeOfDay(time)) throw new Error(`"${time}" is not a time like 02:00`);
    const how = await installOsSchedule(time);
    if (config.jobs.startTime !== time) setAdminConfig({ ...config, jobs: { ...config.jobs, startTime: time } }); // the admin page shows the same time
    console.log(`The jobs now start every day at ${time} by ${how}. The server's own timer leaves them to it.`);
  } else if (command === 'remove') {
    await removeOsSchedule();
    console.log("The system schedule is removed. The server's own timer starts the jobs again.");
  } else if (command === 'status') {
    const { how, noted, entry } = await osScheduleStatus();
    const own = `the server's own timer, at ${getAdminConfig().jobs.startTime}`;
    console.log(`Scheduler:        ${how}`);
    console.log(`Entry in it:      ${entry ? `yes, daily at ${entry}` : 'none'}`);
    console.log(`Server's note:    ${noted ? `the system scheduler runs the jobs (set up for ${noted})` : `none; the jobs are started by ${own}`}`);
    if (Boolean(entry) !== Boolean(noted)) console.log('These two disagree: run "install" (or "remove") again.');
  } else {
    console.error('Usage: node scripts/jobs-schedule.js install [HH:MM] | remove | status');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  closeDb();
}
