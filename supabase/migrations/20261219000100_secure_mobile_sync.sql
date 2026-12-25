-- Phase 1A. Preserve the five WatermelonDB collections and RPC signatures.
-- Revoke both explicit Supabase grants and the PostgreSQL PUBLIC default.
revoke all on table public.wallets, public.categories, public.transactions,
  public.installments, public.installment_items, public.transaction_inbox,
  public.devices, public.users from public, anon;
revoke truncate, references, trigger on table public.wallets, public.categories,
  public.transactions, public.installments, public.installment_items,
  public.transaction_inbox, public.devices, public.users from authenticated;
revoke execute on function
  public.adjust_wallet_balance(uuid, numeric), public.check_allowed_email(),
  public.fn_maintain_wallet_balance(), public.get_category_stats(integer, integer),
  public.get_finance_overview(timestamptz, text), public.handle_new_user(),
  public.rls_auto_enable(), public.skip_duplicate_bank_notification(),
  public.transfer_money(uuid, uuid, numeric, text), public.update_modified_column(),
  public.pull_data(bigint), public.push_data(jsonb) from public, anon;

-- Keep the existing authenticated grants on the application RPCs.
alter default privileges for role postgres in schema public
  revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon;

-- Also protect direct writes from the application and privileged writers.
-- Single-column FKs alone do not check that both rows have the same owner.
create function public.check_finance_ownership() returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid;
  source_id uuid;
  destination_id uuid;
  category uuid;
  linked_tx uuid;
begin
  if tg_table_name = 'installment_items' then
    select user_id into owner_id from public.installments where id = new.installment_id;
    linked_tx := new.transaction_id;
  else
    owner_id := new.user_id;
    if tg_table_name = 'transaction_inbox' then
      source_id := new.suggested_wallet_id;
      destination_id := new.suggested_to_wallet_id;
      category := new.suggested_category_id;
      linked_tx := new.transaction_id;
    elsif tg_table_name = 'transactions' then
      source_id := new.wallet_id;
      destination_id := new.to_wallet_id;
      category := new.category_id;
    else
      source_id := new.wallet_id;
    end if;
  end if;

  if owner_id is null
    or (source_id is not null and not exists (
      select 1 from public.wallets where id = source_id and user_id = owner_id))
    or (destination_id is not null and not exists (
      select 1 from public.wallets where id = destination_id and user_id = owner_id))
    or (category is not null and not exists (
      select 1 from public.categories where id = category and user_id = owner_id))
    or (linked_tx is not null and not exists (
      select 1 from public.transactions where id = linked_tx and user_id = owner_id))
  then
    raise exception 'Invalid finance reference' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_finance_ownership() from public, anon, authenticated;

create trigger check_transaction_owner before insert or update on public.transactions
  for each row execute function public.check_finance_ownership();
create trigger check_inbox_owner before insert or update on public.transaction_inbox
  for each row execute function public.check_finance_ownership();
create trigger check_installment_owner before insert or update on public.installments
  for each row execute function public.check_finance_ownership();
create trigger check_item_owner before insert or update on public.installment_items
  for each row execute function public.check_finance_ownership();

-- A cursor is an opaque, safe JS integer. Start above old millisecond
-- timestamps, so upgrading a previously synced client pulls one full snapshot.
-- A transaction holds the owner's counter row until commit. A sequence alone
-- would let a later writer commit first and skip an earlier uncommitted change.
create table public.mobile_sync_clocks (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null
);
create table public.mobile_sync_changes (
  user_id uuid not null references auth.users(id) on delete cascade,
  collection text not null,
  record_id uuid not null,
  first_revision bigint not null,
  revision bigint not null,
  removed boolean not null,
  primary key(user_id,collection,record_id)
);
create index mobile_sync_since on public.mobile_sync_changes(user_id,revision);
alter table public.mobile_sync_clocks enable row level security;
alter table public.mobile_sync_changes enable row level security;
revoke all on public.mobile_sync_clocks,public.mobile_sync_changes from public,anon,authenticated;
grant select on public.mobile_sync_clocks,public.mobile_sync_changes to authenticated;
create policy read_own_clock on public.mobile_sync_clocks for select to authenticated using (user_id=auth.uid());
create policy read_own_changes on public.mobile_sync_changes for select to authenticated using (user_id=auth.uid());

-- Distinguish the restorable trash from a permanent removal. Existing deleted
-- records retain their previous behavior unless restored explicitly.
alter table public.transactions add column in_trash boolean not null default false;

create function public.track_mobile_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid;
  row_id uuid;
  rev bigint;
  removed boolean := tg_op='DELETE';
