import { SchemaFields, type Field } from '../SchemaFields';

const opt = (...values: string[]) => values.map((v) => ({ value: v, label: v }));

// The server does one thing with video settings: real-time transcoding (nothing is stored; a video is converted while it plays,
// see server/src/media/stream.js). So this page is that switch and the five settings the conversion reads, which are hidden
// while it is off. Immich's stored-transcode settings (codecs, containers, policy, hardware acceleration...) are not here: nothing reads them.
const realtimeOn = (c: Record<string, any>) => !!c.ffmpeg?.realtime?.enabled;

// A bigger picture needs more bits to look as good, so choosing a size also fills in a bitrate cap and a quality that suit it.
// Both stay editable. Every row uses the fastest preset (ultrafast), which a small server such as a Raspberry Pi needs, so the
// preset is not part of this. "original" keeps the size and only caps the bitrate. The 720 row is also the server's default
// (DEFAULT_ADMIN_CONFIG in server/src/core/system-config.js): change them together.
const SIZE_DEFAULTS: Record<string, { maxBitrate: string; crf: number }> = {
  '480': { maxBitrate: '1500k', crf: 28 },
  '720': { maxBitrate: '2500k', crf: 28 },
  '1080': { maxBitrate: '5000k', crf: 26 },
  '1440': { maxBitrate: '8000k', crf: 25 },
  '2160': { maxBitrate: '16000k', crf: 24 },
  original: { maxBitrate: '8000k', crf: 25 },
};

const fields: Field[] = [
  {
    path: 'ffmpeg.realtime.enabled',
    type: 'switch',
    label: 'Real-time transcoding',
    help: 'Play videos smaller in the web and Android apps. A video above the target resolution or the maximum bitrate is converted while it plays, using the settings below. Nothing is stored and the original is never changed; it costs CPU while someone watches. Other videos play as they are.',
  },
  {
    path: 'ffmpeg.targetResolution',
    type: 'select',
    label: 'Target resolution',
    help: 'A video whose shorter side is larger than this plays at this size. "original" keeps the size. Choosing a size also fills in a Maximum bitrate and Constant quality that suit it; you can change them afterwards.',
    options: opt('2160', '1440', '1080', '720', '480', 'original'),
    alsoSet: (size) => {
      const d = SIZE_DEFAULTS[size];
      return d ? { 'ffmpeg.maxBitrate': d.maxBitrate, 'ffmpeg.crf': d.crf } : {};
    },
    when: realtimeOn,
  },
  {
    path: 'ffmpeg.maxBitrate',
    type: 'text',
    label: 'Maximum bitrate',
    help: 'For example 2500k. A video above this is converted to stay under it. 0 means no limit.',
    when: realtimeOn,
  },
  {
    path: 'ffmpeg.crf',
    type: 'number',
    label: 'Constant quality (CRF)',
    help: 'Lower is better quality and bigger files. 23 is a good default.',
    min: 0,
    max: 51,
    when: realtimeOn,
  },
  {
    path: 'ffmpeg.preset',
    type: 'select',
    label: 'Preset',
    help: 'Faster presets use less CPU and make bigger files. Use ultrafast on a small server such as a Raspberry Pi.',
    options: opt('ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'),
    when: realtimeOn,
  },
  { path: 'ffmpeg.threads', type: 'number', label: 'Threads', help: '0 uses all cores.', min: 0, when: realtimeOn },
  {
    path: 'ffmpeg.realtime.bufferSeconds',
    type: 'select',
    numeric: true,
    label: 'Buffer before playing',
    help: 'How much of a converted video the web and Android players have ready before they start, and again after they ran dry. A small server converts a video only about as fast as it plays, so a longer buffer means one longer wait at the start but no stops later. Players pick the change up within a few minutes.',
    options: [5, 10, 15, 20, 25, 30].map((seconds) => ({ value: seconds, label: `${seconds} seconds` })),
    when: realtimeOn,
  },
];

export default function Ffmpeg() {
  return <SchemaFields fields={fields} />;
}
