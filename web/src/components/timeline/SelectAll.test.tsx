import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Asset } from '../../api/types';
import { AssetListView } from './AssetListView';
import { useSelectionContext } from './selection';

// The bar's action buttons need the server; this test is about the Select all button only.
vi.mock('../../hooks/useAssetActions', () => ({ useAssetActions: () => ({ actions: {}, dialogs: null }) }));
// The bar hides actions of features that are turned off; the real hook needs a signed-in user.
vi.mock('../../hooks/usePreferences', async () => {
  const { DEFAULT_PREFERENCES } = await vi.importActual<typeof import('../../hooks/usePreferences')>('../../hooks/usePreferences');
  return { usePreferences: () => ({ preferences: DEFAULT_PREFERENCES }) };
});
// A stand-in grid: one button per picture that selects it, like a thumbnail click does.
vi.mock('./AssetGrid', () => ({
  AssetGrid: ({ assets }: { assets: Array<{ id: string }> }) => {
    const selection = useSelectionContext();
    return (
      <div>
        {assets.map((a) => (
          <button key={a.id} onClick={() => selection?.toggle(a.id)}>{`pick ${a.id}`}</button>
        ))}
      </div>
    );
  },
}));

const assets = ['a1', 'a2', 'a3'].map((id) => ({ id, type: 'IMAGE', width: 100, height: 100, version: null }) as unknown as Asset);

function setup() {
  render(
    <MemoryRouter>
      <AssetListView assets={assets} base="/search" />
    </MemoryRouter>,
  );
}

describe('Select all button', () => {
  it('selects everything, then unselects everything when pressed again', () => {
    setup();
    fireEvent.click(screen.getByText('pick a1'));
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    const selectAll = screen.getByRole('button', { name: 'Select all' });
    expect(selectAll).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(selectAll);
    expect(screen.getByText('3 selected')).toBeInTheDocument();

    const unselectAll = screen.getByRole('button', { name: 'Unselect all' });
    expect(unselectAll).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(unselectAll);
    // nothing selected: the bar is gone
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(screen.queryByRole('button', { name: /select all/i })).toBeNull();
  });

  it('offers "Select all" again as soon as one picture is unselected', () => {
    setup();
    fireEvent.click(screen.getByText('pick a1'));
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Unselect all' })).toBeInTheDocument();

    fireEvent.click(screen.getByText('pick a2')); // unselect one
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select all' })).toHaveAttribute('aria-pressed', 'false');
  });
});