begin
  if tg_op='DELETE' then
    row_id:=old.id;
    if tg_table_name='installment_items' then
      -- Parent may already be gone in a cascading delete.
      select c.user_id into owner_id from public.mobile_sync_changes c
        where c.collection='installment_items' and c.record_id=row_id and not c.removed;
    else
      owner_id:=old.user_id;
    end if;
  else
    row_id:=new.id;
    if tg_table_name='installment_items' then
      select user_id into owner_id from public.installments where id=new.installment_id;
    else
      owner_id:=new.user_id;
      removed:=new.deleted_at is not null;
      if tg_table_name='transactions' then
        removed:=removed and not new.in_trash;
      end if;
    end if;
  end if;
  if owner_id is null or not exists (select 1 from auth.users where id=owner_id) then
    return null;
  end if;
  insert into public.mobile_sync_clocks as clock(user_id,revision)
    values(owner_id,4000000000001)
    on conflict(user_id) do update set revision=clock.revision+1
    returning revision into rev;
  insert into public.mobile_sync_changes(user_id,collection,record_id,first_revision,revision,removed)
    values(owner_id,tg_table_name,row_id,rev,rev,removed)
    on conflict(user_id,collection,record_id) do update set revision=excluded.revision,
      removed=excluded.removed;
  return null;
end;
$$;
revoke all on function public.track_mobile_change() from public,anon,authenticated;

