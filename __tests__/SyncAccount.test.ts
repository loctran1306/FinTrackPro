import { Database } from '@nozbe/watermelondb';
import LokiJSAdapter from '@nozbe/watermelondb/adapters/lokijs';
import migrations from '../src/models/migrations';
import schema from '../src/models/schema';
import Transaction from '../src/models/Transaction';
import Wallet from '../src/models/Wallet';
import Category from '../src/models/Category';
import Installment from '../src/models/Installment';
import InstallmentItem from '../src/models/InstallmentItem';
import { accountDatabase } from '../src/models';
import { store } from '../src/store/store';
import { supabase } from '../src/lib/supabase';
import { syncData } from '../src/services/sync/syncDataSupabase';
jest.mock('uuid', () => ({ v4: () => '91000000-0000-4000-8000-000000000002' }));
jest.mock('../src/locales', () => ({ t: (key: string) => key }));
jest.mock('../src/utils/toast', () => ({ toast: { warning: jest.fn() } }));
jest.mock('../src/models', () => ({ accountDatabase: jest.fn() }));
jest.mock('../src/store/store', () => ({ store: { getState: jest.fn() } }));
jest.mock('../src/lib/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: async () => ({ isConnected: true }),
}));

function memoryDB() {
  return new Database({
    adapter: new LokiJSAdapter({
      schema,
      migrations,
      useWebWorker: false,
      useIncrementalIndexedDB: false,
      extraLokiOptions: { autosave: false },
    }),
    modelClasses: [Transaction, Wallet, Category, Installment, InstallmentItem],
  });
}
const snapshot = (timestamp: number) => ({ data: { changes: {}, timestamp } });
const rpc = supabase.rpc as jest.Mock;
const selectAccount = (id: string, db: Database) => {
  (store.getState as jest.Mock).mockReturnValue({
    auth: { session: { user: { id } } },
    global: { isSyncEnabled: true },
  });
  (accountDatabase as jest.Mock).mockReturnValue(db);
};
beforeEach(() => rpc.mockReset());
test('switching accounts mid-pull does not share a lock, cursor or unsent records', async () => {
  const a = memoryDB(),
    b = memoryDB();
  selectAccount('A', a);
  let started!: () => void;
  const start = new Promise<void>(resolve => {
    started = resolve;
  });
  let finish!: (value: unknown) => void;
  rpc
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
          started();
        }),
    )
    .mockResolvedValueOnce(snapshot(22));
  const old = syncData();
  await start;
  selectAccount('B', b);
  expect(await syncData()).toBe(true);
  finish(snapshot(11));
  expect(await old).toBe(false);
  expect(await a.adapter.getLocal('__watermelon_last_pulled_at')).toBeFalsy();
  expect(await b.adapter.getLocal('__watermelon_last_pulled_at')).toBe('22');
  expect(rpc.mock.calls[1]).toEqual([
    'pull_mobile_data',
    { p_expected_user: 'B', last_pulled_at: 0 },
  ]);
});
test('a conflicting push pulls the latest version, retries and refreshes the authoritative balance', async () => {
  const db = memoryDB();
  selectAccount('A', db);
  const wallet = await db.write(() =>
    db.get<Wallet>('wallets').create(w => {
      w.userId = 'A';
      w.currentBalance = 20;
      w.displayName = 'A';
      w.walletType = 'cash';
    }),
  );
  rpc
    .mockResolvedValueOnce(snapshot(10))
    .mockResolvedValueOnce({ error: { code: '40001' } })
    .mockResolvedValueOnce(snapshot(11))
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({
      data: {
        timestamp: 12,
        changes: {
          wallets: {
            created: [],
            deleted: [],
            updated: [
              {
                id: wallet.id,
                user_id: 'A',
                display_name: 'A',
                wallet_type: 'cash',
                current_balance: 21,
              },
            ],
          },
        },
      },
    });
  expect(await syncData()).toBe(true);
  expect(rpc.mock.calls[3][1]).toMatchObject({
    p_expected_user: 'A',
    last_pulled_at: 11,
  });
  expect(wallet.currentBalance).toBe(21);
  expect(rpc).toHaveBeenCalledTimes(5);
});

