import { Database, Q } from '@nozbe/watermelondb';
import type { SQLiteQuery } from '@nozbe/watermelondb/adapters/sqlite/type';
import schema from './schema';

export const importKey = 'owner_import_v1';

export function accountFile(owner: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(owner)) {
    throw new Error('Invalid account');
  }
  return 'fintrack_' + owner.toLowerCase().replace(/-/g, '');
}

// Copy the legacy rows before opening the new DB to observers. A normal
// Watermelon query omits pending deletions. Include _status and _changed so
// unsent edits survive, but never copy the shared sync cursor.
export async function importAccount(
  legacy: Database,
  target: Database,
  owner: string,
) {
  const marker = await target.adapter.getLocal(importKey);
  if (marker === owner) return;
  if (marker) throw new Error('Unexpected account database');
  const sqls: SQLiteQuery[] = [];
  for (const table of Object.values(schema.tables)) {
    const columns = [
      'id',
      '_status',
      '_changed',
      ...Object.keys(table.columns),
    ];
    const fields = columns.map(name => '"' + name + '"').join(',');
    const filter =
      table.name === 'installment_items'
        ? 'installment_id in (select id from installments where user_id = ?)'
        : 'user_id = ?';
    const rows = await legacy
      .get(table.name)
      .query(
        Q.unsafeSqlQuery(
          'select ' + fields + ' from "' + table.name + '" where ' + filter,
          [owner],
        ),
      )
      .unsafeFetchRaw();
    const insert =
      'insert into "' +
      table.name +
      '" (' +
      fields +
      ') values (' +
      columns.map(() => '?').join(',') +
      ')';
    for (const row of rows) {
      sqls.push([insert, columns.map(name => row[name] ?? null)]);
    }
  }
  // One native SQLite transaction. Retrying a failed import is safe.
  sqls.push([
    'insert into local_storage ("key","value") values (?,?)',
    [importKey, owner],
  ]);
  await target.adapter.unsafeExecute({ sqls });
}
