// Run with `npm test`. Real-time transcoding: which videos are converted, the playlist, and the ffmpeg arguments (no ffmpeg needed).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SEGMENT_SECONDS, parseBitrate, playlist, segmentArgs, segmentCount, streamPlan } from '../src/media/stream.js';

const ffmpeg = (over = {}) => ({ crf: 23, preset: 'veryfast', maxBitrate: '0', targetResolution: '720', threads: 0, realtime: { enabled: true }, ...over });
// a 1920x1080 video of 60 s and 30 MB (4 Mbit/s)
const video = (over = {}) => ({ width: 1920, height: 1080, duration_ms: 60_000, file_size: 30_000_000, ...over });

describe('parseBitrate', () => {
  it('reads k and M, and treats the rest as no limit', () => {
    assert.equal(parseBitrate('5000k'), 5_000_000);
    assert.equal(parseBitrate('2.5M'), 2_500_000);
    assert.equal(parseBitrate('800000'), 800_000);
    for (const none of ['0', '', 'fast', undefined, null]) assert.equal(parseBitrate(none), 0);
  });
});

describe('streamPlan', () => {
  it('does nothing while real-time transcoding is off', () => {
    assert.equal(streamPlan(video(), ffmpeg({ realtime: { enabled: false } })), null);
  });

  it('shrinks a video larger than the target resolution, by its shorter side', () => {
    assert.equal(streamPlan(video(), ffmpeg()).height, 720);
    assert.equal(streamPlan(video({ width: 1080, height: 1920 }), ffmpeg()).height, 720); // portrait
  });

  it('leaves a video that is already small enough', () => {
    assert.equal(streamPlan(video({ width: 1280, height: 720 }), ffmpeg()), null);
    assert.equal(streamPlan(video({ width: 640, height: 480 }), ffmpeg()), null);
  });

  it('keeps the size and only limits the bitrate when the target resolution is "original"', () => {
    assert.equal(streamPlan(video(), ffmpeg({ targetResolution: 'original' })), null);
    const plan = streamPlan(video(), ffmpeg({ targetResolution: 'original', maxBitrate: '2000k' }));
    assert.equal(plan.height, 0);
    assert.equal(plan.maxBps, 2_000_000);
  });

  it('converts a small video whose bitrate is above the maximum, but not one below it', () => {
    const small = video({ width: 1280, height: 720 });
    assert.ok(streamPlan(small, ffmpeg({ maxBitrate: '2000k' })));
    assert.equal(streamPlan(small, ffmpeg({ maxBitrate: '8000k' })), null);
  });

  it('ignores a video of unknown length, and falls back on bad settings', () => {
    assert.equal(streamPlan(video({ duration_ms: null }), ffmpeg()), null);
    const plan = streamPlan(video(), ffmpeg({ preset: 'nonsense', crf: 'high' }));
    assert.equal(plan.preset, 'veryfast');
    assert.equal(plan.crf, 23);
  });

  it('gives a new version when a setting changes (the segment URLs change with it)', () => {
    assert.notEqual(streamPlan(video(), ffmpeg()).version, streamPlan(video(), ffmpeg({ crf: 28 })).version);
  });
});

describe('playlist', () => {
  const plan = (durationMs) => ({ durationMs });

  it('lists one segment per 6 seconds, the last one shorter, and ends the list', () => {
    const lines = playlist(plan(13_500), '?key=abc').trim().split('\n');
    assert.deepEqual(lines.slice(0, 5), ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD']);
    assert.deepEqual(lines.slice(5, -1), ['#EXTINF:6.000,', '0.ts?key=abc', '#EXTINF:6.000,', '1.ts?key=abc', '#EXTINF:1.500,', '2.ts?key=abc']);
    assert.equal(lines.at(-1), '#EXT-X-ENDLIST');
  });

  it('does not add an empty segment when the length is an exact multiple (or a hair over)', () => {
    assert.equal(segmentCount(plan(12_000)), 2);
    assert.equal(segmentCount(plan(12_010)), 2);
    assert.equal(segmentCount(plan(12_500)), 3);
    assert.equal(segmentCount(plan(300)), 1);
  });
});

describe('segmentArgs', () => {
  const plan = { height: 720, crf: 26, preset: 'fast', maxBps: 2_000_000, threads: 2 };
  const flag = (args, name) => args[args.indexOf(name) + 1];

  it('starts at the segment, continues the time stamps, and reads the file it was given', () => {
    const args = segmentArgs('/lib/a.mp4', 3, plan);
    assert.equal(flag(args, '-ss'), String(3 * SEGMENT_SECONDS));
    assert.equal(flag(args, '-t'), String(SEGMENT_SECONDS));
    assert.equal(flag(args, '-output_ts_offset'), String(3 * SEGMENT_SECONDS));
    assert.equal(flag(args, '-i'), '/lib/a.mp4');
    assert.equal(args.at(-1), 'pipe:1');
  });

  it('applies the admin settings', () => {
    const args = segmentArgs('/lib/a.mp4', 0, plan);
    assert.equal(flag(args, '-crf'), '26');
    assert.equal(flag(args, '-preset'), 'fast');
    assert.equal(flag(args, '-maxrate'), '2000000');
    assert.equal(flag(args, '-bufsize'), '2000000'); // one second of the cap: a bigger buffer lets each segment run over it
    assert.equal(flag(args, '-threads'), '2');
    assert.match(flag(args, '-vf'), /720/);
  });

  it('adds no filter, limit or thread count that was not asked for', () => {
    const args = segmentArgs('/lib/a.mp4', 0, { height: 0, crf: 23, preset: 'veryfast', maxBps: 0, threads: 0 });
    for (const name of ['-vf', '-maxrate', '-bufsize', '-threads']) assert.ok(!args.includes(name), name);
  });
});