test('first pull keeps explicit offline restores but respects a later purge', async () => {
  const db = memoryDB();
  selectAccount('A', db);
  const ids = ['restore', 'purge', 'unedited'];
  const table = db.get<Transaction>('transactions');
  const rows = ids.map(id => ({
    id,
    user_id: 'A',
    wallet_id: 'W',
    date: 1000,
    deleted_at: 4000,
    type: 'expense',
    amount: 15,
  }));
  rpc.mockResolvedValueOnce({
    data: {
      timestamp: 5,
      changes: { transactions: { created: [], updated: rows, deleted: [] } },
    },
  });
  expect(await syncData()).toBe(true);
  for (const id of ids.slice(0, 2)) {
    const tx = await table.find(id);
    await db.write(() =>
      tx.update(t => {
        t.deletedAt = null;
      }),
    );
  }
  await db.adapter.removeLocal('__watermelon_last_pulled_at');
  await db.adapter.removeLocal('__watermelon_last_pulled_schema_version');
  rpc.mockReset();
  const initial = {
    data: {
      timestamp: 4000000000000,
      changes: { transactions: { created: [], updated: [], deleted: ids } },
    },
  };
  rpc
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({ error: { code: 'offline' } });
  expect(await syncData()).toBe(false);
  expect(await table.query().fetchCount()).toBe(3);
  rpc.mockReset();
  rpc
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({ data: ['restore'] })
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce(snapshot(4000000000001));
  expect(await syncData()).toBe(true);
  expect(rpc.mock.calls[1][0]).toBe('legacy_restore_candidates');
  expect(rpc.mock.calls[1][1].p_ids.sort()).toEqual(['purge', 'restore']);
  expect(rpc.mock.calls[2][1].changes.transactions.updated).toMatchObject([
    { id: 'restore', deleted_at: null },
  ]);
  expect(await table.query().fetchIds()).toEqual(['restore']);
});

test.each([false, true])(
  'second phone reconciles an absolute adjustment after a retry, conflict=%s',
  async conflict => {
    const {
      updateWallet,
    } = require('../src/services/watermelondb/wmWallet.service');
    const { toast } = require('../src/utils/toast');
    const db = memoryDB();
    selectAccount('A', db);
    const wid = '90000000-0000-4000-8000-000000000001';
    const adjustmentId = '91000000-0000-4000-8000-000000000002';
    const pull = (
      timestamp: number,
      balance: number,
      deleted: string[] = [],
    ) => ({
      data: {
        timestamp,
        changes: {
          wallets: {
            created: [],
            updated: [
              {
                id: wid,
                user_id: 'A',
                wallet_type: 'cash',
                display_name: 'Two phones',
                initial_balance: 100,
                current_balance: balance,
                is_active: true,
              },
            ],
            deleted: [],
          },
          transactions: { created: [], updated: [], deleted },
        },
      },
    });
    rpc.mockResolvedValueOnce(pull(10, 100));
    expect(await syncData()).toBe(true);
    const wallet = await db.get<Wallet>('wallets').find(wid);
    const finalAmount = conflict ? 115 : 120;
    rpc
      .mockResolvedValueOnce(snapshot(10))
      .mockResolvedValueOnce({ error: { code: '40001' } })
      .mockResolvedValueOnce(pull(11, finalAmount))
      .mockResolvedValueOnce({ data: conflict, error: null })
      .mockResolvedValueOnce(pull(12, finalAmount, [adjustmentId]));
    await updateWallet(wallet, { currentBalance: 120 });
    expect(await syncData()).toBe(true);
    expect(rpc.mock.calls[2][0]).toBe('push_mobile_adjustments');
    expect(rpc.mock.calls[4][0]).toBe('push_mobile_adjustments');
    expect(rpc.mock.calls[4][1].last_pulled_at).toBe(11);
    expect(rpc.mock.calls[4][1].changes.transactions.created[0]).toMatchObject({
      id: adjustmentId,
      adjustment_target_vnd: 120000,
      amount: 20,
    });
    expect(
      rpc.mock.calls[4][1].changes.wallets.updated[0].current_balance,
    ).toBe(120);
    expect(await db.get<Transaction>('transactions').query().fetchCount()).toBe(
      0,
    );
    expect(wallet.currentBalance).toBe(finalAmount);
    if (conflict)
      expect(toast.warning).toHaveBeenCalledWith('finance.adjustment_conflict');
  },
);

