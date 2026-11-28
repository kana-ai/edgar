import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { NotificationFrame } from '#ui/shell/index';

describe('NotificationFrame', () => {
  test('a warning shows its message as a status with a working action', () => {
    let retries = 0;
    render(
      <NotificationFrame
        notice={{
          status: 'warning',
          message: 'Connection lost. Retrying in 4 s.',
          action: {
            label: 'Retry now',
            onClick: () => {
              retries += 1;
            },
          },
        }}
      >
        <p>App</p>
      </NotificationFrame>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. Retrying in 4 s.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    expect(retries).toBe(1);
    expect(screen.getByText('App')).toBeInTheDocument();
  });

  test('signed out is announced as an alert', () => {
    render(
      <NotificationFrame notice={{ status: 'error', message: 'You were signed out.' }}>
        <p>App</p>
      </NotificationFrame>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('You were signed out.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('without a notice there is no bar', () => {
    render(
      <NotificationFrame>
        <p>App</p>
      </NotificationFrame>,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
