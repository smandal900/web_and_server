import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamVideo } from './StreamVideo';

const features = vi.hoisted(() => ({ current: { isPending: false, data: { realtimeTranscoding: true } } as { isPending: boolean; data?: { realtimeTranscoding: boolean } } }));
vi.mock('../../hooks/useServer', () => ({ useFeatures: () => features.current }));
// a browser that has no MediaSource: hls.js cannot play, so the original is used
vi.mock('hls.js', () => ({ default: class { static isSupported = () => false; static Events = {} } }));

const NATIVE_HLS = 'application/vnd.apple.mpegurl';
const nativeHls = (yes: boolean) =>
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) => (yes && type === NATIVE_HLS ? 'maybe' : ''));
const video = (container: HTMLElement) => container.querySelector('video')!;

afterEach(() => {
  vi.restoreAllMocks();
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

  it('plays the HLS playlist where the browser can, and keeps the share key', () => {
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
