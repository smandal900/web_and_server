// The settings of server/appsettings.json for the code that uses them: `appSettings.session.idleMinutes`.
//
// The file is mandatory and has no built-in values behind it (the rules are in app-settings-check.js). If it is missing or wrong,
// importing this module throws AppSettingsError, so no code that needs a setting ever runs with a guessed one. The server's launcher
// (src/index.js) checks the file first and never loads the server then, so this error is what a SCRIPT (scripts/run-jobs.js ...)
// stops with; the server shows the errors on its web page instead.
//
// The launcher checks the file once, and gives every child process the settings it checked (APPSETTINGS_SNAPSHOT, as JSON). So the
// processes of one server run all use the same values, and a file that is edited or broken while the server runs changes nothing
// until the server is started again. A script that is started by itself reads the file.
import { appSettingsFile, checkAppSettings, describeProblems, loadAppSettings } from './app-settings-check.js';

export class AppSettingsError extends Error {
  constructor(file, problems) {
    super(describeProblems(file, problems));
    this.name = 'AppSettingsError';
    this.problems = problems;
    this.stack = `${this.name}: ${this.message}`; // a stack trace would only bury the list
  }
}

const loaded = process.env.APPSETTINGS_SNAPSHOT ? { file: appSettingsFile(), ...checkAppSettings(process.env.APPSETTINGS_SNAPSHOT) } : loadAppSettings();
if (!loaded.settings) throw new AppSettingsError(loaded.file, loaded.problems);

/** The settings, frozen and complete. */
export const appSettings = loaded.settings;