test('lost adjustment response reuses the original request UUID after a new pull', async () => {
  const {
    updateWallet,
  } = require('../src/services/watermelondb/wmWallet.service');
  const db = memoryDB();
  selectAccount('A', db);
  const wid = '90000000-0000-4000-8000-000000000001';
  const id = '91000000-0000-4000-8000-000000000002';
  const walletRow = {
    id: wid,
    user_id: 'A',
    wallet_type: 'credit',
    display_name: 'Credit',
    initial_balance: 100,
    current_balance: 100,
    is_active: true,
  };
  const pull = (timestamp: number, paid: boolean) => ({
    data: {
      timestamp,
      changes: {
        wallets: {
          created: [],
          updated: [{ ...walletRow, current_balance: paid ? 90 : 100 }],
          deleted: [],
        },
        transactions: {
          created: [],
          updated: paid
            ? [
                {
                  id,
                  user_id: 'A',
                  wallet_id: wid,
                  type: 'income',
                  amount: 10,
                  date: 1,
                },
              ]
            : [],
          deleted: [],
        },
      },
    },
  });
  rpc.mockResolvedValueOnce(pull(10, false));
  expect(await syncData()).toBe(true);
  const wallet = await db.get<Wallet>('wallets').find(wid);
  rpc
    .mockResolvedValueOnce(snapshot(10))
    .mockResolvedValueOnce({ error: { message: 'lost response' } });
  await updateWallet(wallet, { currentBalance: 90 });
  expect(await syncData()).toBe(false);
  rpc
    .mockResolvedValueOnce(pull(11, true))
    .mockResolvedValueOnce({ data: false, error: null })
    .mockResolvedValueOnce(snapshot(12));
  expect(await syncData()).toBe(true);
  expect(rpc.mock.calls[4][0]).toBe('push_mobile_adjustments');
  for (const index of [2, 4])
    expect(rpc.mock.calls[index][1].changes.transactions.created).toMatchObject(
      [{ id, amount: 10, adjustment_target_vnd: 90000 }],
    );
  expect(wallet.currentBalance).toBe(90);
  expect(await db.get<Transaction>('transactions').query().fetchIds()).toEqual([
    id,
  ]);
});

const originalWallet = {
  id: '90000000-0000-4000-8000-000000000001',
  user_id: 'A',
  display_name: 'Cash',
  wallet_type: 'cash',
  initial_balance: 100,
  current_balance: 100,
  is_active: true,
};
const rowId = '91000000-0000-4000-8000-000000000002';
const walletPull = (
  timestamp: number,
  balance: number | null,
  conflicts: string[] = [],
  deleted: string[] = [],
) => ({
  data: {
    timestamp,
    conflicts,
    changes: {
      wallets: {
        created: [],
        updated:
          balance === null
            ? []
            : [{ ...originalWallet, current_balance: balance }],
        deleted: balance === null ? [originalWallet.id] : [],
      },
      transactions: { created: [], updated: [], deleted },
    },
  },
});
async function setupWallet() {
  const db = memoryDB();
  selectAccount('A', db);
  rpc.mockResolvedValueOnce(walletPull(10, 100));
  expect(await syncData()).toBe(true);
  const wallet = await db.get<Wallet>('wallets').find(originalWallet.id);
  const { toast } = require('../src/utils/toast');
  toast.warning.mockClear();
  return { db, wallet, toast };
}

