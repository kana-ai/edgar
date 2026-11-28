import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '#ui/theme/styles.css';
import { useLayoutEffect } from 'react';
import { waitForFonts } from './fonts';
import type { Preview } from './story';

const Theme = ({ dark }: { dark: boolean }) => {
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);
  return null;
};

const preview: Preview = {
  tags: ['autodocs'],
  loaders: [waitForFonts],
  parameters: {
    a11y: { test: 'error' },
    layout: 'padded',
    options: {
      storySort: {
        order: [
          'Foundations',
          'Primitives',
          'Navigation',
          'Surfaces',
          'Feedback',
          'Data display',
          'Timeline',
          'Shell',
          'Screens',
        ],
      },
    },
  },
  globalTypes: {
    colorScheme: {
      description: 'Light or dark theme',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light', icon: 'sun' },
          { value: 'dark', title: 'Dark', icon: 'moon' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { colorScheme: 'light' },
  decorators: [
    (Story, context) => (
      <>
        <Theme dark={context.globals['colorScheme'] === 'dark'} />
        <Story />
      </>
    ),
  ],
};

export default preview;
