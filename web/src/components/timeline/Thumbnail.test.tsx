import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Thumbnail } from './Thumbnail';
import { SelectionContext, type SelectionApi } from './selection';
import type { GridAsset } from './gridAsset';

const asset: GridAsset = {
  id: 'a1',
  ratio: 1,
  thumbhash: null,
  isVideo: false,
  duration: null,
  isFavorite: false,
  isArchived: false,
  isTrashed: false,
  isLocked: false,
  isLivePhoto: false,
  isPanorama: false,
  stackCount: 0,
};

function renderWith(selectedIds: string[]) {
  const selected = new Set(selectedIds);
  const api: SelectionApi = { selected, active: selected.size > 0, alwaysSelect: false, has: (id) => selected.has(id), toggle: vi.fn(), setMany: vi.fn(), clear: vi.fn() };
  render(
    <SelectionContext.Provider value={api}>
      <Thumbnail asset={asset} width={100} height={100} onOpen={() => {}} />
    </SelectionContext.Provider>,
  );
}

describe('Thumbnail check mark', () => {
  it('is drawn in the primary colour when selected, so the tick shows on its white circle', () => {
    renderWith(['a1']);
    const button = screen.getByRole('button', { name: 'Unselect' });
    // Both colour classes together let the stylesheet order pick one, and white-on-white hid the tick.
    expect(button).toHaveClass('text-primary');
    expect(button).not.toHaveClass('text-white');
  });

  it('is white when not selected', () => {
    renderWith(['other']);
    const button = screen.getByRole('button', { name: 'Select' });
    expect(button).toHaveClass('text-white');
    expect(button).not.toHaveClass('text-primary');
  });
});
