// The launcher behind run-server.bat: the server AND the two front ends, each restarted or rebuilt when its code changes, in ONE
// window. Every line of output starts with the name of the process it comes from.
//
//   [server]  node --watch-path=./src src/index.js   restarts by itself when a file in server/src changes
//   [web]     vite build --watch                      rebuilds web/build when a file the app uses changes (src, index.html, styles)
//   [pwa]     vite build --watch                      rebuilds pwa/build, the phone app at /app/. It imports web/src (the @web alias), so
//                                                      a change there rebuilds both
//
// After a rebuild, reload the browser tab. A rebuild does not type-check (`npm run build` in web/ or pwa/ does: tsc --noEmit);
// a file with a syntax error just fails to build, the message is printed here and the watcher carries on.
// A change to vite.config.ts, package.json or server/.env is read only at start: stop (Ctrl+C) and run run-server.bat again.
// "nowatch" as the first argument turns all watching off: the server runs once and web/pwa are served as they were built.
// Ctrl+C (or closing the window) stops everything. No dependencies: it only uses Node.
//
// Not meant to be run on its own: run-server.bat checks Node, installs what is missing, then starts this.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const dir = (name) => path.join(ROOT, name);
const children = [];
let stopping = false;

/** Kills the process and everything it started. On Windows `kill()` ends only that process, and `node --watch` runs the app as its child. */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill();
}

/** Writes what a process prints line by line, each line marked with its name (a line that is still being written waits for its end). */
function prefixed(name, stream, target) {
  const mark = `[${name}]`.padEnd(9);
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) target.write(`${mark}${line}\n`);
  });
  stream.on('end', () => rest && target.write(`${mark}${rest}\n`));
}

function start(name, cwd, args, { essential = false } = {}) {
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  prefixed(name, child.stdout, process.stdout);
  prefixed(name, child.stderr, process.stderr);
  child.on('error', (error) => console.error(`[${name}] could not start: ${error.message}`));
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.log(`[${name}] stopped (${signal ?? `exit code ${code}`})`);
    // the server ending ends the launcher (the window shows why); a watcher that ends leaves the others running
    if (essential) shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  // Ctrl+C already reaches every process of this window; this ends the ones that did not hear it, then leaves
  const force = setTimeout(() => {
    children.forEach(killTree);
    process.exit(code);
  }, 4000);
  const waiting = children.filter((child) => child.exitCode === null && child.signalCode === null);
  if (!waiting.length) process.exit(code);
  let left = waiting.length;
  for (const child of waiting) {
    child.on('exit', () => {
      if (--left === 0) {
        clearTimeout(force);
        process.exit(code);
      }
    });
  }
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// --- the server: restarts by itself when a file in server/src changes. --watch-path covers the whole folder (plain --watch would
// miss the files only its child processes load, like the routes). Settings come from server/.env when that file exists.
const watching = process.argv[2]?.toLowerCase() !== 'nowatch';
const serverArgs = watching ? ['--watch-path=./src'] : [];
if (fs.existsSync(path.join(dir('server'), '.env'))) serverArgs.push('--env-file=.env');
serverArgs.push('src/index.js');
console.log(
  watching
    ? 'Starting the server (it restarts when a file in server\\src changes), and rebuilding web and pwa when their code changes. Press Ctrl+C to stop.'
    : 'Starting the server without auto-restart or rebuilding. Press Ctrl+C to stop it.',
);
start('server', dir('server'), serverArgs, { essential: true });

// --- the front ends: vite's own watcher, run with the copy of vite each project installed
for (const name of watching ? ['web', 'pwa'] : []) {
  const vite = path.join(dir(name), 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(vite)) {
    console.error(`[${name}] not watched: run "npm install" in the ${name} folder first`);
    continue;
  }
  start(name, dir(name), [vite, 'build', '--watch']);
}
