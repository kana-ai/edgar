import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { Home01Icon } from '#ui/icon/index';
import { type NavGroup, NavGroupList } from '#ui/navigation/nav-group';

const PROJECTS = [
  { name: 'web-app', running: 2 },
  { name: 'api', running: 0 },
];

/**
 * A folding group of two projects, as an extension's group may fold.
 * @param fold Whether it shows its links and what toggles it.
 * @returns The group.
 */
const projectsGroup = (fold: NonNullable<NavGroup['fold']>): NavGroup => ({
  label: 'Projects',
  fold,
  items: PROJECTS.map((project) => ({
    id: `project:${project.name}`,
    label: project.name,
    href: `/runs?project=${project.name}`,
    dot: 'ok' as const,
    count:
      project.running > 0 ? { value: project.running, meaning: 'running' as const } : undefined,
  })),
});

/**
 * The Projects group with its open state held as the console holds it, starting from what was remembered.
 * @param props What was remembered, and whether the sidebar is a rail.
 * @param props.remembered Whether the group was open.
 * @param props.collapsed Whether the sidebar is folded to its rail.
 * @returns The group.
 */
const Projects = ({
  remembered,
  collapsed = false,
}: {
  remembered: boolean;
  collapsed?: boolean;
}) => {
  const [open, setOpen] = useState(remembered);
  const group = projectsGroup({
    open,
    onToggle: () => {
      setOpen(!open);
    },
  });
  return <NavGroupList group={group} collapsed={collapsed} />;
};

afterEach(() => {
  mock.restore();
});

const many: NavGroup = {
  label: 'Projects',
  items: Array.from({ length: 30 }, (_, i) => ({
    id: `project:p${i}`,
    label: `p${i}`,
    href: `/runs?project=p${i}`,
    dot: 'ok' as const,
  })),
  fold: { open: true, onToggle: () => undefined },
};

describe('NavGroupList that scrolls', () => {
  test('an open fold puts its links in a list of their own and brings the page on screen into view', () => {
    const seen = spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    render(<NavGroupList group={many} current="project:p25" />);
    const list = screen.getByLabelText('Projects list');
    expect(within(list).getAllByRole('link')).toHaveLength(30);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]?.[0]).toEqual({ block: 'nearest' });
  });

  test('on the rail the links still scroll on their own', () => {
    render(<NavGroupList group={many} collapsed />);
    expect(within(screen.getByLabelText('Projects list')).getAllByRole('link')).toHaveLength(30);
  });

  test('a shut fold and a group without a fold have no list of their own', () => {
    render(<NavGroupList group={{ ...many, fold: { open: false, onToggle: () => undefined } }} />);
    expect(screen.queryByLabelText('Projects list')).toBeNull();
    const { fold: _fold, ...plain } = many;
    render(<NavGroupList group={plain} />);
    expect(screen.queryByLabelText('Projects list')).toBeNull();
  });
});

describe('NavGroupList with a fold', () => {
  test('the Projects heading is a button that reads Projects and opens by default', () => {
    render(<Projects remembered />);
    const heading = screen.getByRole('button', { name: 'Projects' });
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    const list = document.getElementById(heading.getAttribute('aria-controls') ?? '');
    expect(list).not.toBeNull();
    expect(screen.getByRole('link', { name: /^web-app/ })).toBeInTheDocument();
  });

  test('toggling the heading hides the projects and shows them again', () => {
    render(<Projects remembered />);
    const heading = screen.getByRole('button', { name: 'Projects' });
    fireEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /^web-app/ })).toBeNull();
    fireEvent.click(heading);
    expect(screen.getByRole('link', { name: 'api' })).toBeInTheDocument();
  });

  test('a group remembered shut draws shut', () => {
    render(<Projects remembered={false} />);
    expect(screen.getByRole('button', { name: 'Projects' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('link', { name: /^web-app/ })).toBeNull();
  });

  test('on the rail the heading stays hidden and every project shows', () => {
    render(<Projects remembered={false} collapsed />);
    expect(screen.queryByRole('button', { name: 'Projects' })).toBeNull();
    expect(screen.getByRole('link', { name: /^web-app/ })).toBeInTheDocument();
  });

  test('a group with a hidden heading has no button', () => {
    const main: NavGroup = {
      label: 'Main',
      hideLabel: true,
      items: [{ id: 'home', label: 'Home', href: '/', icon: Home01Icon }],
      fold: { open: false, onToggle: () => undefined },
    };
    render(<NavGroupList group={main} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'Home' })).toBeInTheDocument();
  });
});
