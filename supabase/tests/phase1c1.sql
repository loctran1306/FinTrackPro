-- A second phone deleted an empty wallet before the first phone reconnected.
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare
  a uuid:='95000000-0000-4000-8000-000000000001';
  b uuid:='95000000-0000-4000-8000-000000000002';
  c uuid:='95000000-0000-4000-8000-000000000003';
  tx uuid:='96000000-0000-4000-8000-000000000001';
  correction uuid:='96000000-0000-4000-8000-000000000002';
  transfer uuid:='96000000-0000-4000-8000-000000000003';
  review_id uuid;
  rev bigint;
  delta jsonb;
  batch jsonb;
  payment jsonb:=jsonb_build_object('id',tx,'user_id',auth.uid(),'wallet_id',a,
    'amount',15,'type','expense','note','offline','date','2026-12-19');
begin
  assert not has_table_privilege('anon','public.mobile_sync_conflicts','select');
  assert not has_function_privilege('anon','public.pull_mobile_data(uuid,bigint)','execute');
  assert not has_function_privilege('anon','public.resolve_mobile_conflict(uuid,uuid,uuid,uuid)','execute');
  insert into public.wallets(id,user_id,display_name,wallet_type,initial_balance,current_balance)
    values(a,auth.uid(),'Removed','cash',100,100),(b,auth.uid(),'Kept','cash',100,100),
      (c,auth.uid(),'Bank','cash',20,20);
  perform public.push_data(jsonb_build_object('wallets',jsonb_build_object('deleted',jsonb_build_array(a))));
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  batch:=jsonb_build_object('transactions',jsonb_build_object('created',jsonb_build_array(payment)));
  begin
    perform public.push_data(batch);
    raise exception 'legacy write into removed wallet';
  exception when check_violation then null; end;
  perform public.push_mobile_data(auth.uid(),batch,rev);
  delta:=public.pull_mobile_data(auth.uid(),rev);
  assert delta->'conflicts' ? 'transaction';
  assert delta#>'{changes,transactions,deleted}' ? tx::text;
  assert not exists(select from public.transactions where id=tx);
  assert (select current_balance=100 from public.wallets where id=a);
  select id into strict review_id from public.mobile_sync_conflicts where record_id=tx;
  begin
    perform public.resolve_mobile_conflict(auth.uid(),review_id,a);
    raise exception 'reassigned to removed wallet';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.resolve_mobile_conflict('10000000-0000-4000-8000-000000000002',review_id,b);
    raise exception 'changed owner';
  exception when insufficient_privilege then null; end;
  perform public.resolve_mobile_conflict(auth.uid(),review_id,b);
  perform public.resolve_mobile_conflict(auth.uid(),review_id,b);
  assert (select current_balance=85 from public.wallets where id=b);
  assert (select wallet_id=b and note='offline' from public.transactions where id=tx);
  assert not exists(select from public.mobile_sync_conflicts where id=review_id);

  -- Opposite order. The client already marked B deleted locally.
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  perform public.push_mobile_data(auth.uid(),jsonb_build_object('wallets',jsonb_build_object('deleted',jsonb_build_array(b))),rev);
  delta:=public.pull_mobile_data(auth.uid(),rev);
  assert delta->'conflicts' ? 'wallet';
  assert delta#>>'{changes,wallets,updated,0,id}'=b::text;
  assert (select deleted_at is null from public.wallets where id=b);
  begin
    update public.wallets set deleted_at=now() where id=b;
    raise exception 'direct deletion accepted';
  exception when check_violation then null; end;

  -- An adjustment with no local wallet must not roll back unrelated writes.
  rev:=(delta->>'timestamp')::bigint;
  batch:=jsonb_build_object('wallets','{"created":[],"updated":[],"deleted":[]}'::jsonb,
    'categories','{"created":[{"id":"97000000-0000-4000-8000-000000000001","name":"independent"}]}'::jsonb,
    'transactions',jsonb_build_object('created',jsonb_build_array(
      payment || jsonb_build_object('id',correction,'amount',20,'type','income','adjustment_target_vnd',120000),
      payment || jsonb_build_object('id',transfer,'type','transfer','wallet_id',b,'to_wallet_id',a))));
  assert public.push_mobile_adjustments(auth.uid(),batch,rev);
  delta:=public.pull_mobile_data(auth.uid(),rev);
  assert delta->'conflicts' ?& array['adjustment','transaction'];
  assert delta#>'{changes,transactions,deleted}' ?& array[correction::text,transfer::text];
  assert exists(select from public.categories where id='97000000-0000-4000-8000-000000000001');
  assert not exists(select from public.transactions where id in (correction,transfer));
  assert public.pull_mobile_data(auth.uid(),(delta->>'timestamp')::bigint)->'conflicts'='[]'::jsonb;
  select id into strict review_id from public.mobile_sync_conflicts where record_id=transfer;
  begin
    perform public.resolve_mobile_conflict(auth.uid(),review_id,b,b);
    raise exception 'same transfer endpoints';
  exception when invalid_parameter_value then null; end;
  perform public.resolve_mobile_conflict(auth.uid(),review_id,b,c);
  assert (select current_balance=70 from public.wallets where id=b);
  assert (select current_balance=35 from public.wallets where id=c);
  begin
    update public.wallets set deleted_at=now() where id=c;
    raise exception 'transfer destination removed';
  exception when check_violation then null; end;
  -- Editing a posted expense to use a removed wallet must keep the posted
  -- version. A subsequent edit on another phone invalidates the draft.
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  perform public.push_mobile_data(auth.uid(),jsonb_build_object('transactions',
    jsonb_build_object('updated',jsonb_build_array(payment || '{"amount":17}'::jsonb))),rev);
  assert (select wallet_id=b and amount=15 from public.transactions where id=tx);
  select id into strict review_id from public.mobile_sync_conflicts where record_id=tx;
  update public.transactions set note='newer edit' where id=tx;
  begin
    perform public.resolve_mobile_conflict(auth.uid(),review_id,c);
    raise exception 'overwrote newer edit';
  exception when serialization_failure then null; end;
  assert (select wallet_id=b and note='newer edit' from public.transactions where id=tx);
  assert (select current_balance=70 from public.wallets where id=b);
  perform public.resolve_mobile_conflict(auth.uid(),review_id);
  -- A legacy physical deletion has only a wallet tombstone left.
  delete from public.wallets where id=a;
  assert not exists(select from public.wallets where id=a);
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  batch:=jsonb_build_object('transactions',jsonb_build_object('created',jsonb_build_array(
    payment || jsonb_build_object('id',gen_random_uuid()),
    payment || jsonb_build_object('id',gen_random_uuid(),'type','income','amount',20,'adjustment_target_vnd',120000))));
  assert public.push_mobile_adjustments(auth.uid(),batch,rev);
  assert public.pull_mobile_data(auth.uid(),rev)->'conflicts' ?& array['transaction','adjustment'];
  -- Lost conflict response with a still-active wallet. Replay the same pull.
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  batch:=jsonb_build_object('wallets',jsonb_build_object('updated',jsonb_build_array(
    jsonb_build_object('id',b,'display_name','Kept','wallet_type','cash','initial_balance',100,'current_balance',120))),
    'transactions',jsonb_build_object('created',jsonb_build_array(
      payment || jsonb_build_object('id',gen_random_uuid(),'wallet_id',b,'amount',20,'type','income','adjustment_target_vnd',120000))));
  assert public.push_mobile_adjustments(auth.uid(),batch,rev);
  assert public.pull_mobile_data(auth.uid(),rev)->'conflicts' ? 'adjustment';
  assert public.pull_mobile_data(auth.uid(),rev)->'conflicts' ? 'adjustment';
  assert (select current_balance=70 from public.wallets where id=b);
  select id into strict review_id from public.mobile_sync_conflicts where record_id=correction;
  perform public.resolve_mobile_conflict(auth.uid(),review_id);
  assert not exists(select from public.mobile_sync_conflicts where id=review_id);
