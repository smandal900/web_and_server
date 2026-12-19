// The entry point (npm start, the service, deploy/pi-fresh-install.sh all name this file). It checks server/appsettings.json first:
//  - the file is complete and right: it gives the checked settings to every process the server starts (APPSETTINGS_SNAPSHOT, see
//    core/app-settings.js) and starts the server (server.js);
//  - it is missing or wrong: nothing else is loaded. No database, no child process. The server only listens on the usual port and
//    answers every request with the list of errors (settings-error.js), so whoever opens it in a browser sees what to fix.
import { loadAppSettings } from './core/app-settings-check.js';

const loaded = loadAppSettings();
if (loaded.settings) {
  process.env.APPSETTINGS_SNAPSHOT = JSON.stringify(loaded.settings);
  await import('./server.js');
} else {
  const { serveSettingsError } = await import('./settings-error.js');
  serveSettingsError(loaded);
}
