import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommandButton, Refund } from '../src/Commands';
import { api } from '../src/api';
import { checkoutDestination } from '../src/model';
vi.mock('../src/api', async load => {
  const actual = await load<typeof import('../src/api')>();
  return {
    ...actual,
    api: vi.fn(),
    snapshot: () => ({ status: 'ready', user: { id: 'customer' } }),
  };
});
beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_key: string, _options: unknown, work: (lock: object) => Promise<void>) =>
        work({}),
    },
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});
it('preserves only local checkout UUIDs through authentication', () => {
  const path = '/checkout/' + crypto.randomUUID();
  expect(checkoutDestination(path, null)).toBe(path);
  expect(checkoutDestination('/register', { checkout: path })).toBe(path);
  for (const checkout of ['//other.test', '/operator', path + '?paid=1', path + '/../x', 1]) {
    expect(checkoutDestination('/login', { checkout })).toBeUndefined();
  }
});
function form(amountPaise: number) {
  return render(
    <CommandButton
      path="/operations/topups"
      label="Confirm top-up"
      terms={{ scenario: 'duplicate', amountPaise }}
    />
  );
}
it('recovers the original top-up key and amount after a lost response and remount', async () => {
  const submit = vi.mocked(api);
  submit
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ transactionId: 'settled', status: 'completed' });
  const first = form(100);
  fireEvent.click(screen.getByText('Confirm top-up'));
  await screen.findByText('Retry original request');
  first.unmount();
  form(900);
  fireEvent.click(screen.getByText('Retry original request'));
  await screen.findByText('settled');
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  expect(submit.mock.calls[1]?.[2]).toMatchObject({
    amountPaise: 100,
    idempotencyKey: expect.any(String),
  });
});
it('does not issue a fresh operation if the interrupted command cannot be read', async () => {
  localStorage.setItem('payflow.command.customer/operations/topups', '{');
  form(100);
  fireEvent.click(screen.getByText('Confirm top-up'));
  await screen.findByText(/Cannot verify the interrupted request/);
  expect(api).not.toHaveBeenCalled();
});
it('refuses an amount above the remaining paise and hides reversal after partial return', async () => {
  render(<Refund id="payment" remaining={125} reversible={false} />);
  expect(screen.queryByText('Reverse full original payment')).toBeNull();
  const button = screen.getByText('Confirm refund') as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText('Refund amount'), { target: { value: '1.26' } });
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Refund amount'), { target: { value: '1.25' } });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(api).not.toHaveBeenCalled();
});
