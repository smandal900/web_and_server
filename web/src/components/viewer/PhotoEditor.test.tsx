import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditAction } from '../../api/assets';
import type { Asset } from '../../api/types';
import { ToastProvider } from '../../state/ToastProvider';
import PhotoEditor from './PhotoEditor';

const mocks = vi.hoisted(() => ({ getEdits: vi.fn(), saveEdits: vi.fn(async () => undefined), removeEdits: vi.fn(async () => undefined) }));
vi.mock('../../api/assets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/assets')>()),
  getEdits: mocks.getEdits,
  saveEdits: mocks.saveEdits,
  removeEdits: mocks.removeEdits,
}));

// jsdom has no ResizeObserver, which the editor uses to fit the picture to its area
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const photo = { id: 'p1', width: 4000, height: 3000, isEdited: false } as unknown as Asset;
const editsOf = (url: string): EditAction[] => JSON.parse(new URL(url, 'http://server').searchParams.get('edits') ?? 'null');
const picture = () => document.querySelector('img') as HTMLImageElement;

async function open(asset: Asset = photo, existing: EditAction[] = []) {
  mocks.getEdits.mockResolvedValue({ assetId: asset.id, edits: existing });
  const onSaved = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <PhotoEditor asset={asset} onClose={() => {}} onSaved={onSaved} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Auto enhance' }); // the editor is there once the edits of the photo are known
  return { onSaved };
}
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const enhanceButton = () => screen.getByRole('button', { name: 'Auto enhance' });

beforeEach(() => vi.clearAllMocks());

describe('auto enhance in the photo editor', () => {
  it('shows the server-rendered enhanced picture with an intensity slider, and saves it as an enhance edit', async () => {
    const { onSaved } = await open();
    expect(saveButton()).toBeDisabled(); // nothing chosen yet
    expect(screen.queryByRole('slider')).toBeNull();
    expect(picture().getAttribute('src')).toContain('/thumbnail'); // an unedited photo shows its stored preview

    fireEvent.click(enhanceButton());
    expect(screen.getByRole('slider')).toHaveValue('100');
    expect(editsOf(picture().src)).toEqual([{ action: 'enhance', parameters: { strength: 1 } }]);
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.saveEdits).toHaveBeenCalledWith('p1', [{ action: 'enhance', parameters: { strength: 1 } }]));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mocks.removeEdits).not.toHaveBeenCalled();
  });

  it('follows the slider after a pause, and saves the value it shows', async () => {
    await open();
    fireEvent.click(enhanceButton());
    fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } });
    expect(screen.getByText('40%')).toBeInTheDocument();
    await waitFor(() => expect(editsOf(picture().src)).toEqual([{ action: 'enhance', parameters: { strength: 0.4 } }]));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.saveEdits).toHaveBeenCalledWith('p1', [{ action: 'enhance', parameters: { strength: 0.4 } }]));
  });

  it('shows the original while Hold to compare is pressed', async () => {
    await open();
    fireEvent.click(enhanceButton());
    expect(editsOf(picture().src)).toHaveLength(1);
    const hold = screen.getByRole('button', { name: 'Hold to compare' });
    fireEvent.pointerDown(hold);
    expect(picture().getAttribute('src')).toContain('/thumbnail');
    fireEvent.pointerUp(hold);
    expect(editsOf(picture().src)).toHaveLength(1);
  });

  it('starts from the edits the photo has, so saving keeps them', async () => {
    const crop: EditAction = { action: 'crop', parameters: { x: 400, y: 300, width: 2000, height: 1500 } };
    await open({ ...photo, isEdited: true } as Asset, [crop, { action: 'rotate', parameters: { angle: 90 } }, { action: 'enhance', parameters: { strength: 0.6 } }]);
    expect(screen.getByRole('slider')).toHaveValue('60');
    expect(saveButton()).toBeDisabled(); // as it was opened, nothing changed

    fireEvent.change(screen.getByRole('slider'), { target: { value: '80' } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(mocks.saveEdits).toHaveBeenCalledWith('p1', [crop, { action: 'rotate', parameters: { angle: 90 } }, { action: 'enhance', parameters: { strength: 0.8 } }]),
    );
  });

  it('shows an edited photo from its original, not from its stored (cropped) preview', async () => {
    await open({ ...photo, isEdited: true } as Asset, [{ action: 'rotate', parameters: { angle: 90 } }]);
    expect(picture().src).toContain('/edits/preview');
    expect(editsOf(picture().src)).toEqual([]);
  });

  it('switching the only edit off and saving removes the edits', async () => {
    await open({ ...photo, isEdited: true } as Asset, [{ action: 'enhance', parameters: { strength: 1 } }]);
    fireEvent.click(enhanceButton());
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.removeEdits).toHaveBeenCalledWith('p1'));
    expect(mocks.saveEdits).not.toHaveBeenCalled();
  });
});
