import { useState } from 'react';
import { Link } from 'react-router';
import { mdiImageAlbum, mdiLinkVariant, mdiShareVariantOutline } from '@mdi/js';
import { useQuery } from '@tanstack/react-query';
import { listUsers } from '../../api/core';
import { addPartner, getAlbums, getPartners, removePartner, updatePartner } from '../../api/library';
import { AlbumCard } from '../../components/albums/AlbumCard';
import { Button } from '../../components/ui/Button';
import { Switch } from '../../components/ui/Fields';
import { Icon } from '../../components/ui/Icon';
import { Avatar, Card, EmptyState } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { usePreferences } from '../../hooks/usePreferences';
import { useRun } from '../../hooks/useRun';
import { t } from '../../i18n';
import { useAuth } from '../../state/AuthProvider';

/** Everything about sharing in one place: partners, shared albums, and a link to the shared-links list. */
export default function Sharing() {
  const { user } = useAuth();
  const { preferences } = usePreferences();
  const run = useRun();
  const sharedBy = useQuery({ queryKey: ['partners', 'shared-by'], queryFn: () => getPartners('shared-by'), retry: false });
  const sharedWith = useQuery({ queryKey: ['partners', 'shared-with'], queryFn: () => getPartners('shared-with'), retry: false });
  const albums = useQuery({ queryKey: ['albums'], queryFn: () => getAlbums(), retry: false });
  // everyone on the server, like the phone app: a partner is any other user, not only someone in the caller's own cluster group
  const everyone = useQuery({ queryKey: ['users'], queryFn: listUsers, retry: false });
  const [busy, setBusy] = useState<string | null>(null); // the person whose switch is being changed

  const mine = sharedBy.data ?? []; // partners I share my library with
  const theirs = sharedWith.data ?? []; // partners who share theirs with me
  const sharedAlbums = (albums.data ?? []).filter((a) => a.shared);
  const others = (everyone.data ?? []).filter((u) => u.id !== user?.id).sort((a, b) => a.name.localeCompare(b.name));
  const refresh = [['partners', 'shared-by'], ['partners', 'shared-with']];

  /** Switch on = share my library with this person, off = stop sharing. */
  const toggle = async (id: string, on: boolean) => {
    setBusy(id);
    try {
      await run(() => (on ? addPartner(id) : removePartner(id)), { invalidate: refresh });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Sharing')}>
        {preferences.sharedLinks.enabled && (
          <Link to="/sharing/sharedlinks">
            <Button variant="ghost" icon={mdiLinkVariant}>
              <span className="max-md:hidden">{t('Shared links')}</span>
            </Button>
          </Link>
        )}
      </PageHeader>
      <PageBody>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={t('Partners')}>
            <p className="mb-3 text-sm text-muted">{t('A partner can see your whole library. You can see theirs when they share it with you.')}</p>
            <h4 className="mb-1 text-xs font-semibold text-primary uppercase">{t('You share with')}</h4>
            {others.length === 0 && <p className="mb-3 text-sm text-muted">{t('There is nobody else to share with.')}</p>}
            <ul className="mb-4 divide-y divide-line">
              {others.map((u) => (
                <li key={u.id} className="flex items-center gap-3 py-2">
                  <Avatar user={u} size={36} />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {u.name}
                    <span className="block truncate text-xs text-muted">{u.email}</span>
                  </span>
                  <Switch label={t('Share my library')} checked={mine.some((p) => p.id === u.id)} disabled={busy === u.id} onChange={(on) => toggle(u.id, on)} />
                </li>
              ))}
            </ul>
            <h4 className="mb-1 text-xs font-semibold text-primary uppercase">{t('Shared with you')}</h4>
            {theirs.length === 0 && <p className="text-sm text-muted">{t('Nobody yet.')}</p>}
            <ul className="divide-y divide-line">
              {theirs.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-2">
                  <Avatar user={p} size={36} />
                  <Link to={`/partners/${p.id}`} className="min-w-0 flex-1 truncate text-sm hover:underline">
                    {p.name}
                    <span className="block truncate text-xs text-muted">{p.email}</span>
                  </Link>
                  <Switch label={t('Show in my timeline')} checked={!!p.inTimeline} onChange={(v) => run(() => updatePartner(p.id, v), { invalidate: refresh })} />
                </li>
              ))}
            </ul>
          </Card>

          <Card title={t('Shared albums')} actions={<Link to="/albums" className="text-sm text-primary">{t('All albums')}</Link>}>
            {sharedAlbums.length === 0 ? (
              <EmptyState icon={mdiImageAlbum} title={t('No shared albums')} text={t('Share an album from its page and it shows up here.')} />
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {sharedAlbums.map((a) => (
                  <AlbumCard key={a.id} album={a} mine={a.owner.id === user?.id} />
                ))}
              </div>
            )}
          </Card>
        </div>
        <p className="mt-6 flex items-center gap-2 text-sm text-muted">
          <Icon path={mdiShareVariantOutline} size={18} />
          {t('Want to give someone without an account access? Create a shared link from an album or a selection of photos.')}
        </p>
      </PageBody>
    </div>
  );
}

