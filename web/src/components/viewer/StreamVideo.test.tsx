import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamVideo } from './StreamVideo';

type Features = { isPending: boolean; data?: { realtimeTranscoding: boolean; realtimeBufferSeconds?: number } };
const features = vi.hoisted(() => ({ current: { isPending: false, data: { realtimeTranscoding: true } } as Features }));
vi.mock('../../hooks/useServer', () => ({ useFeatures: () => features.current }));

// hls.js is replaced by a recorder: `supported` is what Hls.isSupported() says (false: a browser that has no MediaSource)
type HlsHandler = (event: string, data: { fatal: boolean; type: string }) => void;
const hls = vi.hoisted(() => ({ supported: false, made: [] as Array<{ loaded: string; attached: unknown; recovered: number; destroyed: boolean; handlers: Record<string, HlsHandler> }> }));
vi.mock('hls.js', () => ({
  default: class {
    static isSupported = () => hls.supported;
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' };
    loaded = '';
    attached: unknown = null;
    recovered = 0;
    destroyed = false;
    handlers: Record<string, HlsHandler> = {};
    constructor() {
      hls.made.push(this);
    }
    on(event: string, handler: HlsHandler) {
      this.handlers[event] = handler;
    }
    loadSource(url: string) {
      this.loaded = url;
    }
    attachMedia(video: unknown) {
      this.attached = video;
    }
    recoverMediaError() {
      this.recovered++;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

const NATIVE_HLS = 'application/vnd.apple.mpegurl';
const nativeHls = (yes: boolean) =>
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) => (yes && type === NATIVE_HLS ? 'maybe' : ''));
const video = (container: HTMLElement) => container.querySelector('video')!;

beforeEach(() => {
  hls.supported = false;
  hls.made.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  features.current = { isPending: false, data: { realtimeTranscoding: true } };
});

describe('StreamVideo', () => {
  it('does not start the original while it does not yet know whether a smaller version is offered', () => {
    features.current = { isPending: true };
    nativeHls(true);
    const { container } = render(<StreamVideo id="a1" />);
    expect(video(container).hasAttribute('src')).toBe(false);
  });

  it('plays the original when real-time transcoding is off', () => {
    features.current = { isPending: false, data: { realtimeTranscoding: false } };
    nativeHls(true);
    const { container } = render(<StreamVideo id="a1" />);
    expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/playback$/);
  });

  it('plays the HLS playlist itself where the browser has native HLS and no MediaSource, and keeps the share key', () => {
    nativeHls(true);
    const { container } = render(<StreamVideo id="a1" shareKey="k1" />);
    expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/stream\/index\.m3u8\?key=k1$/);
  });

  it('goes back to the original when the stream fails (the server answers 404 for a video that is already small)', () => {
    nativeHls(true);
    const onError = vi.fn();
    const { container } = render(<StreamVideo id="a1" onError={onError} />);
    fireEvent.error(video(container));
    expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/playback$/);
    expect(onError).not.toHaveBeenCalled(); // the stream failing is not an error of the video
  });

  it('reports an error of the original itself', () => {
    features.current = { isPending: false, data: { realtimeTranscoding: false } };
    nativeHls(true);
    const onError = vi.fn();
    const { container } = render(<StreamVideo id="a1" onError={onError} />);
    fireEvent.error(video(container));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('uses the original when the browser can play neither native HLS nor hls.js', async () => {
    nativeHls(false);
    const { container } = render(<StreamVideo id="a1" />);
    await vi.waitFor(() => expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/playback$/));
  });
});

describe('StreamVideo with MediaSource (Chrome, Firefox, desktop Safari)', () => {
  beforeEach(() => {
    vi.stubGlobal('MediaSource', class {});
    hls.supported = true;
  });

  it('uses hls.js even though the browser could play HLS itself (Chrome refuses the segments of this server)', async () => {
    nativeHls(true);
    const { container } = render(<StreamVideo id="a1" shareKey="k1" />);
    await vi.waitFor(() => expect(hls.made).toHaveLength(1));
    expect(hls.made[0].loaded).toMatch(/\/assets\/a1\/video\/stream\/index\.m3u8\?key=k1$/);
    expect(hls.made[0].attached).toBe(video(container));
    expect(video(container).hasAttribute('src')).toBe(false); // hls.js sets the source itself
  });

  it('tries a media error once more before it gives the stream up', async () => {
    nativeHls(true);
    const { container } = render(<StreamVideo id="a1" />);
    await vi.waitFor(() => expect(hls.made).toHaveLength(1));
    const fail = hls.made[0].handlers.hlsError;
    act(() => fail('hlsError', { fatal: true, type: 'mediaError' }));
    expect(hls.made[0].recovered).toBe(1);
    expect(video(container).hasAttribute('src')).toBe(false); // still streaming
    act(() => fail('hlsError', { fatal: true, type: 'mediaError' }));
    expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/playback$/);
    expect(hls.made[0].destroyed).toBe(true);
  });

  it('goes back to the original at once on a fatal network error (the 404 of a small video), and ignores one that is not fatal', async () => {
    const { container } = render(<StreamVideo id="a1" />);
    await vi.waitFor(() => expect(hls.made).toHaveLength(1));
    const fail = hls.made[0].handlers.hlsError;
    act(() => fail('hlsError', { fatal: false, type: 'networkError' }));
    expect(video(container).hasAttribute('src')).toBe(false);
    act(() => fail('hlsError', { fatal: true, type: 'networkError' }));
    expect(video(container).getAttribute('src')).toMatch(/\/assets\/a1\/video\/playback$/);
    expect(hls.made[0].recovered).toBe(0);
  });
});

