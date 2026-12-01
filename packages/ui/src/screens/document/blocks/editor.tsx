import { useState } from 'react';
import { Button } from '#ui/button/index';
import { toast } from '#ui/feedback/index';
import { TextArea } from '#ui/field/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import { resolveHref } from '#ui/screens/document/links';
import type { ScreenContext, ScreenEditor } from '#ui/screens/document/types';

/**
 * Saves an editor's texts: every text under its name with the fixed input; a refusal toasts the route's words, a save toasts and leaves as Cancel does.
 * @param editor The editor.
 * @param context The page's context.
 * @param texts The texts as edited.
 * @returns Whether a save runs, and the save.
 */
const useSave = (
  editor: ScreenEditor,
  context: ScreenContext,
  texts: Readonly<Record<string, string>>,
) => {
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    context.onCall(editor.path, { ...editor.input, ...texts }).then(
      (outcome) => {
        setBusy(false);
        if (!outcome.ok) {
          toast({ kind: 'failed', title: outcome.message });
          return;
        }
        toast({ kind: 'done', title: 'Saved' });
        context.onNavigate(resolveHref(editor.cancel, context.query));
      },
      (bug: unknown) => {
        setBusy(false);
        reportError(bug);
      },
    );
  };
  return { busy, save };
};

/**
 * Texts a person edits in place, as tabs when more than one, then Cancel, which follows the editor's link, and Save.
 * @param props The editor and the page's context.
 * @returns The editor.
 */
export const EditorBlock = ({
  editor,
  context,
}: {
  editor: ScreenEditor;
  context: ScreenContext;
}) => {
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(editor.sets.map((set) => [set.name, set.text])),
  );
  const { busy, save } = useSave(editor, context, texts);
  const area = (name: string, label: string) => (
    <TextArea
      aria-label={label}
      rows={18}
      value={texts[name] ?? ''}
      onValueChange={(value: string) => {
        setTexts({ ...texts, [name]: value });
      }}
    />
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Tabs defaultValue={editor.sets[0]?.name} className="gap-3">
        {editor.sets.length > 1 ? (
          <TabList label="Texts">
            {editor.sets.map((set) => (
              <Tab key={set.name} value={set.name}>
                {set.label}
              </Tab>
            ))}
          </TabList>
        ) : null}
        {editor.sets.map((set) => (
          <TabPanel key={set.name} value={set.name}>
            {area(set.name, set.label)}
          </TabPanel>
        ))}
      </Tabs>
      <div className="flex items-center gap-2">
        <span className="me-auto text-meta text-muted">Markdown.</span>
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() => {
            context.onNavigate(resolveHref(editor.cancel, context.query));
          }}
        >
          Cancel
        </Button>
        <Button variant="primary" busy={busy} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
};
