import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AdminConfig } from '../../../../api/types';
import { SettingsContext } from '../SettingsContext';
import Ffmpeg from './Ffmpeg';

const draw = (realtime: boolean, set: (path: string, value: unknown) => void = () => {}, size = '480') => {
  const config = { ffmpeg: { realtime: { enabled: realtime, bufferSeconds: 20 }, targetResolution: size, maxBitrate: '2500k', crf: 23, preset: 'ultrafast', threads: 0 } } as unknown as AdminConfig;
  return render(
    <SettingsContext.Provider value={{ config, saved: config, defaults: config, set }}>
      <Ffmpeg />
    </SettingsContext.Provider>,
  );
};

describe('Video transcoding settings', () => {
  it('shows only the switch while real-time transcoding is off', () => {
    draw(false);
    expect(screen.getByText('Real-time transcoding')).toBeTruthy();
    for (const label of ['Target resolution', 'Maximum bitrate', 'Constant quality (CRF)', 'Preset', 'Threads', 'Buffer before playing']) expect(screen.queryByText(label)).toBeNull();
  });

  it('shows the switch, the five settings the conversion reads and the buffer of the players once it is on, and nothing else', () => {
    const { container } = draw(true);
    for (const label of ['Real-time transcoding', 'Target resolution', 'Maximum bitrate', 'Constant quality (CRF)', 'Preset', 'Threads', 'Buffer before playing']) expect(screen.getByText(label)).toBeTruthy();
    // the stored-transcode settings nothing reads are gone
    for (const label of ['Video codec', 'Accepted video codecs', 'Audio codec', 'Accepted containers', 'Transcoding policy', 'Tone-mapping', 'Hardware acceleration', 'Two-pass encoding', 'B-frames', 'Reference frames', 'Keyframe interval'])
      expect(screen.queryByText(label)).toBeNull();
    // one switch, one number-of-fields check: 7 controls in all
    expect(container.querySelectorAll('input, select, button[role="switch"]').length).toBe(7);
  });

  it('offers 5 to 30 seconds of buffer in steps of 5, 20 being the one that is chosen, and saves the choice as a number', () => {
    const set = vi.fn();
    draw(true, set);
    const select = screen.getByLabelText('Buffer before playing') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['5', '10', '15', '20', '25', '30']);
    expect([...select.options].map((o) => o.textContent)).toEqual(['5 seconds', '10 seconds', '15 seconds', '20 seconds', '25 seconds', '30 seconds']);
    expect(select.value).toBe('20');
    fireEvent.change(select, { target: { value: '10' } });
    expect(set.mock.calls).toEqual([['ffmpeg.realtime.bufferSeconds', 10]]);
  });

  it('fills in the bitrate and quality that suit the size that is chosen, and leaves the preset and threads alone', () => {
    const rows = { '480': ['1500k', 28], '720': ['2500k', 28], '1080': ['5000k', 26], '1440': ['8000k', 25], '2160': ['16000k', 24], original: ['8000k', 25] } as const;
    for (const [size, [maxBitrate, crf]] of Object.entries(rows)) {
      const set = vi.fn();
      const { unmount } = draw(true, set, size === '480' ? '720' : '480'); // starts on another size: choosing the same one is no change
      fireEvent.change(screen.getByLabelText('Target resolution'), { target: { value: size } });
      expect(set.mock.calls).toEqual([
        ['ffmpeg.targetResolution', size],
        ['ffmpeg.maxBitrate', maxBitrate],
        ['ffmpeg.crf', crf],
      ]);
      unmount();
    }
  });
});
