-- Synthetic fixtures, only for the disposable cluster created by run_phase1a.sh.
insert into auth.users values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002');

do $$
begin
  assert not has_function_privilege('anon','public.pull_data(bigint)','execute');
  assert not has_function_privilege('anon','public.push_data(jsonb)','execute');
  assert not has_function_privilege('anon','public.approve_inbox(uuid,bigint,text,uuid,timestamptz,text,uuid,uuid,bigint,uuid,text)','execute');
  assert not has_table_privilege('anon','public.transactions','select');
  assert not has_table_privilege('authenticated','public.transaction_inbox','insert');
end;
$$;

set role authenticated;
do $$
begin
  begin
    perform public.pull_data(0);
    raise exception 'missing identity accepted';
  exception when insufficient_privilege then null; end;
end;
$$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
select public.push_data('{
  "wallets":{"updated":[{"id":"20000000-0000-4000-8000-000000000002","display_name":"B","wallet_type":"cash","initial_balance":80}]},
  "categories":{"created":[{"id":"30000000-0000-4000-8000-000000000002","name":"B"}]},
  "transactions":{"created":[{"id":"40000000-0000-4000-8000-000000000002","type":"expense","amount":1,"wallet_id":"20000000-0000-4000-8000-000000000002"}]},
  "installments":{"created":[{"id":"50000000-0000-4000-8000-000000000002","wallet_id":"20000000-0000-4000-8000-000000000002","name":"B","total_amount":2,"tenure_months":1,"start_date":"2026-01-01"}]},
  "installment_items":{"created":[{"id":"60000000-0000-4000-8000-000000000002","installment_id":"50000000-0000-4000-8000-000000000002","amount":2,"period_number":1,"due_date":"2026-01-01"}]}
}');
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$
declare
  result jsonb;
  payload jsonb := '{
    "transactions":{"updated":[{"id":"40000000-0000-4000-8000-000000000001","user_id":"10000000-0000-4000-8000-000000000001","wallet_id":"20000000-0000-4000-8000-000000000001","category_id":"30000000-0000-4000-8000-000000000001","amount":1.5,"type":"expense","date":"2026-01-01T00:00:00Z","_status":"created","_changed":"amount"}]},
    "categories":{"updated":[{"id":"30000000-0000-4000-8000-000000000001","name":"A"}]},
    "wallets":{"updated":[{"id":"20000000-0000-4000-8000-000000000001","display_name":"A","wallet_type":"cash","initial_balance":100,"current_balance":98.5}]},
    "installments":{"created":[{"id":"50000000-0000-4000-8000-000000000001","wallet_id":"20000000-0000-4000-8000-000000000001","name":"A","total_amount":2,"tenure_months":1,"start_date":"2026-01-01"}]},
    "installment_items":{"updated":[{"id":"60000000-0000-4000-8000-000000000001","installment_id":"50000000-0000-4000-8000-000000000001","transaction_id":"40000000-0000-4000-8000-000000000001","amount":2,"period_number":1,"due_date":"2026-01-01"}]}
  }';
  key text;
begin
  perform public.push_data(payload);
  perform public.push_data(payload);
  result := public.pull_data(0);
  assert (result->>'timestamp')::bigint > 0;
  for key in select jsonb_object_keys(result->'changes') loop
    assert jsonb_array_length(result->'changes'->key->'created')=1, key;
    assert result->'changes'->key->'created'->0->>'id' like '%0001', key;
    assert jsonb_typeof(result->'changes'->key->'created'->0->'created_at')='number';
  end loop;
  assert (select current_balance=98.5 from public.wallets);
  begin
    perform public.push_data('{"users":{}}');
    raise exception 'invalid table accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.push_data('{"wallets":{"updated":[{"id":"20000000-0000-4000-8000-000000000002","display_name":"A","wallet_type":"cash"}]}}');
    raise exception 'foreign upsert accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.push_data('{"categories":{"created":[{"id":"30000000-0000-4000-8000-000000000003","user_id":"10000000-0000-4000-8000-000000000002","name":"invalid"}]}}');
    raise exception 'foreign owner accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.push_data('{"transactions":{"updated":[{"id":"40000000-0000-4000-8000-000000000001","wallet_id":"20000000-0000-4000-8000-000000000002","amount":7,"type":"expense"}]}}');
    raise exception 'foreign wallet accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.transactions set category_id='30000000-0000-4000-8000-000000000002';
    raise exception 'foreign category accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.installment_items set transaction_id='40000000-0000-4000-8000-000000000002';
    raise exception 'foreign transaction accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.installment_items set installment_id='50000000-0000-4000-8000-000000000002';
    raise exception 'foreign installment accepted';
  exception when insufficient_privilege then null; end;
  perform public.push_data('{"transactions":{"deleted":["40000000-0000-4000-8000-000000000001","40000000-0000-4000-8000-000000000002"]}}');
  assert (select current_balance=100 from public.wallets);
  assert public.pull_data(0)#>'{changes,transactions,deleted}'='["40000000-0000-4000-8000-000000000001"]'::jsonb;
end;
$$;
reset role;
do $$
begin
  assert (select current_balance=79 from public.wallets where display_name='B');
  assert (select deleted_at is null from public.transactions where id='40000000-0000-4000-8000-000000000002');
end;
$$;