test.each(['adjustment', 'transaction'])(
  'remote wallet deletion clears only the deferred %s and allows the next sync',
  async kind => {
    const { db, wallet, toast } = await setupWallet();
    const {
      updateWallet,
    } = require('../src/services/watermelondb/wmWallet.service');
    const {
      createTransaction,
    } = require('../src/services/watermelondb/wmTransaction.service');
    rpc
      .mockResolvedValueOnce(walletPull(11, null))
      .mockResolvedValueOnce({ data: kind === 'adjustment', error: null })
      .mockResolvedValueOnce(walletPull(12, null, [kind], [rowId]));
    if (kind === 'adjustment')
      await updateWallet(wallet, { currentBalance: 120 });
    else
      await createTransaction({
        userId: 'A',
        walletId: wallet.id,
        amount: 15,
        categoryId: '',
        type: 'expense',
        date: 1,
        note: 'offline',
      });
    expect(await syncData()).toBe(true);
    expect(rpc.mock.calls[2][1].changes.wallets.updated).toEqual([]);
    expect(rpc.mock.calls[2][1].changes.transactions.created[0].id).toBe(rowId);
    expect(await db.get('wallets').query().fetchCount()).toBe(0);
    expect(await db.get('transactions').query().fetchCount()).toBe(0);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    rpc.mockResolvedValueOnce(snapshot(13));
    expect(await syncData()).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(5);
  },
);

test('a refused wallet removal restores the local wallet on the next pull', async () => {
  const { db, wallet, toast } = await setupWallet();
  const {
    deleteWallet,
  } = require('../src/services/watermelondb/wmWallet.service');
  rpc
    .mockResolvedValueOnce(walletPull(11, 85))
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce(walletPull(12, 85, ['wallet']));
  await deleteWallet(wallet);
  expect(await syncData()).toBe(true);
  expect(rpc.mock.calls[2][1].changes.wallets.deleted).toEqual([
    originalWallet.id,
  ]);
  const kept = await db.get<Wallet>('wallets').find(originalWallet.id);
  expect(kept.currentBalance).toBe(85);
  expect(toast.warning).toHaveBeenCalledWith('reconciliation.warning');
});

test('a lost adjustment conflict response is reported on the next pull exactly once', async () => {
  const { db, wallet, toast } = await setupWallet();
  const {
    updateWallet,
  } = require('../src/services/watermelondb/wmWallet.service');
  rpc
    .mockResolvedValueOnce(walletPull(11, 115))
    .mockResolvedValueOnce({ error: new Error('response lost') });
  await updateWallet(wallet, { currentBalance: 120 });
  expect(await syncData()).toBe(false);
  expect(toast.warning).not.toHaveBeenCalled();
  rpc
    .mockResolvedValueOnce(walletPull(12, 115, ['adjustment'], [rowId]))
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce(walletPull(13, 115))
    .mockResolvedValueOnce(snapshot(14));
  expect(await syncData()).toBe(true);
  expect(await syncData()).toBe(true);
  expect(wallet.currentBalance).toBe(115);
  expect(await db.get('transactions').query().fetchCount()).toBe(0);
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(toast.warning).toHaveBeenCalledWith('finance.adjustment_conflict');
});

test('reassign requires current owner, sync enabled and distinct transfer wallets', async () => {
  const { resolveConflict } = require('../src/services/sync/reconciliation');
  const item = {
    id: 'review',
    kind: 'transaction',
    draft: { type: 'transfer' },
  };
  const post = { action: 'post', source: 'from', destination: 'to' };
  selectAccount('B', memoryDB());
  await expect(resolveConflict('A', item, post)).rejects.toThrow();
  selectAccount('A', memoryDB());
  (store.getState as jest.Mock).mockReturnValueOnce({
    auth: { session: { user: { id: 'A' } } },
    global: { isSyncEnabled: false },
  });
  await expect(resolveConflict('A', item, post)).rejects.toThrow();
  await expect(
    resolveConflict('A', item, { ...post, destination: 'from' }),
  ).rejects.toThrow();
  await expect(
    resolveConflict('A', { ...item, kind: 'adjustment' }, post),
  ).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  rpc
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce(snapshot(20));
  expect(await resolveConflict('A', item, post)).toBe(true);
  expect(rpc.mock.calls[0]).toEqual([
    'resolve_mobile_conflict',
    {
      p_expected_user: 'A',
      p_id: 'review',
      p_wallet_id: 'from',
      p_to_wallet_id: 'to',
    },
  ]);
});
