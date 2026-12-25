import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { type BankSuggestion, handleWebhook } from './handler.ts';

function serviceClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

async function consume(hash: string) {
  const { data, error } = await serviceClient().rpc(
    'consume_webhook_credential',
    { p_key_hash: hash },
  );
  if (error) throw error;
  return data;
}

async function saveSuggestion(
  suggestion: BankSuggestion,
  category: string | null,
) {
  const supabase = serviceClient();
  const walletName = suggestion.sender_app === 'MBBank'
    ? (Deno.env.get('BANK_WEBHOOK_MBBANK_WALLET') || 'MBBANK\\_9999')
    : suggestion.sender_app;
  let walletId: string | null = null;
  // A withdrawal needs the user to identify both wallets.
  if (walletName && suggestion.parsed_type !== 'transfer') {
    const { data, error } = await supabase.from('wallets').select('id')
      .eq('user_id', suggestion.user_id).eq('is_active', true)
      .is('deleted_at', null).ilike('display_name', walletName).limit(2);
    if (error) throw error;
    if (data.length === 1) walletId = data[0].id;
  }
  let categoryId: string | null = null;
  if (category) {
    const { data: categories, error: categoryError } = await supabase
      .from('categories').select('id').eq('user_id', suggestion.user_id)
      .is('deleted_at', null).ilike('name', category).limit(2);
    if (categoryError) throw categoryError;
    if (categories.length === 1) categoryId = categories[0].id;
  }

  const { data, error } = await supabase.from('transaction_inbox')
    .insert({
      ...suggestion,
      suggested_wallet_id: walletId,
      suggested_category_id: categoryId,
    }).select('id,status').maybeSingle();
  if (error) throw error;
  return data;
}

Deno.serve((req: Request) =>
  handleWebhook(req, {
    consume,
    secret: Deno.env.get('BANK_WEBHOOK_SECRET'),
    owner: Deno.env.get('BANK_WEBHOOK_USER_ID'),
  }, saveSuggestion)
);