end $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000002';
do $$ begin
  assert not exists(select from public.mobile_sync_conflicts where user_id<>auth.uid());
end $$;
reset role;

insert into auth.sessions values ('98000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',now(),'192.0.2.44',null);
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set request.jwt.claim.session_id='98000000-0000-4000-8000-000000000001';
select public.register_login_device(auth.uid(),'logout-test','Test','android','Test','15','1.0');
update public.devices set fcm_token='legacy-test' where device_id='logout-test';
select public.prepare_device_logout(auth.uid());
reset role;
do $$ begin
  assert exists(select from public.devices where fcm_token='legacy-test'
    and push_session_id='98000000-0000-4000-8000-000000000001');
end $$;
set role authenticated;
-- Auth logout failed, same session retries FCM registration.
select public.register_login_device(auth.uid(),'logout-test','Test','android','Test','15','1.0','rotated-test');
set role service_role;
do $$ begin
  assert exists(select from public.active_reminder_devices() where fcm_token='rotated-test');
end $$;
reset role;
delete from auth.sessions where id='98000000-0000-4000-8000-000000000001';
do $$ begin
  assert exists(select from public.devices where device_id='logout-test' and fcm_token is null);
  assert exists(select from public.device_logins where device_id='logout-test');
end $$;

-- A late Auth cleanup for phone A must not remove a token moved to phone B.
insert into auth.sessions values
  ('98000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',now(),null,null),
  ('98000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002',now(),null,null);
set role authenticated;
set request.jwt.claim.session_id='98000000-0000-4000-8000-000000000002';
select public.register_login_device(auth.uid(),'logout-test','Test','android','Test','15','1.0','moved-token');
select public.prepare_device_logout(auth.uid());
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000002';
set request.jwt.claim.session_id='98000000-0000-4000-8000-000000000003';
select public.register_login_device(auth.uid(),'logout-test','Test','android','Test','15','1.0','moved-token');
reset role;
delete from auth.sessions where id='98000000-0000-4000-8000-000000000002';
do $$ begin
  assert exists(select from public.devices where fcm_token='moved-token'
    and push_session_id='98000000-0000-4000-8000-000000000003');
end $$;
