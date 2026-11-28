import type { ComponentType, JSX } from 'react';
import type {
  Args,
  ComponentAnnotations,
  ProjectAnnotations,
  StoryAnnotations,
  WebRenderer,
} from 'storybook/internal/types';

interface ReactRenderer extends WebRenderer {
  component: ComponentType<this['T']>;
  storyResult: JSX.Element;
}

export type Meta<TComponentOrArgs = Args> =
  TComponentOrArgs extends ComponentType<infer TProps>
    ? ComponentAnnotations<ReactRenderer, TProps>
    : ComponentAnnotations<ReactRenderer, TComponentOrArgs>;

type MetaDefaults<TMeta> = TMeta extends { args: infer TDefaults } ? keyof TDefaults : never;

export type StoryObj<TMeta = Args> = TMeta extends { component: ComponentType<infer TProps> }
  ? StoryAnnotations<
      ReactRenderer,
      TProps,
      Omit<TProps, MetaDefaults<TMeta>> & Partial<Pick<TProps, MetaDefaults<TMeta> & keyof TProps>>
    >
  : StoryAnnotations<ReactRenderer, Args>;

export type Preview = ProjectAnnotations<ReactRenderer>;
