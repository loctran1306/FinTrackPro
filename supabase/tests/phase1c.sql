-- Two devices start at 100 and both ask for 120. After serialization and
-- a pull/retry the second operation must never credit another 20.
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare
  wid uuid:='90000000-0000-4000-8000-000000000001';
  rev bigint;
  a jsonb:='{"wallets":{"updated":[{"id":"90000000-0000-4000-8000-000000000001","display_name":"Two phones","wallet_type":"cash","current_balance":120,"initial_balance":100}]},"transactions":{"created":[{"id":"91000000-0000-4000-8000-000000000001","user_id":"10000000-0000-4000-8000-000000000001","wallet_id":"90000000-0000-4000-8000-000000000001","type":"income","amount":20,"adjustment_target_vnd":120000,"date":"2026-12-19"}]}}';
  b jsonb:=jsonb_set(a,'{transactions,created,0,id}','"91000000-0000-4000-8000-000000000002"');
begin
  insert into public.wallets(id,user_id,display_name,wallet_type,initial_balance,current_balance)
    values(wid,auth.uid(),'Two phones','cash',100,100);
  rev:=(public.pull_data(0)->>'timestamp')::bigint;
  assert not public.push_mobile_adjustments(auth.uid(),a,rev);
  begin
    perform public.push_mobile_adjustments(auth.uid(),b,rev);
    raise exception 'stale push accepted';
  exception when serialization_failure then null; end;
  rev:=(public.pull_data(rev)->>'timestamp')::bigint;
  assert not public.push_mobile_adjustments(auth.uid(),b,rev);
  assert public.pull_data(rev)#>>'{changes,transactions,deleted,0}'='91000000-0000-4000-8000-000000000002';
  rev:=(public.pull_data(rev)->>'timestamp')::bigint;
  assert not public.push_mobile_adjustments(auth.uid(),a,rev);
  assert (select current_balance=120 from public.wallets where id=wid);
  assert (select count(*)=1 from public.transactions where wallet_id=wid);
  assert not public.push_mobile_adjustments(auth.uid(),b,(public.pull_data(rev)->>'timestamp')::bigint);
  assert (select current_balance=120 from public.wallets where id=wid);
  -- A new correction to 140, then a normal 5 expense while offline.
  b:=jsonb_set(b,'{transactions,created,0,id}','"91000000-0000-4000-8000-000000000003"');
  b:=jsonb_set(b,'{transactions,created,0,adjustment_target_vnd}','140000');
  b:=jsonb_set(b,'{wallets,updated,0,current_balance}','135');
  b:=jsonb_set(b,'{transactions,created,1}','{"id":"91000000-0000-4000-8000-000000000004","wallet_id":"90000000-0000-4000-8000-000000000001","amount":5,"type":"expense","date":"2026-12-19"}');
  assert not public.push_mobile_adjustments(auth.uid(),b,(public.pull_data(rev)->>'timestamp')::bigint);
  assert (select current_balance=135 from public.wallets where id=wid);
  -- A third, stale correction must not overwrite a real payment.
  a:=jsonb_set(a,'{transactions,created,0,id}','"91000000-0000-4000-8000-000000000005"');
  assert public.push_mobile_adjustments(auth.uid(),a,(public.pull_data(rev)->>'timestamp')::bigint);
  assert (select current_balance=135 from public.wallets where id=wid);
end $$;
reset role;

insert into auth.sessions values
('92000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now(),null,null),
('92000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',now(),'192.0.2.11',null);
set role authenticated;
set request.jwt.claim.session_id='92000000-0000-4000-8000-000000000001';
select public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0','fake-test-token');
reset role;
update auth.sessions set ip='192.0.2.10' where id='92000000-0000-4000-8000-000000000001';
set role authenticated;
select public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0');
reset role;
update auth.sessions set ip='192.0.2.15' where id='92000000-0000-4000-8000-000000000001';
set role authenticated;
do $$ begin
  perform public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0');
  assert public.list_login_devices()#>>'{0,logins,0,ip}'='192.0.2.10';
  assert not has_column_privilege('authenticated','public.devices','push_session_id','select');
  assert not has_function_privilege('authenticated','public.active_reminder_devices()','execute');
end $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000002';
set request.jwt.claim.session_id='92000000-0000-4000-8000-000000000002';
select public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0','fake-test-token');
reset role;
do $$ begin
  assert (select count(*)=1 from public.devices where fcm_token='fake-test-token');
  assert (select user_id='10000000-0000-4000-8000-000000000002' from public.devices where fcm_token='fake-test-token');
  assert (select count(*)=2 from public.device_logins where device_id='same-phone');
end $$;
set role authenticated;
select public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0','new-token');
set role service_role;
do $$ begin
  assert exists(select from public.active_reminder_devices() where fcm_token='new-token');
  assert not exists(select from public.active_reminder_devices() where fcm_token='fake-test-token');
end $$;
set role authenticated;
do $$ begin
  perform public.create_webhook_credential('same-phone');
  perform public.release_device_push(auth.uid());
  assert not exists(select from public.devices where fcm_token='new-token');
  assert public.list_login_devices()#>>'{0,credential,id}' is not null;
  begin
    perform public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0','delayed');
    raise exception 'delayed registration after logout';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- If delivery release was interrupted, a revoked Auth session must still
-- disappear from the daily worker's result.
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set request.jwt.claim.session_id='92000000-0000-4000-8000-000000000001';
select public.register_login_device(auth.uid(),'same-phone','Test','android','Test','15','1.0','session-token');
reset role;
delete from auth.sessions where id='92000000-0000-4000-8000-000000000001';
set role service_role;
do $$ begin
  assert not exists(select from public.active_reminder_devices() where fcm_token='session-token');
end $$;
reset role;
