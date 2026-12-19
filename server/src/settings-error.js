// What the server does when appsettings.json is missing or wrong (src/index.js starts this INSTEAD of the server): it listens on the
// usual port and answers EVERY request with status 503 and the list of errors, and nothing else. A browser shows a plain page with
// the errors, a program that calls /api gets the same list as JSON. No database is opened, no child process is started, no photo or
// login is reachable, and the web app is not served. The process stays up (a stopped server could not show anything); fix the file and
// start the server again.
//
// Imports only the checker, never app-settings.js (that one throws when the settings are wrong).
import http from 'node:http';
import path from 'node:path';
import { describeProblems } from './core/app-settings-check.js';

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The page: self-contained (no script, no file to load), and only the file's name, never where it is on the disk. */
export function settingsErrorPage(fileName, problems) {
  const items = problems.map((p) => `<li>${escapeHtml(p)}</li>`).join('\n      ');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Server settings error</title>
  <style>
    :root { color-scheme: light dark; }
    body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 2rem 1rem; background: Canvas; color: CanvasText; }
    main { max-width: 46rem; margin: 0 auto; }
    h1 { font-size: 1.5rem; margin: 0 0 .75rem; color: #d93025; }
    li { margin: .4rem 0; overflow-wrap: anywhere; }
    code { background: rgba(127, 127, 127, .2); padding: .1rem .35rem; border-radius: 4px; }
  </style>
</head>
<body>
  <main>
    <h1>The server cannot start</h1>
    <p><code>${escapeHtml(fileName)}</code> is missing or has a mistake. Nothing else works until it is fixed.</p>
    <ul>
      ${items}
    </ul>
    <p>Fix <code>${escapeHtml(fileName)}</code> (in the server folder, next to <code>.env</code>), then restart the server.</p>
  </main>
</body>
</html>
`;
}

/** @param {{ file: string, problems: string[] }} failed what loadAppSettings() answered */
export function serveSettingsError({ file, problems }, port = process.env.PORT || 3000) {
  const name = path.basename(file);
  console.error(describeProblems(file, problems));
  const page = settingsErrorPage(name, problems);
  const json = JSON.stringify({ message: `${name} is missing or not valid, so the server is not running.`, statusCode: 503, problems });

  const server = http.createServer((req, res) => {
    const api = /^\/api(?:[/?#]|$)/.test(req.url ?? '');
    const body = api ? json : page;
    res.writeHead(503, {
      'Content-Type': api ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.on('error', (error) => {
    console.error(`Cannot listen on port ${port} to show the errors: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, () => console.error(`Showing these errors at http://localhost:${port}. Nothing else is running.`));
  return server;
}
