import { useState } from 'react';
import { thumbnailUrl, originalUrl } from '../../api/assets';
import type { Asset } from '../../api/types';
import { Spinner } from '../ui/Spinner';
import { StreamVideo } from './StreamVideo';

interface VideoViewProps {
  asset: Asset;
  shareKey?: string;
  autoPlay?: boolean;
  /** The video played to its end, or cannot be played at all (so a slideshow must not wait for it). */
  onEnded?: () => void;
  /** Playback (re)started, so the video is no longer at its end. */
  onPlay?: () => void;
}

/** Plays the video with the browser's own controls (the server supports seeking). Shows a spinner while it waits for data. */
export function VideoView({ asset, shareKey, autoPlay = true, onEnded, onPlay }: VideoViewProps) {
  const [failed, setFailed] = useState(false);
  // from the start of an autoplaying video until it can play, and again whenever playback stalls to load more
  const [buffering, setBuffering] = useState(autoPlay);
  // a converted video is held back until a few seconds are ready (StreamVideo): the spinner stays on for that
  const [rebuffering, setRebuffering] = useState(false);
  if (failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-white/80">
        <p>Your browser cannot play this video format.</p>
        <a className="rounded-full bg-white/15 px-5 py-2 hover:bg-white/25" href={originalUrl(asset.id, shareKey)} download>
          Download the original
        </a>
      </div>
    );
  }
  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <StreamVideo
        key={asset.id}
        id={asset.id}
        shareKey={shareKey}
        poster={thumbnailUrl(asset.id, 'preview', shareKey)}
        controls
        autoPlay={autoPlay}
        playsInline
        onRebuffering={setRebuffering}
        onWaiting={() => setBuffering(true)}
        onCanPlay={() => setBuffering(false)}
        onPlaying={() => setBuffering(false)}
        onPause={() => setBuffering(false)}
        onPlay={onPlay}
        onEnded={() => {
          setBuffering(false);
          onEnded?.();
        }}
        onError={() => {
          setBuffering(false);
          setFailed(true);
          onEnded?.();
        }}
        className="max-h-full max-w-full"
      />
      {(buffering || rebuffering) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {/* `!` so it wins over the spinner's own primary colour: that blue is hard to see on a video */}
          <Spinner size={48} className="text-white!" />
        </div>
      )}
    </div>
  );
}
