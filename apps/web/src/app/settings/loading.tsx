import { SettingsView } from '#web/components/screens/settings';
import { zoneOf } from '#web/library/api/configuration';
import { adminPages } from '#web/library/services/settings';

/**
 * Settings while it loads: the screen's own skeleton.
 * @returns The loading Settings page.
 */
export default function Loading() {
  return (
    <SettingsView
      settings={{ state: 'loading' }}
      saved={undefined}
      page="general"
      waitingCount={0}
      email=""
      members={{ nextCursor: null, count: 0 }}
      checks={{ nextCursor: null, count: 0 }}
      pages={adminPages}
      zone={zoneOf(process.env)}
    />
  );
}
