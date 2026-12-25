-- Only migration-seeded deletions lack a reliable distinction between trash
-- and purge. A later permanent deletion must win over an old offline copy.
create function public.legacy_restore_candidates(p_expected_user uuid, p_ids uuid[])
returns uuid[] language sql stable security invoker set search_path=''
as $$
  select coalesce(array_agg(c.record_id),'{}'::uuid[])
  from public.mobile_sync_changes c join public.transactions t on t.id=c.record_id and t.user_id=c.user_id
  where c.user_id=auth.uid() and c.user_id=p_expected_user and c.collection='transactions'
    and c.revision=4000000000000 and c.removed and t.deleted_at is not null and c.record_id=any(p_ids)
$$;

-- Compare a whole wallet's corrections as one unit. Ordinary payments (even
-- ones entered offline AFTER the correction) must survive a reconciliation.
-- Every write and its version check share the same transaction and owner lock.
create function public.push_mobile_adjustments(p_expected_user uuid, changes jsonb, last_pulled_at bigint)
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
    select * into strict w from public.wallets where user_id=p_expected_user and id=wid for update;
    -- The final local balance includes later movements in the same batch.
    -- It is a comparison value, never assigned directly to the wallet.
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
    select sum(case when (r->>'type'='expense')=(w.wallet_type='credit')
      then (r->>'amount')::numeric else -(r->>'amount')::numeric end) into net
    from jsonb_array_elements(corrections) r
    where (r->>'wallet_id')::uuid=wid and not exists (
      select from public.mobile_sync_changes c where c.user_id=p_expected_user
        and c.collection='transactions' and c.record_id=(r->>'id')::uuid);
    if net is null then continue; end if;
    apply_delta := w.deleted_at is null and w.current_balance + net = target;
    if not apply_delta and w.current_balance<>target then conflict:=true; end if;
    for entry in select r from jsonb_array_elements(corrections) r
      where (r->>'wallet_id')::uuid=wid and not exists (
        select from public.mobile_sync_changes c where c.user_id=p_expected_user
          and c.collection='transactions' and c.record_id=(r->>'id')::uuid)
    loop
      -- A skipped UUID becomes a tombstone. It never moves money or enters
      -- trash, and a lost response cannot turn the same request into a debit.
      insert into public.transactions (id,user_id,wallet_id,type,amount,date,note,deleted_at)
        values ((entry->>'id')::uuid,p_expected_user,wid,entry->>'type',(entry->>'amount')::numeric,
                (entry->>'date')::timestamptz,entry->>'note',case when not apply_delta then now() end);
      if not apply_delta then
        -- Keep only the sync tombstone, including for reports that ignore
        -- deleted_at. This ID was inserted above in this very transaction.
        delete from public.transactions where id=(entry->>'id')::uuid and user_id=p_expected_user
          and deleted_at is not null and not in_trash;
      end if;
    end loop;
  end loop;
  return conflict;
end;
$$;
revoke all on function public.legacy_restore_candidates(uuid,uuid[]),
  public.push_mobile_adjustments(uuid,jsonb,bigint) from public,anon;
grant execute on function public.legacy_restore_candidates(uuid,uuid[]),
  public.push_mobile_adjustments(uuid,jsonb,bigint) to authenticated;
