import { supabase } from '../src/lib/supabase';
import { syncData } from '../src/services/sync/syncDataSupabase';
import {
  approveInbox,
  toWholeVnd,
  type InboxApproval,
  type InboxItem,
} from '../src/services/inbox/inbox.service';

import { store } from '../src/store/store';
jest.mock('../src/store/store', () => ({
  store: {
    getState: jest.fn(() => ({
      auth: { session: { user: { id: 'never-sent' } } },
      global: { isSyncEnabled: true },
    })),
  },
}));
jest.mock('../src/lib/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('../src/locales', () => ({ t: (key: string) => key }));
jest.mock('../src/services/sync/syncDataSupabase', () => ({
  syncData: jest.fn().mockResolvedValue(true),
}));

const item = { id: 'inbox-1', user_id: 'never-sent' } as InboxItem;
const expense: InboxApproval = {
  amount: 1.5,
  type: 'expense',
  walletId: 'credit',
  categoryId: 'food',
  date: '2026-01-01T00:00:00Z',
  note: 'demo',
};

beforeEach(() => jest.clearAllMocks());

test('accepts whole VND only, including sub-thousand amounts', () => {
  expect(toWholeVnd(0.001)).toBe(1);
  expect(toWholeVnd(0.5)).toBe(500);
  expect(toWholeVnd(1.001)).toBe(1001);
  expect(toWholeVnd(0.1 + 0.2)).toBe(300);
  for (const amount of [0, -1, NaN, Infinity, 1.0001, 1e17]) {
    expect(() => toWholeVnd(amount)).toThrow();
  }
});

test('approval and held transfer use one RPC, then sync', async () => {
  (supabase.rpc as jest.Mock).mockResolvedValueOnce({ data: item.id });
  await approveInbox(item, {
    ...expense,
    held: { amount: 0.5, walletId: 'jar', note: 'held' },
  });
  expect(supabase.rpc).toHaveBeenCalledTimes(1);
  expect(supabase.rpc).toHaveBeenCalledWith('approve_inbox', {
    p_inbox_id: item.id,
    p_type: 'expense',
    p_amount_vnd: 2000,
    p_wallet_id: 'credit',
    p_to_wallet_id: null,
    p_category_id: 'food',
    p_note: 'demo',
    p_date: expense.date,
    p_held_wallet_id: 'jar',
    p_held_amount_vnd: 1000,
    p_held_note: 'held',
  });
  expect(syncData).toHaveBeenCalledTimes(1);
});

test('failed or conflicting approval never retries via direct insert', async () => {
  (supabase.rpc as jest.Mock).mockResolvedValueOnce({
    error: { code: 'P0001' },
  });
  await expect(approveInbox(item, expense)).rejects.toThrow('inbox.changed');
  expect(supabase.rpc).toHaveBeenCalledTimes(1);
  expect(syncData).not.toHaveBeenCalled();
});

test('ATM review requires two different wallets and posts a transfer without a category', async () => {
  const withdrawal: InboxApproval = {
    type: 'transfer',
    amount: 1000,
    walletId: 'bank',
    date: expense.date,
    note: 'Rút tiền ATM',
  };
  await expect(approveInbox(item, withdrawal)).rejects.toThrow(
    'inbox.invalid_details',
  );
  await expect(
    approveInbox(item, { ...withdrawal, toWalletId: 'bank' }),
  ).rejects.toThrow('inbox.invalid_details');
  expect(supabase.rpc).not.toHaveBeenCalled();

  (supabase.rpc as jest.Mock).mockResolvedValueOnce({ data: item.id });
  await approveInbox(item, { ...withdrawal, toWalletId: 'cash' });
  expect(supabase.rpc).toHaveBeenCalledWith(
    'approve_inbox',
    expect.objectContaining({
      p_type: 'transfer',
      p_wallet_id: 'bank',
      p_to_wallet_id: 'cash',
      p_category_id: null,
      p_amount_vnd: 1000000,
    }),
  );
});

test('inbox uses the precise timestamp and UUID for tied rows, never an offset', async () => {
  const { loadInbox } = require('../src/services/inbox/inbox.service');
  const page = {
    rows: [],
    counts: { approved: 150, pending: 2, rejected: 0 },
    hasMore: false,
  };
  (supabase.rpc as jest.Mock).mockResolvedValueOnce({ data: page });
  const created_at = '2026-12-01T10:00:00.123456Z';
  expect(await loadInbox('owner', 'approved', { ...item, created_at })).toEqual(
    page,
  );
  expect(supabase.rpc).toHaveBeenCalledWith('inbox_page', {
    p_expected_user: 'owner',
    p_status: 'approved',
    p_before_at: created_at,
    p_before_id: item.id,
  });
});

test('exposes a review conflict separately from invalid details and transport errors', async () => {
  const rpc = supabase.rpc as jest.Mock;
  rpc
    .mockResolvedValueOnce({ error: { code: 'P0001' } })
    .mockResolvedValueOnce({
      error: { code: '22023', message: 'Insufficient balance' },
    })
    .mockResolvedValueOnce({ error: { code: 'network' } });
  await expect(approveInbox(item, expense)).rejects.toMatchObject({
    changed: true,
    message: 'inbox.changed',
  });
  await expect(approveInbox(item, expense)).rejects.toMatchObject({
    changed: false,
    message: 'inbox.insufficient',
  });
  await expect(approveInbox(item, expense)).rejects.toMatchObject({
    changed: false,
    message: 'inbox.approval_error',
  });
});

test('sync off or a switched account blocks approval before the RPC', async () => {
  const state = store.getState as jest.Mock;
  state
    .mockReturnValueOnce({
      auth: { session: { user: { id: item.user_id } } },
      global: { isSyncEnabled: false },
    })
    .mockReturnValueOnce({
      auth: { session: { user: { id: 'other' } } },
      global: { isSyncEnabled: true },
    });
  await expect(approveInbox(item, expense)).rejects.toThrow(
    'inbox.sync_required',
  );
  await expect(approveInbox(item, expense)).rejects.toThrow(
    'inbox.unavailable',
  );
  expect(supabase.rpc).not.toHaveBeenCalled();
});

test('a committed approval with a failed refresh returns a warning result without a second insert', async () => {
  (supabase.rpc as jest.Mock).mockResolvedValue({ data: item.id });
  (syncData as jest.Mock)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error('offline'));
  await expect(approveInbox(item, expense)).resolves.toBe(false);
  await expect(approveInbox(item, expense)).resolves.toBe(false);
  expect(supabase.rpc).toHaveBeenCalledTimes(2);
});