insert into public.wallets(id,user_id,display_name,wallet_type) values
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','Credit','credit'),
 ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','Jar','jar');
insert into public.transaction_inbox(id,user_id,raw_message) values
 ('70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','demo credit'),
 ('70000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','demo foreign'),
 ('70000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','demo failed'),
 ('70000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','demo concurrent');

-- Force an exception after the ledger INSERT to prove the commit is atomic.
create function public.fail_fixture() returns trigger language plpgsql as $$
begin
  if new.raw_message='demo failed' then raise exception 'fixture' using errcode='P1111'; end if;
  return new;
end;
$$;
create trigger fail_fixture before update on public.transaction_inbox for each row execute function public.fail_fixture();
set role authenticated;
do $$
declare
  item uuid := '70000000-0000-4000-8000-000000000001';
  cash uuid := '20000000-0000-4000-8000-000000000001';
  credit uuid := '20000000-0000-4000-8000-000000000003';
  jar uuid := '20000000-0000-4000-8000-000000000004';
  category uuid := '30000000-0000-4000-8000-000000000001';
begin
  begin
    perform public.approve_inbox('70000000-0000-4000-8000-000000000002',500,'income',cash,now(),'invalid');
    raise exception 'foreign approval accepted';
  exception when sqlstate 'P0001' then assert sqlerrm='Inbox changed'; end;
  begin
    perform public.approve_inbox('70000000-0000-4000-8000-000000000003',500,'income',cash,now(),'rollback');
    raise exception 'rollback test failed';
  exception when sqlstate 'P1111' then null; end;
  assert (select current_balance = 100 from public.wallets where id=cash);
  assert not exists(select 1 from public.transactions where id='70000000-0000-4000-8000-000000000003');
  for i in 1..2 loop
    assert public.approve_inbox(item,1500,'expense',credit,now(),'item',null,category,500,jar,'held')=item;
  end loop;
  assert (select current_balance=2 from public.wallets where id=credit);
  assert (select current_balance=0.5 from public.wallets where id=jar);
  assert (select status='approved' and transaction_id=item from public.transaction_inbox where id=item);
  begin
    update public.transaction_inbox set status='pending', transaction_id=null where id=item;
    raise exception 'reopened a posted inbox';
  exception when sqlstate 'P0001' then assert sqlerrm='Inbox changed'; end;
  update public.transaction_inbox set status='rejected' where id='70000000-0000-4000-8000-000000000004';
  assert found;
  update public.transaction_inbox set status='pending' where id='70000000-0000-4000-8000-000000000004';
  assert found;
  begin
    perform public.approve_inbox(item,1501,'expense',credit,now(),'item',null,category,500,jar,'held');
    raise exception 'changed retry accepted';
  exception when sqlstate 'P0001' then assert sqlerrm='Conflicting inbox approval'; end;
end;
$$;
reset role;

-- Dated legacy MB retries must still be recognized after the privacy change.
do $$
declare
  owner_id uuid := '10000000-0000-4000-8000-000000000001';
  original text := 'DEMO|GD:-500 VND 01/01/2026 10:12|SD:***';
  fingerprint text := encode(sha256(convert_to(owner_id::text || E'\n' || original,'UTF8')),'hex');
begin
  insert into public.transaction_inbox (user_id,sender_app,raw_message,created_at)
    values (owner_id,'MBBank',original,now()-interval '1 day');
  insert into public.transaction_inbox (user_id,sender_app,raw_message,metadata)
    values (owner_id,'MBBank','summary',jsonb_build_object('notification_hash',fingerprint,'dated_mb',true));
  assert not found;
  insert into public.transaction_inbox(user_id,sender_app,raw_message,metadata)
    values (owner_id,'MBBank','summary',jsonb_build_object('notification_hash',repeat('a',64))),
           (owner_id,'MBBank','summary',jsonb_build_object('notification_hash',repeat('b',64))),
           (owner_id,'MBBank','summary',jsonb_build_object('notification_hash',repeat('b',64)));
  assert (select count(*)=2 from public.transaction_inbox where raw_message='summary');
end;
$$;

-- A withdrawal is an unassigned transfer until the owner selects both wallets.
-- Roll the fixture back so the concurrent approval test keeps its own balances.
begin;
insert into public.wallets(id,user_id,display_name,wallet_type,initial_balance,current_balance) values
  ('21000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','ATM source','cash',2000,2000),
  ('21000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','ATM cash','cash',0,0);
set local role service_role;
insert into public.transaction_inbox(id,user_id,raw_message,parsed_type,parsed_amount,note,status)
  values ('71000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
          'Rút tiền ATM · 1000000 VND','transfer',1000,'Rút tiền ATM','pending');
set local role authenticated;
set local request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare
  item uuid := '71000000-0000-4000-8000-000000000001';
  bank uuid := '21000000-0000-4000-8000-000000000001';
  cash uuid := '21000000-0000-4000-8000-000000000002';
begin
  assert not exists (select 1 from public.transactions where id=item);
  perform public.approve_inbox(item,1000000,'transfer',bank,now(),'Rút tiền ATM',cash);
  assert (select type='transfer' and category_id is null and amount=1000 from public.transactions where id=item);
  assert (select current_balance=1000 from public.wallets where id=bank);
  assert (select current_balance=1000 from public.wallets where id=cash);
end;
$$;
rollback;
