// Run with `npm test`. Auto enhance: what it measures and plans for different pictures (plain numbers), what it does to real pixels
// (with sharp), and the routes that save the edit and show a preview of it (through the real routers and a temporary data folder).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhance-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { closeDb, db } = await import('../src/core/db.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { loadRoutes, mountRoutes } = await import('../src/routes/index.js');
const { setAdminConfig } = await import('../src/core/system-config.js');
const { enhanceRaw, measure, planFinish, planTone } = await import('../src/media/enhance.js');

// ---- pictures to look at ---------------------------------------------------------------------------------------------------------

/** Raw RGB of a w x h picture whose pixel (x, y) is `paint(x, y)` = [r, g, b]. */
function raw(w, h, paint) {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(paint(x, y).map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * w + x) * 3);
  return { data, w, h };
}
// A smooth scene: a grey ramp across (the sky and the ground), with a bright patch and a dark patch so that both ends are used.
const ramp = (x, w) => 40 + (170 * x) / w;
const scene = (transform = (v) => v) =>
  raw(200, 120, (x, y) => {
    const v = y < 12 ? 245 : y > 108 ? 12 : ramp(x, 200);
    return transform([v, v, v]);
  });
const plan = ({ data, w, h }, strength = 1) => planTone(measure(data, w, h), strength);
const median = (buffer) => [...buffer].filter((_, i) => i % 3 === 1).sort((a, b) => a - b)[Math.floor(buffer.length / 6)];

describe('measure and plan', () => {
  it('lifts a dark picture, tames a bright one, and leaves a balanced one almost alone', () => {
    const dark = plan(scene((p) => p.map((v) => v * 0.3)));
    const bright = plan(scene((p) => p.map((v) => 255 * (v / 255) ** 0.45)));
    const balanced = plan(scene());
    assert.ok(dark.gamma > 1.2, `dark: gamma ${dark.gamma}`);
    assert.ok(bright.gamma < 0.95, `bright: gamma ${bright.gamma}`);
    assert.ok(Math.abs(balanced.gamma - 1) < 0.12, `balanced: gamma ${balanced.gamma}`);
  });

  it('stretches a hazy picture, and never past the limits', () => {
    const hazy = plan(scene((p) => p.map((v) => 90 + v * 0.4))); // all tones squeezed between about 94 and 190
    assert.ok(hazy.white - hazy.black < 200, `levels ${hazy.black}..${hazy.white}`);
    assert.ok(hazy.black <= 45 && hazy.white >= 175);
  });

  it('does nothing at strength 0', () => {
    const none = plan(scene((p) => p.map((v) => 255 * (v / 255) ** 2.2)), 0);
    assert.equal(none.changed, false);
    assert.ok(Math.abs(none.gamma - 1) < 1e-4, `gamma ${none.gamma}`);
    assert.equal(none.black, 0);
    assert.equal(none.white, 255);
    const picture = scene();
    const finish = planFinish(measure(picture.data, picture.w, picture.h), 0);
    assert.equal(finish.sharpen, null);
    assert.equal(finish.colourChanged, false);
  });

  it('removes a faint colour cast, but not a strong tint, and not from a picture without colour', () => {
    const grey = (cast) => raw(200, 120, (x, y) => (y < 12 ? [245, 245, 245] : y > 108 ? [12, 12, 12] : cast.map((c) => ramp(x, 200) * c)));
    const warm = plan(grey([1.1, 1, 0.9]));
    assert.ok(warm.gains[0] < 1 && warm.gains[2] > 1, `warm gains ${warm.gains}`);
    const cool = plan(grey([0.9, 1, 1.1]));
    assert.ok(cool.gains[0] > 1 && cool.gains[2] < 1, `cool gains ${cool.gains}`);
    // grey-ish parts that are this orange are a sunset, not a cast
    const sunset = plan(grey([1.3, 0.95, 0.6]));
    assert.ok(sunset.gains.every((g) => Math.abs(g - 1) < 0.02), `sunset gains ${sunset.gains}`);
    assert.deepEqual(plan(scene()).gains, [1, 1, 1]);
  });

  it('takes part of a strong colour cast out of a dim scene, but not out of warm light or a bright blue one', () => {
    // a dim scene lit blue all over (a stage): nothing grey to judge by, but the whole average is far from grey
    const stage = (tint) => raw(200, 120, (x, y) => tint.map((c) => (y < 60 ? 70 : 40) * c + ((x * 7 + y * 3) % 20)));
    const blue = plan(stage([0.55, 0.6, 1.5]));
    assert.ok(blue.gains[2] < 0.95 && blue.gains[0] > 1.02, `stage gains ${blue.gains}`);
    assert.ok(blue.gains[2] > 0.6, 'never all the way to grey');
    // half strength corrects half as much; strength 0 not at all
    const half = plan(stage([0.55, 0.6, 1.5]), 0.5);
    assert.ok(half.gains[2] < 1 && half.gains[2] > blue.gains[2], `half gains ${half.gains}`);
    // the same colours in a bright scene are a blue sky or sea, and orange light is a sunset or candles: both are left alone
    const sky = plan(raw(200, 120, (x, y) => [60 + (x % 9), 120 + (y % 9), 215]));
    assert.ok(sky.gains.every((g) => g === 1), `sky gains ${sky.gains}`);
    const candles = plan(stage([1.5, 0.8, 0.45]));
    assert.ok(candles.gains.every((g) => g === 1), `candle gains ${candles.gains}`);
  });

  it('lifts a picture that is dark all over more than one that is dark but has well exposed highlights', () => {
    const underexposed = plan(scene((p) => p.map((v) => v * 0.3))); // even the bright parts are dim
    const moody = plan(scene((p) => p.map((v) => 255 * (v / 255) ** 2.2))); // dark, but the bright patch is bright: a dim room, a night scene
    assert.ok(underexposed.gamma > 1.3, `underexposed gamma ${underexposed.gamma}`);
    assert.ok(moody.gamma < underexposed.gamma - 0.25, `moody ${moody.gamma} vs underexposed ${underexposed.gamma}`);
  });

  it('does not lift a frame that is practically black', () => {
    const night = plan(raw(200, 120, () => [6, 7, 6]));
    assert.ok(Math.abs(night.gamma - 1) < 0.05, `gamma ${night.gamma}`);
  });

  it('adds colour to a dull picture, not to a vivid one nor to a black and white one', () => {
    const colour = (strength) => raw(100, 100, () => [100 + strength, 100, 100 - strength]); // a faint tint: dull
    const finish = (picture) => planFinish(measure(picture.data, picture.w, picture.h), 1, 1440).saturation;
    assert.ok(finish(colour(10)) > 1.05, 'dull');
    assert.equal(finish(raw(100, 100, () => [250, 20, 20])), 1); // vivid
    assert.equal(finish(raw(100, 100, () => [128, 128, 128])), 1); // no colour
  });
});