-- Install triggers before seeding. DDL locks prevent a gap during migration.
do $$
declare tbl text;
begin
  foreach tbl in array array['wallets','categories','transactions','installments','installment_items'] loop
    execute format('create trigger zz_track_mobile_change after insert or update or delete on public.%I
      for each row execute function public.track_mobile_change()',tbl);
  end loop;
end;
$$;
insert into public.mobile_sync_changes(user_id,collection,record_id,first_revision,revision,removed)
select owner_id,collection,id,4000000000000,4000000000000,removed from (
  select user_id as owner_id,'wallets' as collection,id,deleted_at is not null as removed from public.wallets
  union all select user_id,'transactions',id,deleted_at is not null from public.transactions
  union all select user_id,'categories',id,deleted_at is not null from public.categories
  union all select user_id,'installments',id,deleted_at is not null from public.installments
  union all select p.user_id,'installment_items',i.id,false from public.installment_items i
    join public.installments p on p.id=i.installment_id
) existing where owner_id is not null;

-- STABLE keeps the clock, change index and all five collections on one snapshot.
create function public.pull_mobile_data(p_expected_user uuid,last_pulled_at bigint) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  head bigint;
  since bigint;
  result jsonb;
begin
  if owner_id is null or p_expected_user is distinct from owner_id then
    raise insufficient_privilege;
  end if;
  head := coalesce((select revision from public.mobile_sync_clocks where user_id=owner_id),4000000000000);
  since := case when last_pulled_at between 4000000000000 and head then last_pulled_at else 0 end;

  with changed as materialized (
    select collection,record_id,first_revision,removed from public.mobile_sync_changes
      where user_id=owner_id and revision>since
  ), records as (
    select c.collection,c.record_id,c.first_revision,c.removed,
      case c.collection
        when 'wallets' then (select to_jsonb(r) from (
          select id,user_id,display_name,wallet_type,initial_balance,current_balance,credit_limit,
            statement_day,payment_due_day,is_active,created_at,updated_at,deleted_at
          from public.wallets where id=c.record_id and user_id=owner_id) r)
        when 'categories' then (select to_jsonb(r) from (
          select id,user_id,name,"limit",icon,color,created_at,updated_at,deleted_at
          from public.categories where id=c.record_id and user_id=owner_id) r)
        when 'transactions' then (select to_jsonb(r) from (
          select id,user_id,wallet_id,to_wallet_id,category_id,amount,type,date,note,created_at,updated_at,deleted_at
          from public.transactions where id=c.record_id and user_id=owner_id) r)
        when 'installments' then (select to_jsonb(r) from (
          select id,user_id,wallet_id,name,total_amount,fee_amount,tenure_months,start_date,status,
            created_at,updated_at,deleted_at
          from public.installments where id=c.record_id and user_id=owner_id) r)
        when 'installment_items' then (select to_jsonb(r) from (
          select id,installment_id,transaction_id,due_date,amount,period_number,status,created_at,updated_at
          from public.installment_items where id=c.record_id and exists (
            select 1 from public.installments p where p.id=installment_id and p.user_id=owner_id)) r)
      end as payload
    from changed c
  ), formatted as materialized (
    select collection,record_id,first_revision,removed,
      (select jsonb_object_agg(k,case
        when k in ('created_at','updated_at','deleted_at','date','due_date','start_date') and v<>'null'::jsonb
          then to_jsonb(floor(extract(epoch from (v#>>'{}')::timestamptz)*1000)::bigint)
        else v end) from jsonb_each(payload) kv(k,v)) as data
    from records
  ), grouped as (
    select names.name, jsonb_build_object(
      'created',coalesce(jsonb_agg(f.data) filter (where not f.removed and f.first_revision>since),'[]'::jsonb),
      'updated',coalesce(jsonb_agg(f.data) filter (where not f.removed and f.first_revision<=since),'[]'::jsonb),
      'deleted',coalesce(jsonb_agg(f.record_id) filter (where f.removed),'[]'::jsonb)
    ) as batch
    from (values ('transactions'),('wallets'),('categories'),('installments'),('installment_items')) names(name)
    left join formatted f on f.collection=names.name group by names.name
  )
  select jsonb_object_agg(name,batch) into result from grouped;
  return jsonb_build_object('changes',result,'timestamp',head);
end;
$$;

create or replace function public.pull_data(last_pulled_at bigint) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select public.pull_mobile_data(auth.uid(),last_pulled_at) $$;

create or replace function public.push_data(changes jsonb) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  collection text;
  batch jsonb;
  rows_to_write jsonb;
  deleted_ids uuid[];
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if jsonb_typeof(changes) is distinct from 'object'
    or changes - array['wallets','categories','transactions','installments','installment_items'] <> '{}'::jsonb then
    raise exception 'Invalid sync collection' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||owner_id::text,0));
  -- Parents first. All writes are subject to RLS, including ON CONFLICT.
  foreach collection in array array['wallets','categories','transactions','installments','installment_items']
  loop
    batch := changes -> collection;
    if batch is null then continue; end if;
    if jsonb_typeof(batch) <> 'object'
      or batch - array['created','updated','deleted'] <> '{}'::jsonb
      or coalesce(jsonb_typeof(batch->'created'),'array') <> 'array'
      or coalesce(jsonb_typeof(batch->'updated'),'array') <> 'array'
      or coalesce(jsonb_typeof(batch->'deleted'),'array') <> 'array' then
      raise exception 'Invalid sync batch' using errcode = '22023';
    end if;
    rows_to_write := coalesce(batch->'created','[]'::jsonb) || coalesce(batch->'updated','[]'::jsonb);
    if exists (select 1 from jsonb_array_elements(rows_to_write) r
               where jsonb_typeof(r) <> 'object' or r->>'id' is null
                 or (r ? 'user_id' and (r->>'user_id')::uuid is distinct from owner_id)) then
      raise exception 'Invalid sync owner or record' using errcode = '42501';
    end if;
    deleted_ids := array(select value::uuid from jsonb_array_elements_text(batch->'deleted'));

    case collection
    when 'wallets' then
      -- A new offline wallet may already include movements from this batch.
      -- Only the initial balance is authoritative here. The ledger trigger applies the rest.
      insert into public.wallets (id,user_id,display_name,wallet_type,initial_balance,current_balance,
                                  credit_limit,statement_day,payment_due_day,is_active,deleted_at)
      select id,owner_id,display_name,wallet_type,coalesce(initial_balance,0),coalesce(initial_balance,0),
             credit_limit,statement_day,payment_due_day,coalesce(is_active,true),deleted_at
      from jsonb_populate_recordset(null::public.wallets, rows_to_write)
      on conflict (id) do update set
        display_name=excluded.display_name, wallet_type=excluded.wallet_type,
        credit_limit=excluded.credit_limit, statement_day=excluded.statement_day,
        payment_due_day=excluded.payment_due_day, is_active=excluded.is_active,
        deleted_at=excluded.deleted_at;
      update public.wallets set deleted_at=now()
        where user_id=owner_id and id=any(deleted_ids) and deleted_at is null;
    when 'categories' then
      insert into public.categories (id,user_id,name,"limit",icon,color,deleted_at)
      select id,owner_id,name,"limit",icon,color,deleted_at
      from jsonb_populate_recordset(null::public.categories, rows_to_write)
      on conflict (id) do update set name=excluded.name, "limit"=excluded."limit",
        icon=excluded.icon, color=excluded.color, deleted_at=excluded.deleted_at;
      update public.categories set deleted_at=now()
        where user_id=owner_id and id=any(deleted_ids) and deleted_at is null;
    when 'transactions' then
      insert into public.transactions (id,user_id,category_id,amount,type,note,date,wallet_id,to_wallet_id,deleted_at,updated_at,in_trash)
      select id,owner_id,category_id,amount,type,note,date,wallet_id,to_wallet_id,deleted_at,now(),deleted_at is not null
      from jsonb_populate_recordset(null::public.transactions, rows_to_write)
      on conflict (id) do update set category_id=excluded.category_id, amount=excluded.amount,
        type=excluded.type, note=excluded.note, date=excluded.date, wallet_id=excluded.wallet_id,
        to_wallet_id=excluded.to_wallet_id, deleted_at=excluded.deleted_at, in_trash=excluded.in_trash;
      update public.transactions set deleted_at=coalesce(deleted_at,now()),in_trash=false
        where user_id=owner_id and id=any(deleted_ids) and (deleted_at is null or in_trash);
    when 'installments' then
      insert into public.installments (id,user_id,wallet_id,name,total_amount,fee_amount,tenure_months,start_date,status,deleted_at)
      select id,owner_id,wallet_id,name,total_amount,fee_amount,tenure_months,start_date,coalesce(status,'ACTIVE'),deleted_at
      from jsonb_populate_recordset(null::public.installments, rows_to_write)
      on conflict (id) do update set wallet_id=excluded.wallet_id, name=excluded.name,
        total_amount=excluded.total_amount, fee_amount=excluded.fee_amount, tenure_months=excluded.tenure_months,
        start_date=excluded.start_date, status=excluded.status, deleted_at=excluded.deleted_at, updated_at=now();
      update public.installments set deleted_at=now(),updated_at=now()
        where user_id=owner_id and id=any(deleted_ids) and deleted_at is null;
    when 'installment_items' then
      if cardinality(deleted_ids)>0 then
        raise exception 'Installment items have no soft-delete column' using errcode = '22023';
      end if;
      insert into public.installment_items (id,installment_id,transaction_id,amount,period_number,status,due_date)
      select id,installment_id,transaction_id,amount,period_number,coalesce(status,'PENDING'),due_date
      from jsonb_populate_recordset(null::public.installment_items, rows_to_write)
      on conflict (id) do update set installment_id=excluded.installment_id,
        transaction_id=excluded.transaction_id, amount=excluded.amount, period_number=excluded.period_number,
        status=excluded.status, due_date=excluded.due_date, updated_at=now();
    end case;
  end loop;
end;
$$;
grant execute on function public.pull_data(bigint), public.push_data(jsonb) to authenticated;

-- Reject a request queued for an account other than the current JWT owner.
create function public.push_mobile_data(p_expected_user uuid,changes jsonb,last_pulled_at bigint)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if auth.uid() is null or p_expected_user is distinct from auth.uid() then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||p_expected_user::text,0));
  if last_pulled_at is null or exists (
    select 1 from public.mobile_sync_changes c
    where c.user_id=p_expected_user and c.revision>last_pulled_at and (
      exists(select 1 from jsonb_array_elements(coalesce(changes->c.collection->'created','[]') ||
        coalesce(changes->c.collection->'updated','[]')) r where r->>'id'=c.record_id::text)
      or (changes->c.collection->'deleted') ? c.record_id::text
    )
  ) then
    raise exception 'Pull again before pushing' using errcode='40001';
  end if;
  perform public.push_data(changes);
end;
$$;
revoke all on function public.pull_mobile_data(uuid,bigint), public.push_mobile_data(uuid,jsonb,bigint)
  from public,anon;
grant execute on function public.pull_mobile_data(uuid,bigint), public.push_mobile_data(uuid,jsonb,bigint)
  to authenticated;

-- Keep the older adjustment RPC consistent with the offline ledger.
create or replace function public.adjust_wallet_balance(p_wallet_id uuid,p_real_amount numeric)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  w public.wallets%rowtype;
  delta numeric;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_real_amount is null or abs(p_real_amount)>9007199254740.991 or
      round(p_real_amount,3)<>p_real_amount then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||auth.uid()::text,0));
  select * into w from public.wallets where id=p_wallet_id and user_id=auth.uid()
    and deleted_at is null for update;
  if not found or w.current_balance is null then raise insufficient_privilege; end if;
  delta:=p_real_amount-w.current_balance;
  if delta<>0 then
    insert into public.transactions(user_id,wallet_id,amount,type,note,date,updated_at)
    values(w.user_id,w.id,abs(delta),
      case when (delta>0)=(w.wallet_type='credit') then 'expense' else 'income' end,
      'Cân đối số dư · '||w.display_name,now(),now());
  end if;
  return true;
end;
$$;
