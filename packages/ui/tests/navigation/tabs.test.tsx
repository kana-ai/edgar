import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';

describe('Tabs', () => {
  test('picking a tab shows its panel and reports the value', async () => {
    const picked: string[] = [];
    render(
      <Tabs
        defaultValue="timeline"
        onValueChange={(value) => {
          picked.push(value);
        }}
      >
        <TabList label="Run views">
          <Tab value="timeline">Timeline</Tab>
          <Tab value="changes" count="6 files">
            Changes
          </Tab>
          <Tab value="checks" count={42}>
            Checks
          </Tab>
        </TabList>
        <TabPanel value="timeline">Timeline body</TabPanel>
        <TabPanel value="changes">Changes body</TabPanel>
        <TabPanel value="checks">Checks body</TabPanel>
      </Tabs>,
    );
    const changes = screen.getByRole('tab', { name: 'Changes 6 files' });
    expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(changes);

    expect(picked).toEqual(['changes']);
    expect(changes).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(screen.getByRole('tabpanel')).toHaveTextContent('Changes body');
    });
    expect(screen.getByRole('tablist', { name: 'Run views' })).toBeInTheDocument();
  });
});
