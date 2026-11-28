import type { ReactNode } from 'react';

export type CatalogSection = {
  title: string;
  description?: string | undefined;
  content: ReactNode;
};

/**
 * Variants of one component side by side, each under its own heading.
 * Render it from `render: () =>`, never `render: (args) =>`: for an args story Storybook prints the
 * returned JSX as the code snippet, and elements nested in `sections` make that printer hang the tab.
 */
export const Catalog = ({ sections }: { sections: readonly CatalogSection[] }) => (
  <div className="flex flex-col gap-8">
    {sections.map((section) => (
      <section key={section.title} className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-0.5">
          <h3 className="m-0 text-section font-medium text-ink">{section.title}</h3>
          {section.description === undefined ? null : (
            <p className="m-0 text-meta text-muted">{section.description}</p>
          )}
        </div>
        <div className="flex flex-wrap items-start gap-3">{section.content}</div>
      </section>
    ))}
  </div>
);
