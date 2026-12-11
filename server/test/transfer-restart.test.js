// Run with `npm test`. Two admin settings steer the server's child processes (children/service.js):
//  - upload.transferRestartAfter (System settings > Uploads): the transfer child is replaced after that many finished FILES
//    (children/transfer.js `isFileUpload`: only whole files count, never the chunks of one), when no request is in flight;
//  - processes.idleSeconds (System settings > Server processes): ONE idle time for the app child and the transfer child.
// The child here is a stand-in that only says "ready" (its "port" is its pid, so a test can tell one child from the next).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { after, before, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfer-restart-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const express = (await import('express')).default;
const { closeDb, db } = await import('../src/core/db.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { loadRoutes, mountRoutes } = await import('../src/routes/index.js');
const { createChildService, rewatchIdle } = await import('../src/children/service.js');
const { followIdleSetting } = await import('../src/children/idle-setting.js');
const { isFileUpload, isTransferRequest } = await import('../src/children/transfer.js');
const { DEFAULT_ADMIN_CONFIG, childIdleSeconds, getAdminConfig, isChildIdleSeconds, isTransferRestartAfter, setAdminConfig, transferRestartAfter } = await import(
  '../src/core/system-config.js'
);

const fakeChild = path.join(dir, 'fake-child.js');
fs.writeFileSync(fakeChild, `process.send({ type: 'ready', port: process.pid }); process.on('disconnect', () => process.exit(0));\n`);

const services = [];
const service = (restartAfter, idleSeconds = 0, extra = {}) => {
  const s = createChildService({ name: 'fake', file: fakeChild, idleSeconds, restartAfter, ...extra });
  services.push(s);
  return s;
};
/** Whether a promise settles within `ms` (a request that is held for the restart does not). */
const settles = (promise, ms = 200) => Promise.race([promise.then(() => true, () => true), sleep(ms).then(() => false)]);
const finish = (s, count) => {
  for (let i = 0; i < count; i++) s.fileDone();
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitUntil = async (condition) => {
  for (let i = 0; i < 100 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  return condition();
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let server;
let base;
let token;
async function call(method, url, json) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(json && { 'content-type': 'application/json' }) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  const api = express.Router();
  mountRoutes(api, [['/auth', (await import('../src/routes/auth.js')).router], ...(await loadRoutes(['admin']))]);
  const app = express();
  app.use('/api', express.json(), api);
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const user = { email: 'a@example.com', name: 'A', password: 'password-for-tests' };
  await call('POST', '/auth/admin-sign-up', user);
  token = (await call('POST', '/auth/login', user)).body.accessToken;
});

after(() => {
  for (const s of services) s.close();
  server.closeAllConnections();
  server.close();
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('which requests count as a file', () => {
  it('counts a single upload and the end of a chunked one, nothing else', () => {
    assert.ok(isFileUpload('POST', '/assets'));
    assert.ok(isFileUpload('POST', '/assets/'));
    assert.ok(isFileUpload('POST', '/assets/chunked/6f1c2d3e-0000-4000-8000-000000000000/complete'));
    assert.ok(!isFileUpload('POST', '/assets/chunked'), 'starting a chunked upload is not a file');
    assert.ok(!isFileUpload('PUT', '/assets/chunked/6f1c2d3e-0000-4000-8000-000000000000/chunks/3'), 'a chunk is not a file');
    assert.ok(!isFileUpload('GET', '/assets/chunked/6f1c2d3e-0000-4000-8000-000000000000'));
    assert.ok(!isFileUpload('DELETE', '/assets/chunked/6f1c2d3e-0000-4000-8000-000000000000'));
    assert.ok(!isFileUpload('POST', '/assets/bulk-upload-check'));
    assert.ok(!isFileUpload('GET', '/assets'));
    assert.ok(!isFileUpload('GET', '/download/archive'));
  });
  it('everything that counts is also answered by the transfer child', () => {
    for (const [method, url] of [
      ['POST', '/assets'],
      ['POST', '/assets/chunked/abc/complete'],
    ]) {
      assert.ok(isTransferRequest(method, url), `${method} ${url}`);
    }
  });
});

describe('the admin settings (System settings > Uploads and > Server processes)', () => {
  it('default to 10 files and 120 seconds', () => {
    assert.equal(DEFAULT_ADMIN_CONFIG.upload.transferRestartAfter, 10);
    assert.equal(DEFAULT_ADMIN_CONFIG.processes.idleSeconds, 120);
    assert.equal(transferRestartAfter(), 10);
    assert.equal(childIdleSeconds(), 120);
    assert.equal('transferIdleSeconds' in DEFAULT_ADMIN_CONFIG.upload, false, 'the idle time is no longer an upload setting: it is for every child');
  });

  it('are read from what the admin saved, and a stored value that is not allowed counts as the default', () => {
    assert.equal(transferRestartAfter({ upload: { transferRestartAfter: 25 } }), 25);
    assert.equal(transferRestartAfter({ upload: { transferRestartAfter: 0 } }), 0, '0 = never is a choice');
    assert.equal(childIdleSeconds({ processes: { idleSeconds: 45.5 } }), 45.5);
    assert.equal(childIdleSeconds({ processes: { idleSeconds: 0 } }), 0);
    for (const odd of [-1, 2.5, 1001, '10', null, NaN, undefined]) assert.equal(transferRestartAfter({ upload: { transferRestartAfter: odd } }), 10, String(odd));
    for (const odd of [-1, 86_401, '120', null, NaN, Infinity, undefined]) assert.equal(childIdleSeconds({ processes: { idleSeconds: odd } }), 120, String(odd));
    assert.equal(transferRestartAfter({}), 10, 'a config without the upload group');
    assert.equal(childIdleSeconds({}), 120, 'a config without the processes group');
    assert.ok(isTransferRestartAfter(1000) && !isTransferRestartAfter(1001));
    assert.ok(isChildIdleSeconds(86_400) && !isChildIdleSeconds(86_401));
  });

  it('are refused by PUT /admin/config when they are out of range, and saved when they are fine', async () => {
    const config = (await call('GET', '/admin/config')).body;
    assert.equal(config.upload.transferRestartAfter, 10, 'a config saved before these settings existed gets the defaults');
    assert.equal(config.processes.idleSeconds, 120);

    const put = ({ upload, processes } = {}) =>
      call('PUT', '/admin/config', { ...config, upload: { ...config.upload, ...upload }, processes: { ...config.processes, ...processes } });
    for (const upload of [{ transferRestartAfter: -1 }, { transferRestartAfter: 2.5 }, { transferRestartAfter: 1001 }, { transferRestartAfter: '10' }, { transferRestartAfter: null }]) {
      const refused = await put({ upload });
      assert.equal(refused.status, 400, JSON.stringify(upload));
      assert.match(refused.body.message, /transferRestartAfter/);
    }
    for (const processes of [{ idleSeconds: -1 }, { idleSeconds: 86_401 }, { idleSeconds: '60' }, { idleSeconds: null }]) {
      const refused = await put({ processes });
      assert.equal(refused.status, 400, JSON.stringify(processes));
      assert.match(refused.body.message, /processes\.idleSeconds/);
    }
    assert.equal(transferRestartAfter(), 10, 'nothing was saved by the refused requests');
    assert.equal(childIdleSeconds(), 120);

    const saved = await put({ upload: { transferRestartAfter: 25 }, processes: { idleSeconds: 30 } });
    assert.equal(saved.status, 200);
    assert.equal(transferRestartAfter(), 25);
    assert.equal(childIdleSeconds(), 30, 'a save in this process counts at once, the few seconds of cache do not hold it back');
    assert.equal(getAdminConfig().upload.chunkSizeMiB, config.upload.chunkSizeMiB, 'the chunk size is untouched');

    assert.equal((await put({ upload: { transferRestartAfter: 0 }, processes: { idleSeconds: 0 } })).status, 200, '0 = never is accepted');
    assert.equal(transferRestartAfter(), 0);
    assert.equal(childIdleSeconds(), 0);
    assert.equal((await put()).status, 200); // back to the defaults for the tests below
  });

  it('is asked of the database at most every 5 seconds without a config, and a save in this process counts at once', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    setAdminConfig({ ...getAdminConfig(), processes: { idleSeconds: 60 } });
    assert.equal(childIdleSeconds(), 60);

    // another process (the admin page saves in the app child) changes it behind our back
    const row = db.prepare("SELECT value FROM settings WHERE key = 'admin-config'").get();
    const stored = JSON.parse(row.value);
    stored.processes.idleSeconds = 90;
    db.prepare("UPDATE settings SET value = ? WHERE key = 'admin-config'").run(JSON.stringify(stored));

    assert.equal(childIdleSeconds(), 60, 'not asked again yet');
    t.mock.timers.tick(4_999);
    assert.equal(childIdleSeconds(), 60, 'still inside the 5 seconds');
    t.mock.timers.tick(1);
    assert.equal(childIdleSeconds(), 90, 'asked again: the change from the other process counts');

    setAdminConfig({ ...getAdminConfig(), processes: { idleSeconds: 15 } });
    assert.equal(childIdleSeconds(), 15, 'a save in this process does not wait for the 5 seconds');
    assert.equal(childIdleSeconds({ processes: { idleSeconds: 7 } }), 7, 'a config that is passed in is never cached');
    setAdminConfig({ ...getAdminConfig(), processes: { idleSeconds: 120 } });
  });

  it('start from the environment variables, and ignore garbage in them', () => {
    const defaultsWith = (env) => {
      const script = `const { DEFAULT_ADMIN_CONFIG: c } = await import(${JSON.stringify(new URL('../src/core/system-config.js', import.meta.url).href)}); console.log(JSON.stringify({ upload: c.upload, processes: c.processes }));`;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        env: {
          ...process.env,
          TRANSFER_CHILD_RESTART_AFTER: '',
          TRANSFER_CHILD_IDLE_SECONDS: '',
          APP_CHILD_IDLE_SECONDS: '',
          DB_PATH: path.join(dir, 'env-test.db'),
          ...env,
        },
        encoding: 'utf8',
      });
      return JSON.parse(out.trim().split('\n').pop());
    };
    assert.deepEqual(defaultsWith({}), { upload: { chunkSizeMiB: 10, transferRestartAfter: 10 }, processes: { idleSeconds: 120 } });
    assert.deepEqual(defaultsWith({ TRANSFER_CHILD_RESTART_AFTER: '40', TRANSFER_CHILD_IDLE_SECONDS: '300' }), {
      upload: { chunkSizeMiB: 10, transferRestartAfter: 40 },
      processes: { idleSeconds: 300 },
    });
    assert.equal(defaultsWith({ APP_CHILD_IDLE_SECONDS: '90' }).processes.idleSeconds, 90, 'a server that only set the app one keeps it');
    assert.equal(defaultsWith({ TRANSFER_CHILD_IDLE_SECONDS: '300', APP_CHILD_IDLE_SECONDS: '90' }).processes.idleSeconds, 300, 'both set: the transfer one is the start');
    assert.equal(defaultsWith({ TRANSFER_CHILD_RESTART_AFTER: '7.9' }).upload.transferRestartAfter, 7, 'a whole number of files');
    assert.equal(defaultsWith({ TRANSFER_CHILD_RESTART_AFTER: '0' }).upload.transferRestartAfter, 0);
    assert.equal(defaultsWith({ TRANSFER_CHILD_RESTART_AFTER: 'abc' }).upload.transferRestartAfter, 10, 'not a number: the built-in default');
    assert.equal(defaultsWith({ TRANSFER_CHILD_IDLE_SECONDS: 'abc', APP_CHILD_IDLE_SECONDS: 'xyz' }).processes.idleSeconds, 120);
    assert.equal(defaultsWith({ TRANSFER_CHILD_IDLE_SECONDS: '-5' }).processes.idleSeconds, 0, 'negative counts as 0, like the idle setting always did');
  });
});

describe('replacing the child after N files', () => {
  it('keeps the child until the Nth file, then starts a new one at the next request', async () => {
    const s = service(3);
    const first = await s.ensure();
    finish(s, 2);
    assert.equal(await s.ensure(), first, 'two of three files: same child');
    finish(s, 1);
    const second = await s.ensure();
    assert.notEqual(second, first, 'the third file replaced the child');
    assert.ok(await waitUntil(() => !alive(first)), 'the old child exited');
    assert.ok(alive(second));
  });

  it('counts again from zero for the new child', async () => {
    const s = service(2);
    const first = await s.ensure();
    finish(s, 2);
    const second = await s.ensure();
    assert.notEqual(second, first);
    finish(s, 1);
    assert.equal(await s.ensure(), second, 'one file for the new child is not enough');
    finish(s, 1);
    assert.notEqual(await s.ensure(), second, 'two files replaced it again');
  });

  it('never cuts a request that is still running: the swap waits for it', async () => {
    const s = service(1);
    const first = await s.ensure();
    s.begin(); // a request in flight (the upload that has just finished is one: it ends when its connection closes)
    s.begin(); // and a second one, say a chunk of another upload
    s.fileDone();
    assert.equal(await s.ensure(), first, 'the limit is reached but two requests are running');
    s.end();
    assert.equal(await s.ensure(), first, 'one request is still running');
    assert.ok(alive(first));
    s.end();
    const second = await s.ensure();
    assert.notEqual(second, first, 'the last request ended: now it is replaced');
    assert.ok(await waitUntil(() => !alive(first)));
  });

  it('does nothing with 0 (off)', async () => {
    const s = service(0);
    const first = await s.ensure();
    finish(s, 50);
    assert.equal(await s.ensure(), first);
  });

  it('ignores a file that is reported while there is no child', async () => {
    const s = service(1);
    s.fileDone(); // nothing running: must not count towards the child that starts next
    const first = await s.ensure();
    assert.equal(await s.ensure(), first);
    s.fileDone();
    assert.notEqual(await s.ensure(), first, 'its own first file replaces it');
  });
});

describe('a setting that changes while the child runs', () => {
  it('the limit is read when a file finishes: lowering it replaces the child at once, 0 switches it off', async () => {
    let limit = 100;
    const s = service(() => limit);
    const first = await s.ensure();
    finish(s, 4);
    assert.equal(await s.ensure(), first, '4 of 100 files');
    limit = 5; // the admin lowers it: 4 files are already done
    s.fileDone();
    const second = await s.ensure();
    assert.notEqual(second, first, 'the 5th file reached the new limit');
    limit = 0;
    finish(s, 50);
    assert.equal(await s.ensure(), second, '0 = never');
  });

  it('the idle time is read after each request: the child stops when it is over, and 0 keeps it', async () => {
    let seconds = 0.15;
    const s = service(0, () => seconds);
    const first = await s.ensure();
    s.begin();
    s.end(); // the idle clock starts now: 0.15 s
    assert.ok(await waitUntil(() => !alive(first)), 'the idle child stopped');

    seconds = 0; // never
    const second = await s.ensure();
    s.begin();
    s.end();
    await sleep(400);
    assert.ok(alive(second), 'with 0 it stays');
    assert.equal(await s.ensure(), second);
  });

  it('two children that share the one idle function both stop by it (the app child and the transfer child)', async () => {
    let seconds = 0.15;
    const idle = () => seconds;
    const app = service(0, idle);
    const transfer = service(0, idle);
    const [appPid, transferPid] = [await app.ensure(), await transfer.ensure()];
    for (const s of [app, transfer]) {
      s.begin();
      s.end();
    }
    assert.ok(await waitUntil(() => !alive(appPid) && !alive(transferPid)), 'both stopped after the same idle time');
  });

  it('a setting that cannot be read keeps the last good value instead of throwing inside a request handler', async () => {
    let broken = false;
    const s = service(
      () => {
        if (broken) throw new Error('database is locked');
        return 2;
      },
      () => {
        if (broken) throw new Error('database is locked');
        return 0;
      },
    );
    const first = await s.ensure();
    s.fileDone(); // 1 of 2
    broken = true;
    assert.doesNotThrow(() => {
      s.begin();
      s.end(); // reads the idle time
      s.fileDone(); // reads the limit: still 2, so this is the second file
    });
    assert.notEqual(await s.ensure(), first, 'the last good limit (2) was still used');

    const never = service(() => {
      throw new Error('database is locked');
    });
    const only = await never.ensure();
    assert.doesNotThrow(() => finish(never, 20));
    assert.equal(await never.ensure(), only, 'no good value yet: 0, never');
  });
});

describe('a restart that is due while requests are in flight (the gate)', () => {
  // The web app uploads two files at once: there is almost never a moment with no request, so waiting for one would postpone the
  // restart for the whole run. Once it is due, the new requests wait for the running ones, then go to the new child.
  it('holds a new request until the running ones are over, then hands it the NEW child', async () => {
    const s = service(1);
    const a = s.begin();
    const old = await s.ensure(a);
    const b = s.begin(); // a second upload, still running
    assert.equal(await s.ensure(b), old);
    s.fileDone(); // a finished its file: the restart is due, b is still running
    const c = s.begin(); // the next request of the first upload
    const wait = s.ensure(c);
    assert.equal(await settles(wait), false, 'c waits while b is running');
    s.end(a);
    assert.equal(await settles(wait), false, 'a is over but b is still running: the old child must stay');
    assert.ok(alive(old));
    s.end(b);
    const fresh = await wait;
    assert.notEqual(fresh, old, 'b is over: c got the new child');
    assert.ok(await waitUntil(() => !alive(old)), 'and the old child exited');
    s.end(c);
  });

  it('a waiting request whose client leaves does not make the server think it is quiet while a real request still runs', async () => {
    const s = service(1);
    const a = s.begin();
    const old = await s.ensure(a);
    const b = s.begin(); // a long upload that is really running
    await s.ensure(b);
    s.fileDone(); // a's file is stored: due
    const c = s.begin();
    const wait = s.ensure(c);
    assert.equal(await settles(wait), false);
    s.end(c); // the client of c gave up while it waited
    s.end(a);
    await sleep(300);
    assert.ok(alive(old), 'b is still being served by the old child: it must not be stopped');
    s.end(b);
    assert.ok(await waitUntil(() => !alive(old)), 'now it is quiet: the swap happens');
    assert.notEqual(await s.ensure(s.begin()), old);
  });

  it('gives up waiting after holdMs when the running requests are long, then nobody waits for holdPauseMs', async () => {
    const s = service(1, 0, { holdMs: 250, holdPauseMs: 600 });
    const a = s.begin();
    const old = await s.ensure(a);
    const b = s.begin(); // a request that lasts (a big zip)
    await s.ensure(b);
    s.fileDone();
    const c = s.begin();
    const started = Date.now();
    assert.equal(await s.ensure(c), old, 'after holdMs c goes to the old child');
    const waited = Date.now() - started;
    assert.ok(waited >= 200 && waited < 1000, 'it waited about holdMs: ' + waited + ' ms');
    const d = s.begin();
    const t = Date.now();
    assert.equal(await s.ensure(d), old);
    assert.ok(Date.now() - t < 100, 'no new waiting during the pause');
    assert.ok(alive(old), 'nothing was cut');
    for (const ticket of [a, b, c, d]) s.end(ticket); // everything is over: now it is quiet and the restart is done
    assert.ok(await waitUntil(() => !alive(old)));
  });

  it('a request that comes when nothing else is running is not held (the restart already happened)', async () => {
    const s = service(1);
    const a = s.begin();
    const old = await s.ensure(a);
    s.fileDone();
    s.end(a); // quiet: swapped
    const b = s.begin();
    const started = Date.now();
    const fresh = await s.ensure(b);
    assert.notEqual(fresh, old);
    assert.ok(Date.now() - started < 3000);
  });

  it('a child that dies while requests wait for it does not strand them', async () => {
    const s = service(1);
    const a = s.begin();
    const old = await s.ensure(a);
    s.fileDone();
    const c = s.begin();
    const wait = s.ensure(c);
    assert.equal(await settles(wait), false);
    process.kill(old); // crash
    const fresh = await wait;
    assert.notEqual(fresh, old, 'a new child was started for the waiting request');
    s.end(a);
    s.end(c);
  });

  it('close() while requests wait: they are told the server is shutting down', async () => {
    const s = service(1);
    const a = s.begin();
    await s.ensure(a);
    s.fileDone();
    const c = s.begin();
    const wait = s.ensure(c);
    assert.equal(await settles(wait), false);
    s.close();
    await assert.rejects(wait, /shutting down/);
  });

  it('a service that never restarts (the app child) never makes a request wait', async () => {
    const s = service(0);
    const tickets = Array.from({ length: 50 }, () => s.begin());
    const started = Date.now();
    const ports = await Promise.all(tickets.map((t) => s.ensure(t)));
    assert.equal(new Set(ports).size, 1);
    assert.ok(Date.now() - started < 3000);
    for (const t of tickets) s.end(t);
  });
});

describe('the admin changes the idle time while a child is already waiting', () => {
  it('"never" becomes a number: the child stops without another request', async () => {
    let seconds = 0;
    const s = service(0, () => seconds);
    const pid = await s.ensure();
    s.begin();
    s.end(); // idle time 0: no timer is armed
    await sleep(300);
    assert.ok(alive(pid), 'with 0 it stays');
    seconds = 0.2;
    rewatchIdle();
    assert.ok(await waitUntil(() => !alive(pid)), 'it counts the new time although no request came after the change');
  });

  it('the new time counts from the end of the last request, not from the change', async () => {
    let seconds = 30;
    const s = service(0, () => seconds);
    const pid = await s.ensure();
    s.begin();
    s.end();
    await sleep(1000); // idle for 1 s already
    seconds = 1.2; // the admin saves 1.2 s: 0.2 s are left
    const changed = Date.now();
    rewatchIdle();
    assert.ok(await waitUntil(() => !alive(pid)), 'stopped');
    assert.ok(Date.now() - changed < 900, `stopped after ${Date.now() - changed} ms: it waited a whole new 1.2 s`);
  });

  it('a request that is running is never cut by the change', async () => {
    let seconds = 30;
    const s = service(0, () => seconds);
    const pid = await s.ensure();
    s.begin(); // a long download
    seconds = 0.1;
    rewatchIdle();
    await sleep(400);
    assert.ok(alive(pid), 'a running request keeps it');
    s.end();
    assert.ok(await waitUntil(() => !alive(pid)), 'it stops once the request is over');
  });

  it('the middleware tells the children only when the config was really saved (PUT /api/admin/config, a success)', async () => {
    let seconds = 0;
    const s = service(0, () => seconds);
    const pid = await s.ensure();
    s.begin();
    s.end();
    seconds = 0.2;
    const pass = (method, path, status) => {
      const res = Object.assign(new EventEmitter(), { statusCode: status });
      let passed = false;
      followIdleSetting({ method, path }, res, () => (passed = true));
      assert.ok(passed, 'the request always goes on');
      res.emit('finish');
    };
    pass('PUT', '/api/admin/config', 400); // refused
    pass('GET', '/api/admin/config', 200); // only a read
    pass('PUT', '/api/admin/config/defaults', 200); // another route
    await sleep(500);
    assert.ok(alive(pid), 'none of those changes anything');
    pass('PUT', '/api/admin/config/', 200); // saved (a trailing slash is the same route)
    assert.ok(await waitUntil(() => !alive(pid)), 'a saved config is heard');
  });
});
