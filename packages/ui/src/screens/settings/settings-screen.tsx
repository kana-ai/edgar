import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { ChangePanel, ConflictDialog } from '#ui/screens/config-edit/index';
import { Figure } from '#ui/screens/figures/index';
import { PageHeader, ScreenFrame, useWidth } from '#ui/screens/frame/index';
import { SettingsDialogs } from './dialogs/settings-dialog-host';
import { SettingsPageView } from './sections/settings-page';
import { pageMeta } from './settings-logic';
import { pageLabelOf, SettingsNav, SettingsPicker } from './settings-nav';
import type { SettingsDialog, SettingsScreenProps } from './settings-props';
import { SettingsSkeleton } from './settings-skeleton';

/** Below this the members table drops Added by, so names and roles keep their room. */
const NARROW_PX = 700;

/** Settings beside the main sidebar: a section list, one column of rows, the change panel. */
export const SettingsScreen = (props: SettingsScreenProps) => {
  const { settings, change, conflict } = props;
  const [box, width] = useWidth();
  const narrow = width < NARROW_PX;
  const [dialog, setDialog] = useState<SettingsDialog | undefined>(props.initialDialog);
  const data =
    settings.state === 'loaded' && settings.result.ok ? settings.result.value : undefined;
  const denied = props.denied?.page === props.page ? props.denied : undefined;

  const body = (): ReactNode => {
    if (denied !== undefined) {
      const { page, admin } = denied;
      return (
        <StatePage
          className="pt-33.5"
          figure={<Figure name="padlock" label="A closed padlock" />}
          title={`Only Admins see ${pageLabelOf(page)}`}
          action={
            <Button
              onClick={() => {
                props.onPage('profile');
              }}
            >
              Go to your profile
            </Button>
          }
        >
          <span className="mx-auto block max-w-75">
            {`Ask ${admin} to change ${page === 'members' ? 'a member’s role or to invite someone' : 'a workspace setting'}. Your own settings are on the left.`}
          </span>
        </StatePage>
      );
    }
    if (settings.state === 'loading') return <SettingsSkeleton />;
    if (data === undefined) {
      return (
        <StatePage
          className="pt-33.5"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Settings didn’t load"
          action={<Button onClick={props.onRetry}>Retry</Button>}
        >
          <span className="mx-auto block max-w-75">
            The server didn’t answer. Nothing was changed, and runs keep going. The CLI still works:{' '}
            <code className="font-mono text-[11.5px] whitespace-nowrap">edgar config list</code>.
          </span>
        </StatePage>
      );
    }
    return <SettingsPageView props={props} data={data} narrow={narrow} setDialog={setDialog} />;
  };

  return (
    <ScreenFrame
      current="settings"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={
        change === undefined || conflict !== undefined || props.readOnly === true ? undefined : (
          <ChangePanel
            change={change}
            onSave={props.onSave}
            onDiscard={props.onDiscard}
            onFix={props.onFix}
            onClose={props.onCloseChange}
            onCopy={props.onCopy}
          />
        )
      }
    >
      <PageHeader
        end={
          <span className="text-meta whitespace-nowrap text-muted max-md:hidden">
            {denied === undefined ? pageMeta(settings, props.page) : ''}
          </span>
        }
      >
        <h1 className="m-0 text-body font-medium text-ink">Settings</h1>
      </PageHeader>
      <SettingsPicker page={props.page} pages={props.pages} onPage={props.onPage} />
      <div className="grid min-h-0 flex-1 md:grid-cols-[184px_minmax(0,1fr)]">
        <SettingsNav
          page={props.page}
          pages={props.pages}
          onPage={props.onPage}
          members={data?.members.length}
          paused={data?.pause.paused !== undefined}
        />
        <div ref={box} className="min-h-0 overflow-y-auto px-4 pt-3 pb-10 md:ps-6 md:pe-8">
          <div className="max-w-190">{body()}</div>
        </div>
      </div>
      {data === undefined ? null : (
        <SettingsDialogs
          props={props}
          data={data}
          dialog={dialog}
          close={(open) => {
            if (!open) setDialog(undefined);
          }}
        />
      )}
      {conflict === undefined ? null : (
        <ConflictDialog
          open
          onOpenChange={(open) => {
            if (!open) props.onKeepEditing();
          }}
          file={conflict.file}
          description={conflict.description}
          theirs={conflict.theirs}
          yours={conflict.yours}
          onOverwrite={props.onOverwrite}
          onReload={props.onReloadTheirs}
        />
      )}
    </ScreenFrame>
  );
};
