import { SettingsView } from '#web/components/screens/settings';
import { requestChosen } from '#web/library/api/client';
import { memberPages } from '#web/library/services/settings';

/**
 * Settings while it loads: the screen's own skeleton, listing only the pages every member has, since the role is not known yet.
 * @returns The loading Settings page.
 */
export default async function Loading() {
  return (
    <SettingsView
      settings={{ state: 'loading' }}
      saved={undefined}
      page="general"
      waitingCount={0}
      pages={memberPages}
      chosen={await requestChosen()}
    />
  );
}
