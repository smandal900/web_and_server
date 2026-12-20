import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MEDIA_TYPE, MediaFilterChips } from './MediaFilterChips';

describe('MediaFilterChips', () => {
  it('shows All, Photos and Videos with the chosen one pressed', () => {
    render(<MediaFilterChips value="photos" onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Photos' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Videos' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Documents' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('puts Documents after Videos', () => {
    render(<MediaFilterChips value="all" onChange={() => {}} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Photos', 'Videos', 'Documents']);
  });

  it('reports the clicked chip', () => {
    const onChange = vi.fn();
    render(<MediaFilterChips value="all" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Videos' }));
    expect(onChange).toHaveBeenCalledWith('videos');
    fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
    expect(onChange).toHaveBeenCalledWith('photos');
  });

  it('asks the server for no type under All, IMAGE under Photos and VIDEO under Videos', () => {
    expect(MEDIA_TYPE.all).toBeUndefined();
    expect(MEDIA_TYPE.photos).toBe('IMAGE');
    expect(MEDIA_TYPE.videos).toBe('VIDEO');
    expect(MEDIA_TYPE.documents).toBe('DOCUMENT');
  });
});
