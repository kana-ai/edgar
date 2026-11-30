import { SettingsView } from '#web/components/screens/settings';
import { zoneOf } from '#web/library/api/configuration';
import { memberPages } from '#web/library/services/settings';

/**
 * Settings while it loads: the screen's own skeleton, listing only the pages every member has, since the role is not known yet.
 * @returns The loading Settings page.
 */
export default function Loading() {
  return (
    <SettingsView
      settings={{ state: 'loading' }}
      saved={undefined}
      page="general"
      waitingCount={0}
      pages={memberPages}
      zone={zoneOf(process.env)}
    />
  );
}
