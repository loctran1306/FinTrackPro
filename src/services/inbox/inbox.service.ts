import { store } from '@/store/store';
import { supabase } from '@/lib/supabase';
import i18n from '@/locales';
import { syncData } from '@/services/sync/syncDataSupabase';

export type InboxStatus = 'pending' | 'approved' | 'rejected';
export type InboxType = 'expense' | 'income' | 'transfer';
export interface InboxItem {
  id: string;
  user_id: string;
  raw_message: string;
  parsed_amount: number | null;
  parsed_type: InboxType | null;
  note: string | null;
  transaction_date: string | null;
  suggested_wallet_id: string | null;
  suggested_to_wallet_id: string | null;
  suggested_category_id: string | null;
  sender_app: string | null;
  status: InboxStatus;
  transaction_id: string | null;
  created_at: string;
}

export interface InboxApproval {
  amount: number;
  type: InboxType;
  note: string;
  date: string;
  walletId: string;
  toWalletId?: string;
  categoryId?: string;
  held?: { amount: number; walletId: string; note: string };
}

export type InboxPage = {
  rows: InboxItem[];
  hasMore: boolean;
  counts: Record<InboxStatus, number>;
};

export async function loadInbox(
  userId: string,
  status: InboxStatus,
  before?: InboxItem,
): Promise<InboxPage> {
  const { data, error } = await supabase.rpc('inbox_page', {
    p_expected_user: userId,
    p_status: status,
    p_before_at: before?.created_at ?? null,
    p_before_id: before?.id ?? null,
  });
  if (error || !data || !Array.isArray(data.rows))
    throw new Error(i18n.t('inbox.load_error'));
  return data;
}

export class InboxError extends Error {
  constructor(
    key:
      | 'inbox.sync_required'
      | 'inbox.changed'
      | 'inbox.invalid_details'
      | 'inbox.unavailable'
      | 'inbox.insufficient'
      | 'inbox.already_processed'
      | 'inbox.approval_error',
    readonly changed = false,
  ) {
    super(i18n.t(key));
  }
}

function reviewError(code?: string, message?: string) {
  if (code === 'P0001') return new InboxError('inbox.changed', true);
  if (code === '42501') return new InboxError('inbox.unavailable');
  if (code === '22023')
    return new InboxError(
      message === 'Insufficient balance'
        ? 'inbox.insufficient'
        : 'inbox.invalid_details',
    );
  return new InboxError('inbox.approval_error');
}

export async function rejectInbox(item: InboxItem) {
  const { data, error } = await supabase
    .from('transaction_inbox')
    .update({ status: 'rejected' })
    .eq('id', item.id)
    .eq('user_id', item.user_id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw reviewError(error.code, error.message);
  if (!data) throw new InboxError('inbox.already_processed', true);
}

export async function restoreInbox(item: InboxItem) {
  const { data, error } = await supabase
    .from('transaction_inbox')
    .update({ status: 'pending' })
    .eq('id', item.id)
    .eq('user_id', item.user_id)
    .eq('status', 'rejected')
    .is('transaction_id', null)
    .select('id')
    .maybeSingle();
  if (error) throw reviewError(error.code, error.message);
  if (!data) throw new InboxError('inbox.changed', true);
}

// The mobile forms use thousands of VND. The RPC accepts whole VND only.
export function toWholeVnd(amount: number): number {
  const vnd = Math.round(amount * 1000);
  if (
    !Number.isSafeInteger(vnd) ||
    vnd <= 0 ||
    Math.abs(vnd / 1000 - amount) > Number.EPSILON * amount
  ) {
    throw new InboxError('inbox.invalid_details');
  }
  return vnd;
}

export function toRoundedThousandVnd(amount: number): number {
  return Math.max(1000, Math.round(toWholeVnd(amount) / 1000) * 1000);
}

export async function approveInbox(item: InboxItem, value: InboxApproval) {
  if (
    !value.walletId ||
    (value.type === 'transfer' &&
      (!value.toWalletId || value.toWalletId === value.walletId))
  ) {
    throw new InboxError('inbox.invalid_details');
  }
  const { auth, global } = store.getState();
  if (auth.session?.user.id !== item.user_id)
    throw new InboxError('inbox.unavailable');
  if (!global.isSyncEnabled) throw new InboxError('inbox.sync_required');
  const { data, error } = await supabase.rpc('approve_inbox', {
    p_inbox_id: item.id,
    p_amount_vnd: toRoundedThousandVnd(value.amount),
    p_type: value.type,
    p_wallet_id: value.walletId,
    p_date: value.date,
    p_note: value.note,
    p_to_wallet_id: value.type === 'transfer' ? value.toWalletId : null,
    p_category_id: value.type === 'expense' ? value.categoryId ?? null : null,
    p_held_amount_vnd: value.held ? toRoundedThousandVnd(value.held.amount) : null,
    p_held_wallet_id: value.held?.walletId ?? null,
    p_held_note: value.held?.note ?? null,
  });
  if (error || data !== item.id) {
    throw reviewError(error?.code, error?.message);
  }
  // Once committed, a sync failure must not trigger another ledger insert.
  if (store.getState().auth.session?.user.id !== item.user_id) return false;
  try {
    return await syncData();
  } catch {
    return false;
  }
}
