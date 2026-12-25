-- Phase 1C.1. Lock both transfer endpoints in the same order as approve_inbox.
-- The guards also cover legacy push_data, direct writes and restores.
create index transactions_active_destination on public.transactions(to_wallet_id)
  where deleted_at is null and to_wallet_id is not null;

create function public.guard_wallet_reference() returns trigger
language plpgsql security invoker set search_path='' as $$
declare w record;
begin
  for w in select id,deleted_at from public.wallets
    where user_id=new.user_id and id in (new.wallet_id,new.to_wallet_id) order by id for update
  loop
    if w.deleted_at is not null then
      raise exception 'Wallet removed' using errcode='23514';
    end if;
  end loop;
  return new;
end;
$$;
create trigger guard_wallet_reference before insert or update on public.transactions
  for each row when (new.deleted_at is null) execute function public.guard_wallet_reference();

create function public.guard_wallet_removal() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if old.deleted_at is not null and new.deleted_at is null then
    raise exception 'Cannot reopen a removed wallet' using errcode='23514';
  end if;
  if new.deleted_at is not null and old.deleted_at is null and exists (
    select from public.transactions where user_id=old.user_id and deleted_at is null
      and (wallet_id=old.id or to_wallet_id=old.id)
  ) then
    raise exception 'Wallet has active transactions' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger guard_wallet_removal before update of deleted_at on public.wallets
  for each row execute function public.guard_wallet_removal();
revoke all on function public.guard_wallet_reference(),public.guard_wallet_removal()
  from public,anon,authenticated;

-- An unresolved draft never participates in balances or reports. Its revision
-- is the ledger row (or tombstone) sent back to the client in the same commit.
create table public.mobile_sync_conflicts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  record_id uuid not null,
  kind text not null check (kind in ('transaction','adjustment','wallet')),
  revision bigint not null,
  draft jsonb not null,
  created_at timestamptz not null default now(),
  unique(user_id,kind,record_id)
);
alter table public.mobile_sync_conflicts enable row level security;
revoke all on public.mobile_sync_conflicts from public,anon,authenticated;
grant select,insert,delete on public.mobile_sync_conflicts to authenticated;
create policy own_conflicts on public.mobile_sync_conflicts to authenticated
  using(user_id=auth.uid()) with check(user_id=auth.uid());

