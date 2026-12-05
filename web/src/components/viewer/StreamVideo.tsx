import { useEffect, useRef, useState, type VideoHTMLAttributes } from 'react';
import { streamUrl, videoUrl } from '../../api/assets';
import { useFeatures } from '../../hooks/useServer';

type StreamVideoProps = Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> & {
  id: string;
  /** A shared-link key: public pages send it so no login is needed. */
  shareKey?: string;
};

/**
 * The <video> of an asset. When the admin turned on real-time transcoding (System settings > FFmpeg), a video that is larger
 * than the admin's limits plays through the server's HLS playlist: smaller, and made while it plays (nothing is stored).
 * Every other video, and any video whose stream does not work, plays the original file as before.
 * Use `key={id}` where the video can change, so each video starts again from the beginning.
 */
export function StreamVideo({ id, shareKey, onError, ...props }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const features = useFeatures();
  const [failed, setFailed] = useState(false); // the server plays this video as it is, or its stream does not work
  const streaming = features.data?.realtimeTranscoding === true && !failed;
  const waiting = features.isPending; // do not start the (large) original before we know whether a smaller one is offered
  // Safari (and newer Chrome) play HLS themselves; every other browser needs hls.js
  const [native] = useState(() => document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '');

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
      const hls = new Hls({ backBufferLength: 30 });
      player = hls;
      hls.on(Hls.Events.ERROR, (_event, data) => data.fatal && setFailed(true)); // includes the server's 404: "play it as it is"
      hls.loadSource(url);
      hls.attachMedia(video);
    });
    return () => {
      stopped = true;
      player?.destroy();
    };
  }, [id, shareKey, streaming, native]);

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
