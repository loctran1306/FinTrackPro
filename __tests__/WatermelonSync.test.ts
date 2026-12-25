import { Database } from '@nozbe/watermelondb';
import LokiJSAdapter from '@nozbe/watermelondb/adapters/lokijs';
import { synchronize } from '@nozbe/watermelondb/sync';
import schema from '../src/models/schema';
import Transaction from '../src/models/Transaction';
import Wallet from '../src/models/Wallet';
import Category from '../src/models/Category';
import Installment from '../src/models/Installment';
import InstallmentItem from '../src/models/InstallmentItem';
import {
  formatPayloadForSupabase,
  formatPullDataFromSupabase,
} from '../src/services/watermelondb/helper/wmTime.helper';

test('WatermelonDB pulls a fractional balance and pushes an offline expense with its wallet update', async () => {
  const database = new Database({
    adapter: new LokiJSAdapter({
      schema,
      useWebWorker: false,
      useIncrementalIndexedDB: false,
      extraLokiOptions: { autosave: false },
    }),
    modelClasses: [Transaction, Wallet, Category, Installment, InstallmentItem],
  });
  const date = Date.UTC(2026, 0, 1);
  const walletId = '20000000-0000-4000-8000-000000000001';
  const userId = '10000000-0000-4000-8000-000000000001';
  const sync = () =>
    synchronize({
      database,
      sendCreatedAsUpdated: true,
      pullChanges: async ({ lastPulledAt }) => ({
        timestamp: lastPulledAt ? date + 1000 : date,
        changes: formatPullDataFromSupabase({
          wallets: {
            created: lastPulledAt
              ? []
              : [
                  {
                    id: walletId,
                    user_id: userId,
                    display_name: 'A',
                    wallet_type: 'cash',
                    current_balance: 98.5,
                    initial_balance: 100,
                    is_active: true,
                    created_at: date,
                    updated_at: date,
                  },
                ],
            updated: [],
            deleted: [],
          },
        }),
      }),
      pushChanges: async ({ changes }) => {
        pushed.push(formatPayloadForSupabase(changes));
      },
    });
  const pushed: ReturnType<typeof formatPayloadForSupabase>[] = [];
  await sync();
  const wallet = await database.get<Wallet>('wallets').find(walletId);
  expect(wallet.currentBalance).toBe(98.5);
  await database.write(async () => {
    await wallet.update(w => {
      w.currentBalance -= 0.5;
    });
    await database.get<Transaction>('transactions').create(t => {
      t._raw.id = '40000000-0000-4000-8000-000000000001';
      t.walletId = walletId;
      t.userId = userId;
      t.amount = 0.5;
      t.type = 'expense';
      t.date = date;
    });
  });
  await sync();
  expect(pushed).toHaveLength(1);
  expect(pushed[0].transactions.created[0]).toMatchObject({
    amount: 0.5,
    wallet_id: walletId,
    date: '2026-01-01T00:00:00.000Z',
    category_id: null,
  });
  expect(pushed[0].wallets.updated[0].current_balance).toBe(98);
});
