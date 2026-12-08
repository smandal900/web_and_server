// Small helpers for playing a video that is made while it plays (real-time transcoding, components/viewer/StreamVideo.tsx).
// A server that converts a video no faster than it plays (a Raspberry Pi) cannot keep a player fed: left alone, the player starts at
// once and stops at the end of every 6 second segment to wait for the next. Waiting for some seconds up front, and again whenever it
// runs dry, trades that stutter for one wait. How many is the admin's choice (System settings > FFmpeg > Buffer before playing, 5 to
// 30 s, 20 unless changed); the server sends it with the features, and the Android app waits for the same.

/** The parts of a `TimeRanges` that are needed here. */
export interface Ranges {
  length: number;
  start(index: number): number;
  end(index: number): number;
}

/** Seconds of video buffered in front of the playhead (0 when the playhead is outside every buffered range). */
export function secondsAhead(buffered: Ranges, time: number, tolerance = 0.1): number {
  for (let i = 0; i < buffered.length; i++) {
    if (time >= buffered.start(i) - tolerance && time <= buffered.end(i) + tolerance) return Math.max(0, buffered.end(i) - time);
  }
  return 0;
}

/** What the server sends when the admin has not chosen (or the server is older): 20 s, which is 4 segments of 6 s. */
export const DEFAULT_LEAD_SECONDS = 20;

/** How much to have in front of the playhead before (re)starting, from what the server says (the admin's choice, 5 to 30 s). */
export const leadSeconds = (fromServer: unknown): number =>
  typeof fromServer === 'number' && Number.isFinite(fromServer) ? Math.min(30, Math.max(5, fromServer)) : DEFAULT_LEAD_SECONDS;

/** Whether playing can go on: the lead is there, or everything that is left of the video is (the end of a short video). */
export const hasEnough = (ahead: number, remainingSeconds: number, lead: number): boolean => ahead >= lead || ahead >= remainingSeconds - 0.3;
