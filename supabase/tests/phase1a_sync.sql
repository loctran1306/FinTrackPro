-- Two actual connections. One reads while the other still owns the write.
insert into public.wallets(id,user_id,display_name,wallet_type,initial_balance,current_balance)
values ('26000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Offline','cash',1000,1000);
insert into public.transaction_inbox(id,user_id,raw_message,status) values
('76000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','review txn','pending');
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
begin;
select public.approve_inbox('76000000-0000-4000-8000-000000000001',150000,'expense','26000000-0000-4000-8000-000000000001',now(),'review',null,'30000000-0000-4000-8000-000000000001');
select pg_sleep(0.02);
\! psql -XqAtv ON_ERROR_STOP=1 -c "set role authenticated;set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';select public.pull_data(0)->>'timestamp';" > "$PGHOST/cursor"
commit;
\set cursor `cat "$PGHOST/cursor"`
set test.cursor=:'cursor';
do $$
declare
  seen bigint:=current_setting('test.cursor')::bigint;
  delta jsonb:=public.pull_mobile_data(auth.uid(),seen);
  head bigint:=(delta->>'timestamp')::bigint;
  tx text:='76000000-0000-4000-8000-000000000001';
  payload jsonb:='{"transactions":{"updated":[{"id":"76000000-0000-4000-8000-000000000001","wallet_id":"26000000-0000-4000-8000-000000000001","amount":150,"type":"expense","note":"review","category_id":"30000000-0000-4000-8000-000000000001","date":"2026-01-01","deleted_at":"2020-01-02T00:00:00Z"}]}}';
begin
  assert head>seen;
  assert delta#>>'{changes,transactions,created,0,id}'=tx;
  assert (delta#>>'{changes,wallets,updated,0,current_balance}')::numeric=850;
  assert public.pull_data(head)#>'{changes,transactions,created}'='[]'::jsonb;
  assert jsonb_array_length(public.pull_data(1700000000000)#>'{changes,wallets,created}')>=1;
  begin
    perform public.pull_mobile_data('10000000-0000-4000-8000-000000000002',0);
    raise exception 'wrong account allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.push_mobile_data('10000000-0000-4000-8000-000000000002',payload,head);
    raise exception 'wrong push account allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.push_mobile_data(auth.uid(),payload,seen);
    raise exception 'stale write accepted';
  exception when serialization_failure then null; end;
  perform public.push_mobile_data(auth.uid(),payload,head);
  delta:=public.pull_data(head);
  assert delta#>>'{changes,transactions,updated,0,id}'=tx;
  assert (delta#>>'{changes,transactions,updated,0,deleted_at}')::bigint=1577923200000;
  assert (delta#>>'{changes,wallets,updated,0,current_balance}')::numeric=1000;
  head:=(delta->>'timestamp')::bigint;
  perform public.push_mobile_data(auth.uid(),payload #- '{transactions,updated,0,deleted_at}',head);
  delta:=public.pull_data(head);
  assert delta#>>'{changes,transactions,updated,0,id}'=tx;
  assert delta#>'{changes,transactions,updated,0,deleted_at}'='null'::jsonb;
  assert (delta#>>'{changes,wallets,updated,0,current_balance}')::numeric=850;
  perform public.push_data(payload);
  head:=(public.pull_data(head)->>'timestamp')::bigint;
  perform public.push_data('{"transactions":{"deleted":["76000000-0000-4000-8000-000000000001"]}}');
  assert public.pull_data(head)#>>'{changes,transactions,deleted,0}'=tx;
  assert (select current_balance=1000 from public.wallets where display_name='Offline');
  -- Manual corrections are ledger entries, never raw balance overwrites.
  payload:='{"transactions":{"created":[{"id":"76000000-0000-4000-8000-000000000002","wallet_id":"26000000-0000-4000-8000-000000000001","amount":200,"type":"income","date":"2026-01-01"}]}}';
  perform public.push_data(payload);
  perform public.push_data(payload);
  assert (select current_balance=1200 from public.wallets where display_name='Offline');
end;
$$;
reset role;
do $$
declare
  owner_id uuid:='10000000-0000-4000-8000-000000000001';
  tag jsonb:=jsonb_build_object('notification_hash',repeat('d',64));
begin
  insert into public.transaction_inbox(user_id,raw_message,sender_app,parsed_type,metadata)
    values (owner_id,'same body','MBBank','expense',tag),
           (owner_id,'same body','MBBank','transfer',tag),
           (owner_id,'same body','MBBank','expense',tag),
           (owner_id,'same body','MBBank','transfer',tag);
  assert (select count(*)=2 from public.transaction_inbox where raw_message='same body');
  insert into public.transaction_inbox(user_id,raw_message,sender_app,parsed_type)
    values (owner_id,'legacy body','MBBank','expense'),
           (owner_id,'legacy body','MBBank','transfer'),
           (owner_id,'legacy body','MBBank','transfer');
  assert (select count(*)=2 from public.transaction_inbox where raw_message='legacy body');
end;
$$;
-- More than 100 items share a timestamp. Each UUID must be returned exactly once.
insert into public.transaction_inbox(user_id,raw_message,status,created_at)
  select '10000000-0000-4000-8000-000000000002','p-'||n,'rejected','2026-01-01' from generate_series(1,105) n;
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000002';
do $$
declare
  page jsonb:=public.inbox_page(auth.uid(),'rejected');
  seen uuid[]:='{}';
  entry jsonb;
begin
  assert page#>>'{counts,rejected}'='105';
  assert page#>>'{counts,pending}'='1';
  loop
    assert jsonb_array_length(page->'rows') between 1 and 30;
    for entry in select value from jsonb_array_elements(page->'rows') loop
      assert entry->>'user_id'=auth.uid()::text and entry->>'status'='rejected';
      assert not ((entry->>'id')::uuid=any(seen));
      seen:=array_append(seen,(entry->>'id')::uuid);
    end loop;
    exit when not (page->>'hasMore')::boolean;
    page:=public.inbox_page(auth.uid(),'rejected',(entry->>'created_at')::timestamptz,(entry->>'id')::uuid);
  end loop;
  assert cardinality(seen)=105;
end;
$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare credit uuid:='20000000-0000-4000-8000-000000000003';
begin
  perform public.adjust_wallet_balance(credit,2.501);
  perform public.adjust_wallet_balance(credit,2.501);
  assert (select current_balance=2.501 from public.wallets where id=credit);
  assert (select count(*)=1 from public.transactions where wallet_id=credit and type='expense' and amount=1.001);
  perform public.adjust_wallet_balance(credit,0);
  assert (select current_balance=0 from public.wallets where id=credit);
  assert exists(select from public.transactions where wallet_id=credit and type='income' and amount=2.501);
end;
$$;
