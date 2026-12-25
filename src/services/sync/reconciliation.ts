import { Q } from '@nozbe/watermelondb';
import { supabase } from '@/lib/supabase';
import { accountDatabase } from '@/models';
import type Wallet from '@/models/Wallet';
import { store } from '@/store/store';
import { syncData } from './syncDataSupabase';

export type Conflict = {
  id: string;
  kind: 'wallet' | 'transaction' | 'adjustment';
  draft: {
    display_name?: string;
    amount?: number;
    adjustment_target_vnd?: number;
    type?: 'income' | 'expense' | 'transfer';
    date?: string;
    note?: string;
  };
};
export type WalletChoice = { id: string; name: string };
export type Resolution =
  | { action: 'dismiss' }
  | { action: 'post'; source: string; destination?: string };

function requireAccount(owner: string) {
  const { auth, global } = store.getState();
  if (auth.session?.user.id !== owner || !global.isSyncEnabled)
    throw new Error('Sync unavailable');
  return accountDatabase(owner);
}

export async function loadConflicts(owner: string) {
  const db = requireAccount(owner);
  const { data, error } = await supabase
    .from('mobile_sync_conflicts')
    .select('id,kind,draft')
    .eq('user_id', owner)
    .order('created_at', { ascending: true })
    .limit(50);
  if (error || !data) throw error ?? new Error('Missing conflicts');
  const wallets = await db
    .get<Wallet>('wallets')
    .query(
      Q.where('user_id', owner),
      Q.where('deleted_at', null),
      Q.where('is_active', true),
      Q.sortBy('display_name', Q.asc),
    )
    .fetch();
  if (requireAccount(owner) !== db) throw new Error('Session changed');
  return {
    rows: data as Conflict[],
    wallets: wallets.map(w => ({ id: w.id, name: w.displayName })),
  };
}

export async function resolveConflict(
  owner: string,
  item: Conflict,
  resolution: Resolution,
) {
  const db = requireAccount(owner);
  const post = resolution.action === 'post';
  if (
    post &&
    (item.kind !== 'transaction' ||
      !resolution.source ||
      (item.draft.type === 'transfer') !== !!resolution.destination ||
      resolution.destination === resolution.source)
  ) {
    throw new Error('Invalid wallet selection');
  }
  const { error } = await supabase.rpc('resolve_mobile_conflict', {
    p_expected_user: owner,
    p_id: item.id,
    p_wallet_id: post ? resolution.source : null,
    p_to_wallet_id: post ? resolution.destination ?? null : null,
  });
  if (error) throw error;
  if (requireAccount(owner) !== db) throw new Error('Session changed');
  return !post || syncData();
}