describe('enhanceRaw', () => {
  const png = ({ data, w, h }) => sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const asRaw = async (buffer) => (await sharp(buffer).raw().toBuffer({ resolveWithObject: true }));

  it('brings a dark picture up and keeps the same size', async () => {
    const dark = scene((p) => p.map((v) => v * 0.3));
    const out = await enhanceRaw(sharp, await png(dark), 1);
    assert.deepEqual([out.width, out.height, out.channels], [200, 120, 3]);
    assert.equal(out.data.length, 200 * 120 * 3);
    assert.ok(median(out.data) > median(dark.data) + 15, `median ${median(dark.data)} -> ${median(out.data)}`);
  });

  it('gives the same picture back at strength 0, and the same answer every time', async () => {
    const input = await png(scene((p) => p.map((v) => 255 * (v / 255) ** 2.2)));
    const original = await asRaw(input);
    const none = await enhanceRaw(sharp, input, 0);
    assert.ok(none.data.equals(original.data), 'unchanged at strength 0');
    const a = await enhanceRaw(sharp, input, 0.7);
    const b = await enhanceRaw(sharp, input, 0.7);
    assert.ok(a.data.equals(b.data), 'deterministic');
  });

  it('keeps a black and white picture black and white', async () => {
    const out = await enhanceRaw(sharp, await png(scene((p) => p.map((v) => 90 + v * 0.4))), 1);
    let worst = 0;
    for (let i = 0; i < out.data.length; i += 3) worst = Math.max(worst, Math.abs(out.data[i] - out.data[i + 1]), Math.abs(out.data[i + 1] - out.data[i + 2]));
    assert.ok(worst <= 2, `channels differ by up to ${worst}`);
  });

  it('shrinks to a shorter side when asked, never enlarges, and turns the way the camera recorded', async () => {
    const wide = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer();
    const small = await enhanceRaw(sharp, wide, 1, { shortSide: 400 });
    assert.deepEqual([small.width, small.height], [600, 400]);
    const same = await enhanceRaw(sharp, wide, 1, { shortSide: 1440 });
    assert.deepEqual([same.width, same.height], [1200, 800]);
    const turned = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const out = await enhanceRaw(sharp, turned, 1);
    assert.deepEqual([out.width, out.height], [100, 200]);
  });

  it('puts a transparent picture on white instead of failing', async () => {
    const see = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 0.5 } } }).png().toBuffer();
    const out = await enhanceRaw(sharp, see, 1);
    assert.equal(out.channels, 3);
  });
});

