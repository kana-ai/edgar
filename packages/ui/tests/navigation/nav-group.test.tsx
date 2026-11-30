import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Home01Icon } from '#ui/icon/index';
import { type NavGroup, NavGroupList } from '#ui/navigation/nav-group';
import { projectGroups } from '#ui/screens/frame/index';

const PROJECTS = [
  { name: 'web-app', running: 2 },
  { name: 'api', running: 0 },
];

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
  const [group] = projectGroups(PROJECTS, {
    open,
    onToggle: () => {
      setOpen(!open);
    },
  });
  return group === undefined ? null : <NavGroupList group={group} collapsed={collapsed} />;
};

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
