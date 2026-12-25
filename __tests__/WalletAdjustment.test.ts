import { Database } from '@nozbe/watermelondb';
import LokiJSAdapter from '@nozbe/watermelondb/adapters/lokijs';
import { accountDatabase } from '../src/models';
import schema from '../src/models/schema';
import Wallet from '../src/models/Wallet';
import Transaction from '../src/models/Transaction';
import { updateWallet } from '../src/services/watermelondb/wmWallet.service';
jest.mock('../src/models', () => ({ accountDatabase: jest.fn() }));
jest.mock('../src/locales', () => ({ t: (key: string) => key }));
jest.mock('../src/services/sync/syncDataSupabase', () => ({
  syncData: jest.fn().mockResolvedValue(true),
}));
jest.mock('uuid', () => ({ v4: () => '10000000-0000-4000-8000-000000000001' }));

test.each([
  ['cash', 1200, 'income'],
  ['cash', 900, 'expense'],
  ['credit', 1200, 'expense'],
  ['credit', 999.999, 'income'],
] as const)(
  'manual %s correction to %s is one %s ledger entry',
  async (type, target, direction) => {
    const db = new Database({
      adapter: new LokiJSAdapter({
        schema,
        useWebWorker: false,
        useIncrementalIndexedDB: false,
        extraLokiOptions: { autosave: false },
      }),
      modelClasses: [Wallet, Transaction],
    });
    (accountDatabase as jest.Mock).mockReturnValue(db);
    const wallet = await db.write(() =>
      db.get<Wallet>('wallets').create(w => {
        w.userId = 'owner';
        w.currentBalance = 1000;
        w.walletType = type;
      }),
    );
    await updateWallet(wallet, { currentBalance: target });
    await updateWallet(wallet, {
      currentBalance: target,
      displayName: 'unchanged',
    });
    expect(wallet.currentBalance).toBe(target);
    const rows = await db.get<Transaction>('transactions').query().fetch();
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe(direction);
    expect(rows[0].amount).toBe(
      Math.abs(Math.round(1000 * target) - 1000000) / 1000,
    );
    expect(rows[0].walletId).toBe(wallet.id);
  },
);