// ---- the routes ------------------------------------------------------------------------------------------------------------------

describe('edit routes', () => {
  let server;
  let base;
  let token;
  let id; // a dark 1200 x 800 photo
  let photo;

  const call = async (method, url, { json, body, auth = true } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(auth && token && { authorization: `Bearer ${token}` }), ...(json && { 'content-type': 'application/json' }) },
      body: json ? JSON.stringify(json) : body,
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, type, buffer, body: type.includes('json') ? JSON.parse(buffer.toString()) : null };
  };
  const preview = (edits, extra = '') => call('GET', `/assets/${id}/edits/preview?edits=${encodeURIComponent(JSON.stringify(edits))}${extra}`);
  const sizeOf = async (buffer) => {
    const { width, height } = await sharp(buffer).metadata();
    return [width, height];
  };
  const lumaOf = async (buffer) => (await sharp(buffer).greyscale().stats()).channels[0].mean;

  before(async () => {
    setAdminConfig({ upload: { chunkSizeMiB: 1 } });
    const api = express.Router();
    mountRoutes(api, [['/auth', (await import('../src/routes/auth.js')).router], ...(await loadRoutes(['media', 'upload']))]);
    const app = express();
    app.use('/api', express.json(), api);
    app.use(apiErrorHandler);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;

    const user = { email: 'a@example.com', name: 'A', password: 'password-for-tests' };
    await call('POST', '/auth/admin-sign-up', { json: user, auth: false });
    token = (await call('POST', '/auth/login', { json: user, auth: false })).body.accessToken;

    // dark, with a small bright part so there is something in it to bring out
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#05080c"/><stop offset="1" stop-color="#2c3a4a"/></linearGradient></defs>
      <rect width="1200" height="800" fill="url(#g)"/><rect x="100" y="100" width="200" height="120" fill="#f2efe6"/></svg>`;
    photo = await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
    const made = await call('POST', '/assets/chunked', { json: { filename: 'dark.jpg', size: photo.length, fileCreatedAt: '2025-05-05T10:00:00.000Z' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.totalChunks, 1);
    assert.equal((await call('PUT', `/assets/chunked/${made.body.uploadId}/chunks/0`, { body: photo })).status, 204);
    const done = await call('POST', `/assets/chunked/${made.body.uploadId}/complete`);
    assert.equal(done.status, 201);
    id = done.body.id;
  });

  after(() => {
    server.closeAllConnections();
    server.close();
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('shows a preview with the enhancement, brighter than without it, and saves nothing', async () => {
    const plain = await preview([]);
    assert.equal(plain.status, 200);
    assert.equal(plain.type, 'image/jpeg');
    assert.deepEqual(await sizeOf(plain.buffer), [1080, 720]); // longest side 1080 by default
    const enhanced = await preview([{ action: 'enhance', parameters: { strength: 1 } }]);
    assert.equal(enhanced.status, 200);
    assert.deepEqual(await sizeOf(enhanced.buffer), [1080, 720]);
    assert.ok((await lumaOf(enhanced.buffer)) > (await lumaOf(plain.buffer)) + 8, 'brighter');
    const half = await preview([{ action: 'enhance', parameters: { strength: 0.5 } }]);
    const lp = await lumaOf(plain.buffer);
    const lh = await lumaOf(half.buffer);
    const le = await lumaOf(enhanced.buffer);
    assert.ok(lh > lp && lh < le, `half way: ${lp} < ${lh} < ${le}`);
    assert.equal(db.prepare('SELECT edits FROM assets WHERE id = ?').get(id).edits, null);
  });

  it('scales the crop to the small copy, and rotates it', async () => {
    // 600 x 400 of the 1200 x 800 photo, turned: 400 x 600 at full size, 150 x 100 -> 100 x 150 at size 300
    const edits = [{ action: 'crop', parameters: { x: 0, y: 0, width: 600, height: 400 } }, { action: 'rotate', parameters: { angle: 90 } }];
    const small = await preview(edits, '&size=300');
    assert.deepEqual(await sizeOf(small.buffer), [100, 150]);
    // the enhance step comes last whatever its place in the list: same size
    const first = await preview([{ action: 'enhance', parameters: { strength: 1 } }, ...edits], '&size=300');
    assert.deepEqual(await sizeOf(first.buffer), [100, 150]);
  });

  it('refuses a bad list and a visitor', async () => {
    const bad = [
      [{ action: 'enhance', parameters: { strength: 2 } }],
      [{ action: 'enhance', parameters: {} }],
      [{ action: 'enhance', parameters: { strength: 1 } }, { action: 'enhance', parameters: { strength: 0.5 } }],
      [{ action: 'constructor', parameters: {} }],
      [{ action: 'unknown' }],
    ];
    for (const edits of bad) {
      assert.equal((await preview(edits)).status, 400, JSON.stringify(edits));
      assert.equal((await call('PUT', `/assets/${id}/edits`, { json: { edits } })).status, 400, JSON.stringify(edits));
    }
    assert.equal((await call('GET', `/assets/${id}/edits/preview?edits=not-json`)).status, 400);
    assert.equal((await call('GET', `/assets/${id}/edits/preview`, { auth: false })).status, 401);
    assert.equal((await call('GET', '/assets/00000000-0000-0000-0000-000000000000/edits/preview')).status, 404);
  });

  it('saves the enhancement: the same size, brighter thumbnails, listed as an edit, and gone again after a revert', async () => {
    const before = db.prepare('SELECT width, height FROM assets WHERE id = ?').get(id);
    const darkPreview = await call('GET', `/assets/${id}/thumbnail?size=preview`);
    assert.equal(darkPreview.status, 200);

    const edits = [{ action: 'enhance', parameters: { strength: 1 } }];
    const saved = await call('PUT', `/assets/${id}/edits`, { json: { edits } });
    assert.equal(saved.status, 200);
    assert.deepEqual((await call('GET', `/assets/${id}/edits`)).body.edits, edits);
    const row = db.prepare('SELECT edit_width, edit_height FROM assets WHERE id = ?').get(id);
    assert.deepEqual([row.edit_width, row.edit_height], [before.width, before.height]); // colours only: the size is the photo's own
    assert.equal((await call('GET', `/assets/${id}`)).body.isEdited, true);

    const lifted = await call('GET', `/assets/${id}/thumbnail?size=preview`);
    assert.deepEqual(await sizeOf(lifted.buffer), [1200, 800]); // not shrunk below the photo, not enlarged
    assert.ok((await lumaOf(lifted.buffer)) > (await lumaOf(darkPreview.buffer)) + 8, 'the saved preview is brighter');
    const thumb = await call('GET', `/assets/${id}/thumbnail?size=thumbnail`);
    assert.equal(thumb.status, 200);

    assert.equal((await call('DELETE', `/assets/${id}/edits`)).status, 204);
    assert.equal(db.prepare('SELECT edits FROM assets WHERE id = ?').get(id).edits, null);
    const back = await call('GET', `/assets/${id}/thumbnail?size=preview`);
    assert.ok(Math.abs((await lumaOf(back.buffer)) - (await lumaOf(darkPreview.buffer))) < 3, 'the original look is back');
  });

  it('still crops, rotates and mirrors as before', async () => {
    const edits = [
      { action: 'crop', parameters: { x: 100, y: 100, width: 600, height: 400 } },
      { action: 'rotate', parameters: { angle: 90 } },
      { action: 'mirror', parameters: { axis: 'horizontal' } },
    ];
    assert.equal((await call('PUT', `/assets/${id}/edits`, { json: { edits } })).status, 200);
    const row = db.prepare('SELECT edit_width, edit_height FROM assets WHERE id = ?').get(id);
    assert.deepEqual([row.edit_width, row.edit_height], [400, 600]);
    const shown = await call('GET', `/assets/${id}/thumbnail?size=preview`);
    assert.deepEqual(await sizeOf(shown.buffer), [400, 600]); // a preview is made smaller when it is larger than 1440, never enlarged
    await call('DELETE', `/assets/${id}/edits`);
  });
});
