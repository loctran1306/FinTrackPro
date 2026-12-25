import type { Database } from '@nozbe/watermelondb';
import type { SQLiteQuery } from '@nozbe/watermelondb/adapters/sqlite/type';
import { accountFile, importAccount } from '../src/models/accountDatabase';
import schema from '../src/models/schema';

// Use real SQLite for the SQL read and the atomic native batch. No platform
// modules, disk paths or live account data are needed.
const nativeSqlite = process.getBuiltinModule?.('node:sqlite');
const sqliteTest = nativeSqlite ? test : test.skip;
function sqlite() {
  const { DatabaseSync } = nativeSqlite;
  const sql = new DatabaseSync(':memory:');
  sql.exec('create table local_storage (key text primary key, value text)');
  for (const table of Object.values(schema.tables)) {
    const fields = Object.keys(table.columns)
      .map(n => '"' + n + '"')
      .join(',');
    sql.exec(
      'create table ' +
        table.name +
        ' (id primary key,_status,_changed,' +
        fields +
        ')',
    );
  }
  const db = {
    get: () => ({
      query: ({ sql: query, values }: { sql: string; values: string[] }) => ({
        unsafeFetchRaw: async () => sql.prepare(query).all(...values),
      }),
    }),
    adapter: {
      getLocal: async (key: string) =>
        sql.prepare('select value from local_storage where key=?').get(key)
          ?.value,
      unsafeExecute: async ({ sqls }: { sqls: SQLiteQuery[] }) => {
        sql.exec('begin');
        try {
          for (const [query, values] of sqls)
            sql.prepare(query).run(...(values as (string | number | null)[]));
          sql.exec('commit');
        } catch (err) {
          sql.exec('rollback');
          throw err;
        }
      },
    },
  } as unknown as Database;
  return { db, sql };
}

sqliteTest(
  'legacy SQLite import isolates owners, preserves offline writes and never inherits a shared cursor',
  async () => {
    const a = '10000000-0000-4000-8000-000000000001';
    const b = '10000000-0000-4000-8000-000000000002';
    const old = sqlite(),
      first = sqlite(),
      second = sqlite();
    expect(accountFile(a)).not.toBe(accountFile(b));
    expect(() => accountFile('../watermelon')).toThrow();
    old.sql.exec(`
    insert into local_storage values ('__watermelon_last_pulled_at','777');
    insert into wallets(id,user_id,_status,_changed) values ('A','${a}','updated','display_name'),('B','${b}','created','');
    insert into transactions(id,user_id,_status) values ('T','${a}','deleted');
    insert into installments(id,user_id,_status) values ('IA','${a}','created'),('IB','${b}','created');
    insert into installment_items(id,installment_id,_status) values ('PA','IA','created'),('PB','IB','created');
  `);
    await importAccount(old.db, first.db, a);
    await importAccount(old.db, second.db, b);
    await importAccount(old.db, first.db, a);
    await expect(importAccount(old.db, first.db, b)).rejects.toThrow();
    expect(
      first.sql.prepare('select id,_status,_changed from wallets').all(),
    ).toEqual([{ id: 'A', _status: 'updated', _changed: 'display_name' }]);
    expect(
      first.sql.prepare('select _status from transactions').get()?._status,
    ).toBe('deleted');
    expect(second.sql.prepare('select id from transactions').all()).toEqual([]);
    expect(second.sql.prepare('select id from wallets').all()).toEqual([
      { id: 'B' },
    ]);
    expect(first.sql.prepare('select id from installment_items').all()).toEqual(
      [{ id: 'PA' }],
    );
    expect(
      second.sql.prepare('select id from installment_items').all(),
    ).toEqual([{ id: 'PB' }]);
    expect(
      await first.db.adapter.getLocal('__watermelon_last_pulled_at'),
    ).toBeUndefined();
    expect(old.sql.prepare('select count(*) as n from wallets').get()?.n).toBe(
      2,
    );
    for (const entry of [first, second, old]) entry.sql.close();
  },
);

sqliteTest(
  'an interrupted import rolls back both copied rows and the owner marker',
  async () => {
    const owner = '10000000-0000-4000-8000-000000000003';
    const old = sqlite(),
      target = sqlite();
    old.sql.exec(
      `insert into wallets(id,user_id,_status) values ('W','${owner}','created')`,
    );
    target.sql.exec(
      "create trigger fail before insert on local_storage begin select raise(abort,'interrupted'); end",
    );
    await expect(importAccount(old.db, target.db, owner)).rejects.toThrow(
      'interrupted',
    );
    expect(target.sql.prepare('select id from wallets').all()).toEqual([]);
    target.sql.exec('drop trigger fail');
    await importAccount(old.db, target.db, owner);
    expect(target.sql.prepare('select id from wallets').all()).toEqual([
      { id: 'W' },
    ]);
    old.sql.close();
    target.sql.close();
  },
);
