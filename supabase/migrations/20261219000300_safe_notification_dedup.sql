-- The webhook now stores only an allowlisted summary. Compare the digest
-- of the original NFC message, never two potentially identical summaries.
create index idx_inbox_safe_notification on public.transaction_inbox
  (user_id, (coalesce(sender_app,'')), (metadata->>'notification_hash'), created_at)
  where metadata->>'notification_hash' is not null;

create or replace function public.skip_duplicate_bank_notification() returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare
  sender text := coalesce(new.sender_app, '');
  message text := normalize(new.raw_message, NFC);
  digest text := new.metadata->>'notification_hash';
  earliest_match timestamptz := statement_timestamp() - interval '60 seconds';
begin
  if digest is null then
    -- Legacy writer during the staged rollout, including retries after rollback.
    digest := encode(sha256(convert_to(new.user_id::text || E'\n' || message, 'UTF8')), 'hex');
    if sender = 'MBBank' and message ~
      '[|]GD:[^|]+[0-9]{2}/[0-9]{2}/([0-9]{4}|[0-9]{2})[[:blank:]]+[0-9]{2}:[0-9]{2}(:[0-9]{2})?[[:space:]]*[|]SD:' then
      earliest_match := '-infinity';
    end if;
  elsif digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid notification digest' using errcode = '22023';
  elsif sender='MBBank' and new.metadata->>'dated_mb'='true' then
    earliest_match := '-infinity';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(new.user_id, sender, digest)::text, 0
  ));

  if exists (
    select 1 from public.transaction_inbox i
    where i.user_id = new.user_id and coalesce(i.sender_app,'') = sender
      and i.created_at >= earliest_match
      -- The title can distinguish an ATM withdrawal from a purchase with
      -- the same body. Cosmetic variations of the title remain retries.
      and coalesce(i.parsed_type,'expense') = coalesce(new.parsed_type,'expense')
      and i.metadata->>'notification_hash' = digest
  ) or exists (
    -- No backfill of historical raw messages. Compute only for legacy rows.
    select 1 from public.transaction_inbox i
    where i.user_id = new.user_id and coalesce(i.sender_app,'') = sender
      and i.created_at >= earliest_match and i.metadata->>'notification_hash' is null
      and coalesce(i.parsed_type,'expense') = coalesce(new.parsed_type,'expense')
      and encode(sha256(convert_to(i.user_id::text || E'\n' ||
          normalize(i.raw_message, NFC), 'UTF8')), 'hex') = digest
  ) then
    return null;
  end if;
  return new;
end;
$$;
