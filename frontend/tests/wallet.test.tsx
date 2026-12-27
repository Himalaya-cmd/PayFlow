import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Auth } from '../src/Auth';
import { Payment } from '../src/Send';
import { inr, paise } from '../src/model';

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const wallet = { id: crypto.randomUUID(), balance: 10000, currency: 'INR' };
const other = crypto.randomUUID();
it('blocks new submissions when a saved payment cannot be validated', () => {
  localStorage.setItem('payflow.payment.' + wallet.id, '{"amountPaise":-1}');
  setup();
  expect(screen.getByRole('alert').textContent).toContain('Cannot safely recover');
  expect(screen.queryByRole('button')).toBeNull();
});
const setup = () =>
  render(
    <MemoryRouter>
      <Payment wallet={wallet} />
    </MemoryRouter>
  );
function fill(field: string, value: string) {
  fireEvent.change(screen.getByLabelText(field), { target: { value } });
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

it('converts exact decimal digits at the safe integer boundary', () => {
  expect(paise('0.01')).toBe(1);
  expect(paise('12.3')).toBe(1230);
  expect(paise('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
  expect(inr(Number.MAX_SAFE_INTEGER)).toBe('₹9,00,71,99,25,47,409.91');
  expect(inr(101)).toBe('₹1.01');
});
it.each(['0', '-1', '1.234', '1e3', '₹5', '90071992547409.92'])('rejects invalid money %s', v =>
  expect(paise(v)).toBeNull()
);
it('rejects invalid login before sending and toggles password visibility', async () => {
  render(
    <MemoryRouter>
      <Auth />
    </MemoryRouter>
  );
  click('Sign in');
  await screen.findByText('Enter a valid email address.');
  click('Show password');
  expect(screen.getByLabelText('Password').getAttribute('type')).toBe('text');
});
it('checks ownership and decimal precision before confirmation', async () => {
  setup();
  fill('Recipient wallet ID', wallet.id.toUpperCase());
  fill('Amount', '0.001');
  click('Review payment');
  await screen.findByText(/positive INR/);
  fill('Amount', '1.10');
  click('Review payment');
  await screen.findByText(/different wallet/);
  expect(screen.queryByText('Confirm and send')).toBeNull();
});
it('reviews normalized terms without submitting and keeps edits', async () => {
  setup();
  fill('Recipient wallet ID', other.toUpperCase());
  fill('Amount', '11.09');
  click('Review payment');
  await screen.findByText('₹11.09');
  expect(screen.getByText(other)).toBeTruthy();
  expect(localStorage.length).toBe(0);
  click('Edit details');
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('11.09');
});
it('restores only this wallet’s unresolved intent with an explicit retry', () => {
  const intent = {
    toWalletId: other,
    amountPaise: 10,
    description: 'Lunch',
    idempotencyKey: crypto.randomUUID(),
  };
  localStorage.setItem('payflow.payment.' + other, JSON.stringify(intent));
  const first = setup();
  expect(screen.getByText('Review payment')).toBeTruthy();
  first.unmount();
  localStorage.setItem('payflow.payment.' + wallet.id, JSON.stringify(intent));
  setup();
  expect(screen.getByText('Retry same payment')).toBeTruthy();
  expect(screen.getByText('₹0.10')).toBeTruthy();
  expect(screen.queryByText('Edit details')).toBeNull();
});
