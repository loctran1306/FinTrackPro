-- Round approved inbox amounts to the nearest thousand VND (minimum 1 = 1,000 VND)
-- so transactions match the app's rounded thousand-VND convention (e.g. 79994 -> 80).
create or replace function public.approve_inbox(
  p_inbox_id uuid,
  p_amount_vnd bigint,
  p_type text,
  p_wallet_id uuid,
  p_date timestamptz,
  p_note text,
  p_to_wallet_id uuid default null,
  p_category_id uuid default null,
  p_held_amount_vnd bigint default null,
  p_held_wallet_id uuid default null,
  p_held_note text default null
) returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  item public.transaction_inbox%rowtype;
  source public.wallets%rowtype;
  existing public.transactions%rowtype;
  amount_db numeric := greatest(1, round(p_amount_vnd::numeric / 1000, 0));
  held_db numeric := greatest(1, round(p_held_amount_vnd::numeric / 1000, 0));
  held_id uuid := extensions.uuid_generate_v5(p_inbox_id, 'held-transfer');
  has_held boolean := p_held_amount_vnd is not null;
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_type is null or p_type not in ('expense','income','transfer')
    or p_amount_vnd is null or p_amount_vnd not between 1 and 9007199254740991
    or p_wallet_id is null or p_date is null or not isfinite(p_date)
    or (p_type = 'transfer') <> (p_to_wallet_id is not null)
    or p_to_wallet_id = p_wallet_id
    or (p_type = 'expense') <> (p_category_id is not null)
    or has_held <> (p_held_wallet_id is not null)
    or has_held <> (p_held_note is not null)
    or (has_held and (p_type <> 'expense' or p_held_amount_vnd not between 1 and 9007199254740991))
  then
    raise exception 'Invalid inbox approval' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||owner_id::text,0));
  select * into item from public.transaction_inbox
    where id = p_inbox_id and user_id = owner_id for update;
  if not found or item.status is null or item.status not in ('pending','approved')
     or (item.status='approved' and item.transaction_id is distinct from item.id)
     or (item.status='pending' and item.transaction_id is not null) then
    raise exception 'Inbox changed' using errcode = 'P0001';
  end if;

  -- Replay after timeout, or finish a legacy insert whose status update failed.
  select * into existing from public.transactions
    where id = item.id and user_id = owner_id for update;
  if found then
    if existing.deleted_at is not null or
      (existing.amount,existing.type,existing.wallet_id,existing.to_wallet_id,
       existing.category_id,existing.date,existing.note) is distinct from
      (amount_db,p_type,p_wallet_id,p_to_wallet_id,p_category_id,p_date,p_note)
      or has_held is distinct from exists (
        select 1 from public.transactions where id=held_id and user_id=owner_id)
      or (has_held and not exists (
        select 1 from public.transactions where id=held_id and user_id=owner_id
          and type='transfer' and wallet_id=p_wallet_id and to_wallet_id=p_held_wallet_id
          and amount=held_db and date=p_date and category_id=p_category_id
          and note=p_held_note and deleted_at is null))
    then
      raise exception 'Conflicting inbox approval' using errcode = 'P0001';
    end if;
    if item.status = 'approved' then return item.id; end if;
  else
    if item.status <> 'pending' then
      raise exception 'Missing transaction' using errcode = 'P0001';
    end if;

    -- Lock all wallets in a consistent order before invoking the balance trigger.
    perform id from public.wallets
      where user_id=owner_id and id in (p_wallet_id,p_to_wallet_id,p_held_wallet_id)
        and is_active and deleted_at is null order by id for update;
    select * into source from public.wallets where id=p_wallet_id
      and user_id=owner_id and is_active and deleted_at is null;
    if not found
      or (p_to_wallet_id is not null and not exists (
        select 1 from public.wallets where id=p_to_wallet_id and user_id=owner_id
          and is_active and deleted_at is null))
      or (has_held and (source.wallet_type <> 'credit' or not exists (
        select 1 from public.wallets where id=p_held_wallet_id and user_id=owner_id
          and is_active and deleted_at is null and wallet_type='jar')))
    then
      raise exception 'Invalid wallet' using errcode = '42501';
    end if;
    if p_type='transfer' and source.wallet_type <> 'credit'
      and coalesce(source.current_balance,0) < amount_db then
      raise exception 'Insufficient balance' using errcode = '22023';
    end if;
    if p_category_id is not null then
      perform id from public.categories where id=p_category_id and user_id=owner_id
        and deleted_at is null for share;
      if not found then
        raise exception 'Invalid category' using errcode = '42501';
      end if;
    end if;

    insert into public.transactions
      (id,user_id,amount,type,wallet_id,to_wallet_id,category_id,date,note,updated_at)
      values (item.id,owner_id,amount_db,p_type,p_wallet_id,p_to_wallet_id,p_category_id,p_date,p_note,now());
    if has_held then
      insert into public.transactions
        (id,user_id,amount,type,wallet_id,to_wallet_id,category_id,date,note,updated_at)
        values (held_id,owner_id,held_db,'transfer',p_wallet_id,p_held_wallet_id,p_category_id,p_date,p_held_note,now());
    end if;
  end if;
  update public.transaction_inbox set status='approved', transaction_id=item.id
    where id=item.id and user_id=owner_id and status='pending';
  if not found then raise exception 'Inbox changed' using errcode = 'P0001'; end if;
  return item.id;
end;
$$;
