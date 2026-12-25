import { Database } from '@nozbe/watermelondb';
import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';
import schema from './schema';
import Transaction from './Transaction';
import Category from './Category';
import Wallet from './Wallet';
import Installment from './Installment';
import InstallmentItem from './InstallmentItem';
import migrations from './migrations';
import { accountFile, importAccount, importKey } from './accountDatabase';

const modelClasses = [
  Transaction,
  Wallet,
  Category,
  Installment,
  InstallmentItem,
];
const opened = new Map<string, Promise<Database>>();
let legacy: Promise<Database> | undefined;
let owner: string | null = null;
let generation = 0;
// Live binding used by the synchronous observable factories. The account
// navigator only mounts after activation. Async operations capture their DB.
export let database: Database;
export type AppDatabase = Database;

async function open(dbName: string) {
  const adapter = new SQLiteAdapter({ schema, migrations, dbName, jsi: true });
  await adapter.initializingPromise;
  return new Database({ adapter, modelClasses });
}

async function prepare(userId: string) {
  const db = await open(accountFile(userId));
  const marker = await db.adapter.getLocal(importKey);
  if (marker && marker !== userId) throw new Error('Unexpected database owner');
  if (!marker) {
    legacy ??= open('watermelon').catch(error => {
      legacy = undefined;
      throw error;
    });
    await importAccount(await legacy, db, userId);
  }
  return db;
}

export async function activateDatabase(userId: string) {
  const token = ++generation;
  if (!opened.has(userId)) {
    opened.set(
      userId,
      prepare(userId).catch(error => {
        opened.delete(userId);
        throw error;
      }),
    );
  }
  const db = await opened.get(userId)!;
  if (token !== generation) throw new Error('Session changed');
  database = db;
  owner = userId;
}

export function detachDatabase() {
  generation++;
  owner = null;
}

export function accountDatabase(userId: string) {
  if (!userId || owner !== userId)
    throw new Error('Account database is not active');
  return database;
}