describe('StreamVideo waiting for a buffer', () => {
  const range = (end: number) => ({ length: end > 0 ? 1 : 0, start: () => 0, end: () => end });
  let buffered = range(0);
  const pause = vi.fn();
  const play = vi.fn(() => Promise.resolve());

  /** A stand-in for what the browser knows about the playing video. */
  const withVideo = (el: HTMLVideoElement, state: { time?: number; duration?: number; paused?: boolean } = {}) => {
    Object.defineProperty(el, 'buffered', { get: () => buffered, configurable: true });
    Object.defineProperty(el, 'currentTime', { get: () => state.time ?? 0, configurable: true });
    Object.defineProperty(el, 'duration', { get: () => state.duration ?? 66, configurable: true });
    Object.defineProperty(el, 'paused', { get: () => state.paused ?? false, configurable: true });
  };

  beforeEach(() => {
    vi.stubGlobal('MediaSource', class {});
    hls.supported = true;
    buffered = range(0);
    pause.mockClear();
    play.mockClear();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  });

  it('holds the start back until 20 s are ready, then goes on', async () => {
    const onRebuffering = vi.fn();
    const { container } = render(<StreamVideo id="a1" onRebuffering={onRebuffering} />);
    withVideo(video(container));
    buffered = range(18); // three segments: not enough yet
    fireEvent.play(video(container));
    expect(onRebuffering).toHaveBeenLastCalledWith(true);
    expect(pause).toHaveBeenCalledTimes(1);

    buffered = range(24); // four segments
    await vi.waitFor(() => expect(onRebuffering).toHaveBeenLastCalledWith(false), { timeout: 2000 });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('does not hold a video that has what it needs', () => {
    const onRebuffering = vi.fn();
    const { container } = render(<StreamVideo id="a1" onRebuffering={onRebuffering} />);
    withVideo(video(container));
    buffered = range(20);
    fireEvent.play(video(container));
    expect(onRebuffering).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it('holds again when playing runs dry, but not for a pause by the viewer', () => {
    const onRebuffering = vi.fn();
    const { container } = render(<StreamVideo id="a1" onRebuffering={onRebuffering} />);
    withVideo(video(container), { time: 12, paused: true });
    fireEvent.waiting(video(container)); // paused by the viewer: nothing to do
    expect(onRebuffering).not.toHaveBeenCalled();

    withVideo(video(container), { time: 12, paused: false });
    buffered = range(12.2); // 0.2 s left in front of the playhead
    fireEvent.waiting(video(container));
    expect(onRebuffering).toHaveBeenLastCalledWith(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('goes on at the end of a short video as soon as all of it is there', () => {
    const onRebuffering = vi.fn();
    const { container } = render(<StreamVideo id="a1" onRebuffering={onRebuffering} />);
    withVideo(video(container), { duration: 5 });
    buffered = range(5); // everything: the video is only 5 s long
    fireEvent.play(video(container));
    expect(onRebuffering).not.toHaveBeenCalled();
  });

  it('waits for as many seconds as the admin chose (5 to 30), 20 when the server does not say', () => {
    for (const [chosen, enough, short] of [[5, 6, 4], [10, 12, 9], [30, 31, 29], [undefined, 21, 19]] as const) {
      features.current = { isPending: false, data: { realtimeTranscoding: true, realtimeBufferSeconds: chosen } };
      const onRebuffering = vi.fn();
      const { container, unmount } = render(<StreamVideo id="a1" onRebuffering={onRebuffering} />);
      withVideo(video(container), { duration: 120 });
      buffered = range(enough);
      fireEvent.play(video(container));
      expect(onRebuffering, `${chosen ?? 'default'} s: ${enough} s is enough`).not.toHaveBeenCalled();
      buffered = range(short);
      fireEvent.waiting(video(container));
      expect(onRebuffering, `${chosen ?? 'default'} s: ${short} s is not enough`).toHaveBeenLastCalledWith(true);
      unmount();
    }
  });

  it('does nothing when the owner did not ask for it, or while the original plays', () => {
    const { container } = render(<StreamVideo id="a1" />);
    withVideo(video(container));
    fireEvent.play(video(container));
    expect(pause).not.toHaveBeenCalled();

    features.current = { isPending: false, data: { realtimeTranscoding: false } };
    const onRebuffering = vi.fn();
    const original = render(<StreamVideo id="a2" onRebuffering={onRebuffering} />);
    withVideo(video(original.container));
    fireEvent.play(video(original.container));
    expect(onRebuffering).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });
});
