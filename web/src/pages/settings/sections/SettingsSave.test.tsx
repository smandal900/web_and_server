import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../../state/ToastProvider';
import AppSettings from './AppSettings';
import Download from './Download';
import Features from './Features';

const mocks = vi.hoisted(() => ({ update: vi.fn(async () => undefined), setChoice: vi.fn(), setLanguage: vi.fn() }));

// The saved preferences are the defaults; `update` is what would store a change.
vi.mock('../../../hooks/usePreferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/usePreferences')>();
  return { ...actual, usePreferences: () => ({ preferences: actual.DEFAULT_PREFERENCES, update: mocks.update, isLoading: false }) };
});
vi.mock('../../../state/ThemeProvider', () => ({ useTheme: () => ({ choice: 'system', setChoice: mocks.setChoice }) }));
vi.mock('../../../state/I18nProvider', () => ({ useLanguage: () => ({ language: 'en', setLanguage: mocks.setLanguage }) }));

const wrap = (ui: ReactNode) =>
  render(
    <MemoryRouter>
      <ToastProvider>{ui}</ToastProvider>
    </MemoryRouter>,
  );
const saveButton = () => screen.getByRole('button', { name: 'Save' });

beforeEach(() => vi.clearAllMocks());

describe('user settings are stored only when Save is pressed', () => {
  it('changing a switch stores nothing; Save then stores just the changed group', async () => {
    wrap(<Features />);
    expect(saveButton()).toBeDisabled(); // nothing changed yet

    fireEvent.click(screen.getByRole('switch', { name: 'Memories' }));
    expect(mocks.update).not.toHaveBeenCalled(); // the old behaviour stored it right here
    expect(saveButton()).toBeEnabled();
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update).toHaveBeenCalledWith({ memories: { enabled: false, duration: 5 } }); // not people, folders...
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
  });

  it('several changes are stored together, in one Save', async () => {
    wrap(<Features />);
    fireEvent.click(screen.getByRole('switch', { name: 'Memories' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Folders' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Cast to Chromecast' }));
    expect(mocks.update).not.toHaveBeenCalled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update).toHaveBeenCalledWith({ memories: { enabled: false, duration: 5 }, folders: { enabled: true, sidebarWeb: false }, cast: { gCastEnabled: true } });
  });

  it('changing a value back to the saved one makes the section clean again', () => {
    wrap(<Features />);
    const memories = screen.getByRole('switch', { name: 'Memories' });
    fireEvent.click(memories);
    expect(saveButton()).toBeEnabled();
    fireEvent.click(memories);
    expect(saveButton()).toBeDisabled();
  });

  it('Discard drops the edits and stores nothing', () => {
    wrap(<Features />);
    fireEvent.click(screen.getByRole('switch', { name: 'Folders' }));
    expect(screen.getByRole('switch', { name: 'Folders' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('switch', { name: 'Folders' })).not.toBeChecked();
    expect(saveButton()).toBeDisabled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('Download: a typed archive size is a draft until Save', async () => {
    wrap(<Download />);
    fireEvent.change(screen.getByLabelText('Archive size (GiB)'), { target: { value: '2' } });
    expect(mocks.update).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ download: { archiveSize: 2 * 1024 ** 3, includeEmbeddedVideos: false } }));
  });

  it('theme and language are applied on Save, not when picked', async () => {
    wrap(<AppSettings />);
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de' } });
    expect(mocks.setChoice).not.toHaveBeenCalled();
    expect(mocks.setLanguage).not.toHaveBeenCalled();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.setChoice).toHaveBeenCalledWith('dark'));
    expect(mocks.setLanguage).toHaveBeenCalledWith('de');
    expect(mocks.update).not.toHaveBeenCalled(); // no preference changed, only the two device settings
  });

  it('Discard on App settings puts the theme back', () => {
    wrap(<AppSettings />);
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect((screen.getByLabelText('Theme') as HTMLSelectElement).value).toBe('system');
    expect(mocks.setChoice).not.toHaveBeenCalled();
  });
});
