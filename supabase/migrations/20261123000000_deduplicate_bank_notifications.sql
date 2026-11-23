create index idx_transaction_inbox_notification_lookup
  on public.transaction_inbox (
    user_id, (coalesce(sender_app, '')), md5(normalize(raw_message, NFC)), created_at
  );

create function public.skip_duplicate_bank_notification() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  sender text := coalesce(new.sender_app, '');
  message text := normalize(new.raw_message, NFC);
  message_hash text := md5(message);
  earliest_match timestamptz := statement_timestamp() - interval '60 seconds';
begin
  -- Dated MBBank balance alerts identify a transaction even on a late retry.
  if sender = 'MBBank' and message ~
    '[|]GD:[^|]+[0-9]{2}/[0-9]{2}/([0-9]{4}|[0-9]{2})[[:blank:]]+[0-9]{2}:[0-9]{2}(:[0-9]{2})?[[:space:]]*[|]SD:' then
    earliest_match := '-infinity';
  end if;

  -- Wait for any in-flight insert of the same notification before looking it up.
  perform pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(new.user_id, sender, message_hash)::text, 0
  ));

  if exists (
    select 1
    from public.transaction_inbox as inbox
    where inbox.user_id = new.user_id
      and coalesce(inbox.sender_app, '') = sender
      and md5(normalize(inbox.raw_message, NFC)) = message_hash
      and inbox.created_at >= earliest_match
      and normalize(inbox.raw_message, NFC) = message
  ) then
    return null;
  end if;

  return new;
end;
$$;

create trigger skip_duplicate_bank_notification
before insert on public.transaction_inbox
for each row execute function public.skip_duplicate_bank_notification();
