// Run with `npm test`. The buffer a player has ready before it starts a converted video (System settings > FFmpeg > Buffer before
// playing): 5 to 30 s, 20 unless changed. Uses a throwaway database: DB_PATH is set before the server code is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-buffer-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { closeDb } = await import('../src/core/db.js');
const { DEFAULT_ADMIN_CONFIG, STREAM_BUFFER_CHOICES, getAdminConfig, getUserConfig, setAdminConfig, streamBufferSeconds } = await import(
  '../src/core/system-config.js'
);

after(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

const withBuffer = (bufferSeconds) => ({ ...getAdminConfig(), ffmpeg: { ...getAdminConfig().ffmpeg, realtime: { ...getAdminConfig().ffmpeg.realtime, bufferSeconds } } });

describe('stream buffer setting', () => {
  it('offers 5 to 30 seconds in steps of 5, and is 20 until the admin chooses', () => {
    assert.deepEqual(STREAM_BUFFER_CHOICES, [5, 10, 15, 20, 25, 30]);
    assert.equal(DEFAULT_ADMIN_CONFIG.ffmpeg.realtime.bufferSeconds, 20);
    assert.equal(getAdminConfig().ffmpeg.realtime.bufferSeconds, 20); // a database that has never saved the setting
    assert.equal(streamBufferSeconds(), 20);
  });

  it('keeps every choice the admin saves', () => {
    for (const seconds of STREAM_BUFFER_CHOICES) {
      setAdminConfig(withBuffer(seconds));
      assert.equal(getAdminConfig().ffmpeg.realtime.bufferSeconds, seconds);
      assert.equal(streamBufferSeconds(), seconds);
    }
  });

  it('answers 20 for a stored value that is not one of the choices', () => {
    for (const odd of [0, 7, 45, -5, '20', null, 2.5]) assert.equal(streamBufferSeconds(withBuffer(odd)), 20, String(odd));
  });

  it('is part of what every logged-in user can read, with the switch', () => {
    setAdminConfig(withBuffer(15));
    assert.equal(getUserConfig().ffmpeg.realtime.bufferSeconds, 15);
  });
});
