import { useEffect, useRef, useState, type VideoHTMLAttributes } from 'react';
import { streamUrl, videoUrl } from '../../api/assets';
import { useFeatures } from '../../hooks/useServer';
import { hasEnough, leadSeconds, secondsAhead } from '../../lib/buffering';

type StreamVideoProps = Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> & {
  id: string;
  /** A shared-link key: public pages send it so no login is needed. */
  shareKey?: string;
  /**
   * Giving this turns on "wait for a buffer": a converted video is held back until a few seconds are ready, at the start and
   * whenever it runs dry, instead of stopping at the end of every segment. It is called with true while it waits (show a
   * spinner) and with false when playing goes on.
   */
  onRebuffering?: (rebuffering: boolean) => void;
};

/**
 * The <video> of an asset. When the admin turned on real-time transcoding (System settings > FFmpeg), a video that is larger
 * than the admin's limits plays through the server's HLS playlist: smaller, and made while it plays (nothing is stored).
 * Every other video, and any video whose stream does not work, plays the original file as before.
 * Use `key={id}` where the video can change, so each video starts again from the beginning.
 */
export function StreamVideo({ id, shareKey, onError, onRebuffering, ...props }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const features = useFeatures();
  const [failed, setFailed] = useState(false); // the server plays this video as it is, or its stream does not work
  const streaming = features.data?.realtimeTranscoding === true && !failed;
  const waiting = features.isPending; // do not start the (large) original before we know whether a smaller one is offered
  // hls.js wherever the browser has MediaSource; the browser's own HLS player only where it has none (iPhone). Chrome and Safari
  // can play HLS themselves, but Chrome's player refuses the segments of this server: each one is its own ffmpeg run, so the time
  // stamps at the joins overlap by a few milliseconds ("Parsed buffers not in DTS sequence"), the stream failed and the page
  // went back to the big original. hls.js lines the segments up itself, as the Android player does.
  const [native] = useState(() => typeof MediaSource === 'undefined' && document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '');
  const smooth = !!onRebuffering;
  const rebuffering = useRef(onRebuffering);
  rebuffering.current = onRebuffering;
  const lead = useRef(leadSeconds(features.data?.realtimeBufferSeconds)); // the admin's choice, read when a check is made
  lead.current = leadSeconds(features.data?.realtimeBufferSeconds);

  useEffect(() => {
    const video = ref.current;
    if (!video || !streaming) return;
    if (native) {
      // React drops an error that fires before it has mounted the element, which a 404 from the server can do (the src is
      // already set when the element is created). So look at the element itself: it may have failed already, or will.
      const fail = () => setFailed(true);
      if (video.error) fail();
      video.addEventListener('error', fail);
      return () => video.removeEventListener('error', fail);
    }
    const url = streamUrl(id, shareKey);
    let stopped = false;
    let player: { destroy(): void } | undefined;
    void import('hls.js').then(({ default: Hls }) => {
      if (stopped) return;
      if (!Hls.isSupported()) return setFailed(true);
      const hls = new Hls({ backBufferLength: 30, maxBufferLength: 40 });
      player = hls;
      let recovered = false;
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        // a media error is often a hiccup in the buffer: one new try before giving up and playing the (big) original
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
          recovered = true;
          hls.recoverMediaError();
          return;
        }
        setFailed(true); // includes the server's 404: "play it as it is"
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    });
    return () => {
      stopped = true;
      player?.destroy();
    };
  }, [id, shareKey, streaming, native]);

  // Wait for a buffer (see lib/buffering.ts). Only for a stream that hls.js plays: the original is a file the browser loads itself.
  useEffect(() => {
    const video = ref.current;
    if (!video || !streaming || native || !smooth) return;
    let holding = false;
    const remaining = () => (Number.isFinite(video.duration) ? video.duration - video.currentTime : Infinity);
    const enough = () => hasEnough(secondsAhead(video.buffered, video.currentTime), remaining(), lead.current);
    const setHolding = (on: boolean) => {
      if (holding === on) return;
      holding = on;
      rebuffering.current?.(on);
    };
    // playing was asked for (autoplay, the play button) or ran dry: wait until there is enough in front of the playhead
    const check = () => {
      if (holding || video.seeking || video.ended || enough()) return;
      setHolding(true);
      video.pause();
    };
    const onWaiting = () => !video.paused && check();
    const onPlay = () => {
      if (holding) setHolding(false); // the viewer pressed play themself: they want it now (it holds again if it runs dry)
      else check();
    };
    // ...and let it go on once there is
    const timer = setInterval(() => {
      if (!holding || !enough()) return;
      setHolding(false);
      void video.play()?.catch(() => undefined);
    }, 250);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('play', onPlay);
    return () => {
      clearInterval(timer);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('play', onPlay);
      setHolding(false);
    };
  }, [id, shareKey, streaming, native, smooth]);

  // hls.js sets its own source when it attaches; in every other case React owns `src`
  const src = streaming ? (native ? streamUrl(id, shareKey) : undefined) : waiting ? undefined : videoUrl(id, shareKey);
  return (
    <video
      {...props}
      ref={ref}
      src={src}
      onError={(e) => (streaming ? setFailed(true) : onError?.(e))}
    />
  );
}
