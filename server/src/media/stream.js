// Real-time transcoding: playing a video smaller than it is stored (admin: System settings > FFmpeg > Real-time transcoding).
//
// Nothing is stored and the original file is never touched. The server describes the video as an HLS playlist of short
// segments (playlist()) and runs one ffmpeg per segment, when the player asks for that segment (pipeSegment()). Because the
// player asks for segments by number, seeking works; a single `ffmpeg | response` stream could not seek.
//
// Pure functions + one spawn: no database or config import, so the tests (and the app child) load it for free.
import { spawn } from 'node:child_process';
import { createGate } from './media.js';

export const SEGMENT_SECONDS = 6;

// Each segment is one ffmpeg process. They get their own gate so that playing videos never starves thumbnails (MEDIA_JOBS)
// and the other way round.
const gate = createGate(Math.max(1, Number(process.env.STREAM_JOBS) || 2));

const PRESETS = new Set(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow']);

/** "5000k" / "2.5M" / "800000" -> bits per second; 0 (no limit) for "0" or anything else. */
export function parseBitrate(value) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(String(value ?? ''));
  if (!m) return 0;
  return Math.round(Number(m[1]) * { '': 1, k: 1e3, m: 1e6 }[m[2].toLowerCase()]);
}

/**
 * What the admin settings do to this video, or null when it is played as it is (real-time transcoding off, or the video is
 * already within the target resolution and the maximum bitrate: re-encoding it would only cost CPU).
 * @param video a row of `assets` (width / height are the displayed size, rotation included)
 * @param ffmpeg the `ffmpeg` part of the admin config
 */
export function streamPlan(video, ffmpeg) {
  const { width, height, duration_ms: durationMs, file_size: fileSize } = video;
  if (!ffmpeg.realtime.enabled || !(durationMs > 0)) return null;
  const shortSide = Math.min(width || Infinity, height || Infinity); // 1080 for 1920x1080 and for 1080x1920
  const target = Number(ffmpeg.targetResolution) || 0; // "original" -> 0: keep the size
  const maxBps = parseBitrate(ffmpeg.maxBitrate);
  const tooLarge = target > 0 && shortSide > target;
  const tooFast = maxBps > 0 && (fileSize * 8000) / durationMs > maxBps;
  if (!tooLarge && !tooFast) return null;

  const plan = {
    height: tooLarge ? target : 0, // 0: do not scale
    crf: Number.isFinite(ffmpeg.crf) ? Math.min(51, Math.max(0, ffmpeg.crf)) : 23,
    preset: PRESETS.has(ffmpeg.preset) ? ffmpeg.preset : 'veryfast',
    maxBps,
    threads: Number.isInteger(ffmpeg.threads) && ffmpeg.threads > 0 ? ffmpeg.threads : 0,
    durationMs,
  };
  plan.version = [plan.height, plan.crf, plan.preset, plan.maxBps].join('-'); // in the segment URLs: a new setting is a new URL
  return plan;
}

/** How many segments the video has. */
export const segmentCount = (plan) => Math.max(1, Math.ceil((plan.durationMs / 1000 - 0.05) / SEGMENT_SECONDS));

/** The playlist (VOD). `query` ("?key=...") is added to every segment address: a relative address does not inherit it. */
export function playlist(plan, query = '') {
  const total = plan.durationMs / 1000;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEGMENT_SECONDS}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
  for (let i = 0; i < segmentCount(plan); i++) {
    lines.push(`#EXTINF:${Math.min(SEGMENT_SECONDS, total - i * SEGMENT_SECONDS).toFixed(3)},`, `${i}.ts${query}`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}

/** The ffmpeg arguments that write segment `index` (MPEG-TS, H.264 + AAC: what every HLS player takes) to stdout. */
export function segmentArgs(file, index, plan) {
  const start = index * SEGMENT_SECONDS;
  const args = ['-v', 'error', '-nostdin', '-ss', String(start), '-t', String(SEGMENT_SECONDS), '-i', file, '-map', '0:v:0', '-map', '0:a:0?'];
  // ffmpeg turns the picture upright before the filters, so iw / ih are the displayed size: the shorter side becomes `height`
  if (plan.height) args.push('-vf', `scale=w='if(gt(iw,ih),-2,${plan.height})':h='if(gt(iw,ih),${plan.height},-2)'`);
  args.push('-c:v', 'libx264', '-preset', plan.preset, '-crf', String(plan.crf), '-pix_fmt', 'yuv420p');
  // a one second buffer: every segment is its own encode, so the rate control starts again each time and a bigger buffer lets
  // each one run well over the cap (2x measured about 35% over; 1x about 20%, most of which is the audio and the container)
  if (plan.maxBps) args.push('-maxrate', String(plan.maxBps), '-bufsize', String(plan.maxBps));
  if (plan.threads) args.push('-threads', String(plan.threads));
  // every segment starts with a key frame, and its time stamps continue where the one before it ended
  args.push('-force_key_frames', '0', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-af', 'aresample=async=1:first_pts=0');
  args.push('-output_ts_offset', String(start), '-f', 'mpegts', 'pipe:1');
  return args;
}

/**
 * Write segment `index` of `file` to the response while ffmpeg makes it. Resolves when it is sent (or the player went away,
 * which stops ffmpeg: a seek or a stop abandons the segments it asked for). Rejects, before anything is sent, when ffmpeg fails.
 */
export function pipeSegment(res, file, index, plan) {
  return gate(
    () =>
      new Promise((resolve, reject) => {
        if (res.destroyed) return resolve(); // it left while it waited for its turn
        const child = spawn('ffmpeg', segmentArgs(file, index, plan), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let sent = false;
        let err = '';
        child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
        child.stdout.on('data', (chunk) => {
          if (!sent) {
            sent = true;
            res.setHeader('Content-Type', 'video/mp2t');
            res.setHeader('Cache-Control', 'private, max-age=3600');
          }
          if (!res.write(chunk)) {
            child.stdout.pause();
            res.once('drain', () => child.stdout.resume());
          }
        });
        res.on('close', () => child.kill('SIGKILL'));
        child.on('error', reject); // ffmpeg is not installed
        child.on('close', (code) => {
          if (res.destroyed) return resolve();
          if (sent && code === 0) {
            res.end();
            return resolve();
          }
          if (!sent) return reject(new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').pop() || 'no output'}`));
          res.destroy(); // failed half way: the player asks again
          resolve();
        });
      }),
  );
}