-- Call only after publishing the corresponding change. Keep a whitelist of
-- fields and replace the review ID so a stale screen cannot accept a new draft.
create function public.record_mobile_conflict(p_kind text,p_record uuid,p_entry jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare
  rev bigint;
  details jsonb;
begin
  select revision into strict rev from public.mobile_sync_changes
    where user_id=auth.uid() and record_id=p_record
      and collection=case when p_kind='wallet' then 'wallets' else 'transactions' end;
  select jsonb_object_agg(k,v) into details from jsonb_each(p_entry) kv(k,v)
    where k in ('display_name','wallet_id','to_wallet_id','amount','type','category_id',
                'date','note','adjustment_target_vnd');
  delete from public.mobile_sync_conflicts
    where user_id=auth.uid() and record_id=p_record and kind=p_kind;
  insert into public.mobile_sync_conflicts(user_id,record_id,kind,revision,draft)
    values(auth.uid(),p_record,p_kind,rev,details);
end;
$$;

-- Return notices on pull, including when the HTTP push response was lost.
alter function public.pull_mobile_data(uuid,bigint) rename to pull_mobile_snapshot;
create function public.pull_mobile_data(p_expected_user uuid,last_pulled_at bigint) returns jsonb
language sql stable security invoker set search_path='' as $$
  select s || jsonb_build_object('conflicts',coalesce((
    select jsonb_agg(distinct kind) from public.mobile_sync_conflicts
    where user_id=auth.uid() and revision>case when last_pulled_at between 4000000000000
      and (s->>'timestamp')::bigint then last_pulled_at else 0 end
  ),'[]'::jsonb))
  from public.pull_mobile_snapshot(p_expected_user,last_pulled_at) s
$$;

create or replace function public.push_mobile_data(p_expected_user uuid,changes jsonb,last_pulled_at bigint)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  action text;
  entry jsonb;
  deferred_rows jsonb:='[]';
  refused uuid[];
  tx_id uuid;
  w public.wallets%rowtype;
begin
  if auth.uid() is null or p_expected_user is distinct from auth.uid() then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||p_expected_user::text,0));
  if last_pulled_at is null or exists (
    select 1 from public.mobile_sync_changes c
    where c.user_id=p_expected_user and c.revision>last_pulled_at and (
      exists(select 1 from jsonb_array_elements(coalesce(changes->c.collection->'created','[]') ||
        coalesce(changes->c.collection->'updated','[]')) r where (r->>'id')::uuid=c.record_id)
      or (changes->c.collection->'deleted') ? c.record_id::text
    )
  ) then
    raise exception 'Pull again before pushing' using errcode='40001';
  end if;

  -- Delay wallet deletion until after any same-batch moves or trash operations.
  -- Lock existing references before deciding which transactions need review.
  perform id from public.wallets where user_id=p_expected_user and id in (
    select value::uuid from jsonb_array_elements_text(changes#>'{wallets,deleted}')
    union all
    select unnest(array[(r->>'wallet_id')::uuid,(r->>'to_wallet_id')::uuid])
      from jsonb_array_elements(coalesce(changes#>'{transactions,created}','[]') ||
                                 coalesce(changes#>'{transactions,updated}','[]')) r
  ) order by id for update;

  foreach action in array array['created','updated'] loop
    if changes->'transactions'->action is null then continue; end if;
    select array_agg((r->>'id')::uuid),deferred_rows || coalesce(jsonb_agg(r),'[]')
      into refused,deferred_rows
      from jsonb_array_elements(changes->'transactions'->action) r
      where r->>'deleted_at' is null and exists (
        select from public.mobile_sync_changes where user_id=p_expected_user
          and collection='wallets' and removed
          and record_id in ((r->>'wallet_id')::uuid,(r->>'to_wallet_id')::uuid)
      );
    if refused is not null then
      changes:=jsonb_set(changes,array['transactions',action],(
        select coalesce(jsonb_agg(r),'[]') from jsonb_array_elements(changes->'transactions'->action) r
          where (r->>'id')::uuid is null or (r->>'id')::uuid<>all(refused)
      ));
    end if;
  end loop;
  perform public.push_data(changes #- '{wallets,deleted}');

  for entry in select value from jsonb_array_elements(deferred_rows) loop
    if (entry ? 'user_id' and (entry->>'user_id')::uuid is distinct from p_expected_user)
      or exists (select from unnest(array[(entry->>'wallet_id')::uuid,(entry->>'to_wallet_id')::uuid]) x
        where x is not null and not exists (select from public.mobile_sync_changes
          where record_id=x and collection='wallets' and user_id=p_expected_user))
    then raise insufficient_privilege; end if;
    tx_id:=(entry->>'id')::uuid;
    -- Re-emit the authoritative row on an edit. For a new draft emit only a
    -- tombstone, using the normal change trigger without ever posting money.
    update public.transactions set updated_at=now() where id=tx_id and user_id=p_expected_user;
    if not found then
      insert into public.transactions(id,user_id,wallet_id,category_id,type,amount,date,deleted_at)
        values(
          tx_id,
          p_expected_user,
          (select id from public.wallets where id=(entry->>'wallet_id')::uuid and user_id=p_expected_user),
          (entry->>'category_id')::uuid,
          entry->>'type',
          (entry->>'amount')::numeric,
          (entry->>'date')::timestamptz,
          now()
        );
      delete from public.transactions where id=tx_id and user_id=p_expected_user and deleted_at is not null;
    end if;
    perform public.record_mobile_conflict('transaction',tx_id,entry);
  end loop;

  for w in select * from public.wallets where user_id=p_expected_user and deleted_at is null
    and id in (select value::uuid from jsonb_array_elements_text(changes#>'{wallets,deleted}'))
    order by id for update
  loop
    if exists (select from public.transactions where user_id=p_expected_user and deleted_at is null
        and (wallet_id=w.id or to_wallet_id=w.id)) then
      -- Force a new revision to restore the locally deleted wallet on pull.
      update public.wallets set deleted_at=null where id=w.id;
      perform public.record_mobile_conflict('wallet',w.id,to_jsonb(w));
    else
      update public.wallets set deleted_at=now() where id=w.id;
    end if;
  end loop;
end;
$$;

-- Compare a whole wallet's corrections as one unit. Ordinary payments (even
-- ones entered offline AFTER the correction) must survive a reconciliation.
-- Every write and its version check share the same transaction and owner lock.
create or replace function public.push_mobile_adjustments(p_expected_user uuid, changes jsonb, last_pulled_at bigint)
returns boolean language plpgsql security invoker set search_path=''
as $$
declare
  corrections jsonb;
  regular jsonb;
  w public.wallets%rowtype;
  wid uuid;
  target numeric;
  net numeric;
  apply_delta boolean;
  wallet_removed boolean;
  conflict boolean := false;
  entry jsonb;
begin
  if auth.uid() is null or auth.uid() is distinct from p_expected_user then
    raise insufficient_privilege;
  end if;
  select jsonb_agg(r) filter (where r->>'adjustment_target_vnd' is not null),
    coalesce(jsonb_agg(r) filter (where r->>'adjustment_target_vnd' is null),'[]')
    into corrections,regular from jsonb_array_elements(changes#>'{transactions,created}') r;
  if corrections is null or exists (
    select 1 from jsonb_array_elements(corrections) r
    group by (r->>'id')::uuid having count(*)>1
  ) or exists (
    select from jsonb_array_elements(corrections) r
    where (r->>'user_id')::uuid is distinct from p_expected_user or r->>'wallet_id' is null
      or r->>'id' is null or r->>'type' is null or r->>'type' not in ('expense','income')
      or r->>'deleted_at' is not null or r->>'to_wallet_id' is not null
      or r->>'amount' is null or (r->>'amount')::numeric not between 0.001 and 9007199254740.991
      or round((r->>'amount')::numeric,3)<>(r->>'amount')::numeric
      or (r->>'adjustment_target_vnd') !~ '^[0-9]{1,16}$'
      or (r->>'adjustment_target_vnd')::bigint>9007199254740991
  ) then raise invalid_parameter_value; end if;

  -- The existing RPC checks for intervening wallet revisions and enforces
  -- ownership. It ignores client-side current_balance for existing wallets.
  perform public.push_mobile_data(p_expected_user,
    jsonb_set(changes,'{transactions,created}',regular),last_pulled_at);
  for wid in select distinct (r->>'wallet_id')::uuid from jsonb_array_elements(corrections) r order by 1 loop
    select * into w from public.wallets where user_id=p_expected_user and id=wid for update;
    wallet_removed:=not found or w.deleted_at is not null;
    if w.id is null and not exists (
      select from public.mobile_sync_changes c where c.user_id=p_expected_user
        and c.collection='wallets' and c.record_id=wid and c.removed
    ) then raise insufficient_privilege; end if;
    -- The final local balance includes later movements in the same batch.
    -- It is a comparison value, never assigned directly to the wallet.
    if wallet_removed then
      -- A remote deletion already removed the local wallet before push.
      target:=null;
    else
      select round((r->>'current_balance')::numeric,3) into strict target
      from jsonb_array_elements(coalesce(changes#>'{wallets,created}','[]') ||
                              coalesce(changes#>'{wallets,updated}','[]')) r
      where (r->>'id')::uuid=wid;
      if target is null or w.current_balance is null then raise invalid_parameter_value; end if;
      -- For a standalone request the submitted target must match the final
      -- wallet snapshot. Mixed batches can include movements after that target.
      if jsonb_array_length(corrections)=1 and jsonb_array_length(regular)=0
        and coalesce(jsonb_array_length(changes#>'{transactions,updated}'),0)=0
        and coalesce(jsonb_array_length(changes#>'{transactions,deleted}'),0)=0
        and target*1000<>(corrections#>>'{0,adjustment_target_vnd}')::bigint then
        raise invalid_parameter_value;
      end if;
    end if;
    if wallet_removed then
      apply_delta := false;
    else
      select sum(case when (r->>'type'='expense')=(w.wallet_type='credit')
        then (r->>'amount')::numeric else -(r->>'amount')::numeric end) into net
      from jsonb_array_elements(corrections) r
      where (r->>'wallet_id')::uuid=wid and not exists (
        select from public.mobile_sync_changes c where c.user_id=p_expected_user
          and c.collection='transactions' and c.record_id=(r->>'id')::uuid);
      if net is null then continue; end if;
      apply_delta := w.current_balance + net = target;
    end if;

    for entry in select r from jsonb_array_elements(corrections) r
      where (r->>'wallet_id')::uuid=wid and not exists (
        select from public.mobile_sync_changes c where c.user_id=p_expected_user
          and c.collection='transactions' and c.record_id=(r->>'id')::uuid)
    loop
      -- A skipped UUID becomes a tombstone. It never moves money or enters
      -- trash, and a lost response cannot turn the same request into a debit.
      insert into public.transactions (id,user_id,wallet_id,type,amount,date,note,deleted_at)
        values ((entry->>'id')::uuid,p_expected_user,w.id,entry->>'type',(entry->>'amount')::numeric,
                (entry->>'date')::timestamptz,entry->>'note',case when not apply_delta then now() end);
      if not apply_delta then
        -- Keep only the sync tombstone, including for reports that ignore
        -- deleted_at. This ID was inserted above in this very transaction.
        delete from public.transactions where id=(entry->>'id')::uuid and user_id=p_expected_user
          and deleted_at is not null and not in_trash;
        if wallet_removed or w.current_balance<>target then
          conflict:=true;
          perform public.record_mobile_conflict('adjustment',(entry->>'id')::uuid,entry);
        end if;
      end if;
    end loop;
  end loop;
  return conflict;
end;
$$;

-- Resolve only the reviewed version. Replaying a lost success is a no-op.
create function public.resolve_mobile_conflict(p_expected_user uuid,p_id uuid,
  p_wallet_id uuid default null,p_to_wallet_id uuid default null)
returns void language plpgsql security invoker set search_path='' as $$
declare
  item public.mobile_sync_conflicts%rowtype;
  transfer boolean;
  locked_count integer;
begin
  if auth.uid() is null or auth.uid() is distinct from p_expected_user then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mobile-sync:'||p_expected_user::text,0));
  select * into item from public.mobile_sync_conflicts
    where user_id=p_expected_user and id=p_id;
  if not found then return; end if;
  if p_wallet_id is not null then
    transfer:=item.draft->>'type'='transfer';
    if item.kind<>'transaction' or transfer is distinct from (p_to_wallet_id is not null)
      or p_wallet_id=p_to_wallet_id or (item.draft->>'amount')::numeric<=0 then
      raise invalid_parameter_value;
    end if;
    perform id from public.wallets where user_id=p_expected_user and is_active and deleted_at is null
      and id in (p_wallet_id,p_to_wallet_id) order by id for update;
    get diagnostics locked_count = row_count;
    if locked_count<>(case when transfer then 2 else 1 end) then
      raise invalid_parameter_value;
    end if;
    perform id from public.transactions where id=item.record_id and user_id=p_expected_user for update;
    if not exists(select from public.mobile_sync_changes where user_id=p_expected_user
      and collection='transactions' and record_id=item.record_id and revision=item.revision) then
      raise exception 'Transaction changed' using errcode='40001';
    end if;
    perform public.push_data(jsonb_build_object('transactions',jsonb_build_object('created',
      jsonb_build_array(item.draft || jsonb_build_object('id',item.record_id,'user_id',p_expected_user,
        'wallet_id',p_wallet_id,'to_wallet_id',p_to_wallet_id,'deleted_at',null)))));
  elsif p_to_wallet_id is not null then
    raise invalid_parameter_value;
  end if;
  delete from public.mobile_sync_conflicts where user_id=p_expected_user and id=p_id;
end;
$$;
revoke all on function public.pull_mobile_data(uuid,bigint),public.record_mobile_conflict(text,uuid,jsonb),
  public.resolve_mobile_conflict(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.pull_mobile_data(uuid,bigint),public.record_mobile_conflict(text,uuid,jsonb),
  public.resolve_mobile_conflict(uuid,uuid,uuid,uuid) to authenticated;
