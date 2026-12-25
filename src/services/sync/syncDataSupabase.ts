import { Q, type Database } from '@nozbe/watermelondb';
import type Transaction from '@/models/Transaction';
import { toast } from '@/utils/toast';
import i18n from '@/locales';
import { synchronize } from '@nozbe/watermelondb/sync';
import { accountDatabase } from '@/models';
import { supabase } from '@/lib/supabase';
import NetInfo from '@react-native-community/netinfo';
import {
  formatPayloadForSupabase,
  formatPullDataFromSupabase,
} from '../watermelondb/helper/wmTime.helper';
import { store } from '@/store/store';

type Job = { pending: boolean; promise: Promise<boolean> };
const jobs = new WeakMap<Database, Job>();

// Watermelon applies remote deletions before collecting local writes. During
// the initial import only, protect explicit restores of pre-migration trash.
async function reconcileLegacyDeletes(
  db: Database,
  userId: string,
  deleted: string[],
) {
  const removed = new Set(deleted);
  const pending = await db
    .get<Transaction>('transactions')
    .query(
      Q.where('_status', 'updated'),
      Q.where('user_id', userId),
      Q.where('deleted_at', null),
    )
    .fetch();
  const ids = pending
    .filter(
      tx =>
        removed.has(tx.id) &&
        tx._raw._changed.split(',').includes('deleted_at'),
    )
    .map(tx => tx.id);
  if (!ids.length) return deleted;
  const { data, error } = await supabase.rpc('legacy_restore_candidates', {
    p_expected_user: userId,
    p_ids: ids,
  });
  if (error || !Array.isArray(data))
    throw error ?? new Error('Restore reconciliation failed');
  const confirmed = new Set(data);
  return deleted.filter(id => !confirmed.has(id));
}

export function syncData(): Promise<boolean> {
  const userId = store.getState().auth.session?.user.id;
  if (!userId) return Promise.resolve(false);
  let db: Database;
  try {
    db = accountDatabase(userId);
  } catch {
    return Promise.resolve(false);
  }
  const active = jobs.get(db);
  if (active) {
    active.pending = true;
    return active.promise;
  }
  const job: Job = { pending: false, promise: Promise.resolve(false) };
  jobs.set(db, job);
  job.promise = run(db, userId, job);
  return job.promise;
}

async function run(db: Database, userId: string, job: Job) {
  const current = () =>
    store.getState().auth.session?.user.id === userId &&
    store.getState().global.isSyncEnabled &&
    accountDatabase(userId) === db;
  let retries = 0;
  let warnedAdjustment = false;
  try {
    do {
      job.pending = false;
      if (!current()) return false;
      const network = await NetInfo.fetch();
      if (!network.isConnected || network.isInternetReachable === false)
        return false;
      try {
        await synchronize({
          database: db,
          pullChanges: async ({ lastPulledAt }) => {
            if (!current()) throw new Error('Session changed');
            const { data, error } = await supabase.rpc('pull_mobile_data', {
              p_expected_user: userId,
              last_pulled_at: lastPulledAt ?? 0,
            });
            if (error) throw error;
            if (!current()) throw new Error('Session changed');
            // The notice travels with the same cursor as the corrected row.
            // Show it before Watermelon advances the cursor, even on retry.
            const notices: string[] = data.conflicts ?? [];
            if (notices.some(kind => kind !== 'adjustment')) {
              toast.warning(i18n.t('reconciliation.warning'));
            } else if (!warnedAdjustment && notices.includes('adjustment')) {
              toast.warning(i18n.t('finance.adjustment_conflict'));
            }
            warnedAdjustment = false;
            const changes = formatPullDataFromSupabase(data.changes);
            if (!lastPulledAt && changes.transactions?.deleted?.length) {
              changes.transactions.deleted = await reconcileLegacyDeletes(
                db,
                userId,
                changes.transactions.deleted,
              );
              if (!current()) throw new Error('Session changed');
            }
            return {
              changes,
              timestamp: data.timestamp,
            };
          },
          pushChanges: async ({ changes, lastPulledAt }) => {
            if (!current()) throw new Error('Session changed');
            const payload = formatPayloadForSupabase(changes);
            const adjusting = payload.transactions?.created?.some(
              (row: { adjustment_target_vnd?: number }) =>
                row.adjustment_target_vnd != null,
            );
            const { data, error } = await supabase.rpc(
              adjusting ? 'push_mobile_adjustments' : 'push_mobile_data',
              {
                p_expected_user: userId,
                last_pulled_at: lastPulledAt,
                changes: payload,
              },
            );
            if (error) throw error;
            if (adjusting && data === true && current()) {
              warnedAdjustment = true;
              toast.warning(i18n.t('finance.adjustment_conflict'));
            }
            // Pull authoritative ledger balances even without Realtime.
            job.pending = true;
          },
          migrationsEnabledAtVersion: 1,
          sendCreatedAsUpdated: true,
        });
        retries = 0;
      } catch (error) {
        if ((error as { code?: string })?.code !== '40001' || retries++ >= 2)
          throw error;
        job.pending = true;
      }
    } while (job.pending);
    return current();
  } catch (error) {
    const { code, message } = (error ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    console.warn('Sync failed', {
      code: typeof code === 'string' ? code : undefined,
      message: typeof message === 'string' ? message : undefined,
    });
    return false;
  } finally {
    jobs.delete(db);
  }
}
