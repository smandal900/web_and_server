import { describe, expect, it } from 'vitest';
import type { Preferences } from '../../api/types';
import { DEFAULT_PREFERENCES } from '../../hooks/usePreferences';
import { userNavItems } from './navItems';

const links = (patch: Partial<Preferences>) => userNavItems({}, { ...DEFAULT_PREFERENCES, ...patch }).map((i) => i.to);

describe('sidebar links follow the Features settings', () => {
  it('shows People only when it is on AND its sidebar switch is on', () => {
    expect(links({})).not.toContain('/people');
    expect(links({ people: { enabled: true, sidebarWeb: true } })).toContain('/people');
    expect(links({ people: { enabled: false, sidebarWeb: true } })).not.toContain('/people');
  });

  it('shows Shared links only when it is on AND its sidebar switch is on', () => {
    expect(links({})).not.toContain('/shared-links');
    expect(links({ sharedLinks: { enabled: true, sidebarWeb: true } })).toContain('/shared-links');
    expect(links({ sharedLinks: { enabled: false, sidebarWeb: true } })).not.toContain('/shared-links');
  });
});
