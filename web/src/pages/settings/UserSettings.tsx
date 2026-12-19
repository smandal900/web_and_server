import { lazy, type ComponentType } from 'react';
import {
  mdiAccountOutline,
  mdiChartBox,
  mdiCog,
  mdiCrownOutline,
  mdiDownloadOutline,
  mdiFeatureSearchOutline,
  mdiFingerprint,
  mdiKeyOutline,
  mdiLockOutline,
  mdiMonitorCellphone,
  mdiShareVariantOutline,
  mdiShieldKeyOutline,
  mdiTextBoxCheckOutline,
} from '@mdi/js';
import { Boundary } from '../../components/ui/Boundary';
import { Accordion, AccordionGroup } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { useFeatures } from '../../hooks/useServer';
import { t } from '../../i18n';

// Every section is its own file, downloaded only when the section is opened.
const Section = (load: () => Promise<{ default: ComponentType }>) => lazy(load);
const Profile = Section(() => import('./sections/Profile'));
const Password = Section(() => import('./sections/Password'));
const Devices = Section(() => import('./sections/Devices'));
const App = Section(() => import('./sections/AppSettings'));
const Features = Section(() => import('./sections/Features'));
const Download = Section(() => import('./sections/Download'));
const SharingSection = Section(() => import('./sections/Sharing'));
const OAuth = Section(() => import('./sections/OAuth'));
const Pin = Section(() => import('./sections/Pin'));
const Passkeys = Section(() => import('./sections/Passkeys'));
const ApiKeys = Section(() => import('./sections/ApiKeys'));
const Usage = Section(() => import('./sections/Usage'));
const Purchase = Section(() => import('./sections/Purchase'));

export default function UserSettings() {
  const features = useFeatures().data;
  const sections: Array<{ id: string; title: string; subtitle: string; icon: string; Body: ComponentType; show?: boolean; open?: boolean }> = [
    { id: 'account', title: t('Account'), subtitle: t('Name, email and profile picture'), icon: mdiAccountOutline, Body: Profile, open: true },
    { id: 'password', title: t('Password'), subtitle: t('Change your password'), icon: mdiKeyOutline, Body: Password },
    { id: 'devices', title: t('Devices'), subtitle: t('Where you are signed in'), icon: mdiMonitorCellphone, Body: Devices },
    { id: 'app', title: t('App settings'), subtitle: t('Theme and language'), icon: mdiCog, Body: App },
    { id: 'features', title: t('Features'), subtitle: t('Memories, people, folders, tags and more'), icon: mdiFeatureSearchOutline, Body: Features },
    { id: 'download', title: t('Download'), subtitle: t('Archive size and options'), icon: mdiDownloadOutline, Body: Download },
    { id: 'sharing', title: t('Sharing'), subtitle: t('Partners and shared people'), icon: mdiShareVariantOutline, Body: SharingSection },
    { id: 'oauth', title: t('OAuth'), subtitle: t('Link your account to a login provider'), icon: mdiShieldKeyOutline, Body: OAuth, show: !!features?.oauth },
    { id: 'pin', title: t('PIN code'), subtitle: t('Protect the locked folder'), icon: mdiLockOutline, Body: Pin },
    { id: 'passkeys', title: t('Passkeys'), subtitle: t('Sign in without a password'), icon: mdiFingerprint, Body: Passkeys },
    { id: 'api-keys', title: t('API keys'), subtitle: t('Let other programs use your account'), icon: mdiTextBoxCheckOutline, Body: ApiKeys },
    { id: 'usage', title: t('Usage'), subtitle: t('Storage and activity'), icon: mdiChartBox, Body: Usage },
    { id: 'support', title: t('Support'), subtitle: t('Supporter status'), icon: mdiCrownOutline, Body: Purchase },
  ];

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Account settings')} />
      <PageBody narrow>
        <AccordionGroup defaultOpenId={sections.find((s) => s.open)?.id}>
          <div className="flex flex-col gap-3">
            {sections
              .filter((s) => s.show !== false)
              .map((s) => (
                <Accordion key={s.id} id={s.id} title={s.title} subtitle={s.subtitle} icon={s.icon}>
                  <Boundary compact>
                    <s.Body />
                  </Boundary>
                </Accordion>
              ))}
          </div>
        </AccordionGroup>
      </PageBody>
    </div>
  );
}
