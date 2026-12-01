import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { resolveHref } from '#ui/screens/document/links';
import type { ScreenContext, ScreenTabs } from '#ui/screens/document/types';

/**
 * Tabs that link within the screen: the selected one drawn pressed, each with its count; a pick follows its link.
 * @param props The tabs and the page's context.
 * @returns The tab row.
 */
export const TabsBlock = ({ tabs, context }: { tabs: ScreenTabs; context: ScreenContext }) => {
  const selected = tabs.items.findIndex((item) => item.selected);
  return (
    <Tabs
      className="-my-1 min-w-0 overflow-x-auto py-1 [scrollbar-width:none]"
      value={String(Math.max(selected, 0))}
      onValueChange={(value) => {
        const item = tabs.items[Number(value)];
        if (item !== undefined && !item.selected) {
          context.onNavigate(resolveHref(item.href, context.query));
        }
      }}
    >
      <TabList label="Views" className="w-max px-0.5">
        {tabs.items.map((item, index) => (
          <Tab key={item.href} value={String(index)} count={item.count}>
            {item.label}
          </Tab>
        ))}
      </TabList>
    </Tabs>
  );
};
