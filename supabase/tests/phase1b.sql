-- Only for run_phase1a.sh's disposable cluster.
insert into auth.sessions values
  ('81000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now()-interval '1 day','192.0.2.1',null),
  ('81000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',now(),'2001:db8::2',null),
  ('81000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001',now(),'192.0.2.3',null),
  ('81000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002',now(),'192.0.2.4',null);
do $$
begin
  assert not has_table_privilege('authenticated','public.webhook_credentials','select');
  assert not has_table_privilege('authenticated','public.device_logins','insert');
  assert not has_table_privilege('authenticated','public.devices','delete');
  assert not has_function_privilege('anon','public.list_login_devices()','execute');
  assert not has_function_privilege('authenticated','public.consume_webhook_credential(text)','execute');
  assert not has_function_privilege('anon','public.create_webhook_credential(text)','execute');
end;
$$;
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000001';
do $$
declare
  my_id uuid := auth.uid();
  device jsonb;
  key1 text;
  cred uuid;
begin
  -- Old Android FCM upserts still work.
  insert into public.devices(user_id,device_id,device_name,fcm_token,last_seen)
    values (my_id,'android-b','older','token',now())
    on conflict (user_id,device_id) do update set user_id=excluded.user_id,
      device_id=excluded.device_id,device_name=excluded.device_name,fcm_token=excluded.fcm_token,last_seen=now();
  perform public.register_login_device(my_id,'ios-a','Phone A','ios','Phone','26','1.0');
  perform public.register_login_device(my_id,'ios-a','Phone A','ios','Phone','26','1.0');
  device:=public.list_login_devices()->0;
  assert device->>'device_id'='ios-a' and device->>'current'='true';
  assert jsonb_array_length(device->'logins')=1;
  assert device#>>'{logins,0,ip}'='192.0.2.1';
  assert not (device ? 'fcm_token');
  begin
    perform public.register_login_device(my_id,'ios-fake','Fake','ios','Phone','26','1.0');
    raise exception 'session rebound';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_webhook_credential('android-b');
    raise exception 'issued for another device';
  exception when insufficient_privilege then null; end;
  key1:=public.create_webhook_credential('ios-a');
  assert key1 ~ '^ftp_wh_[a-f0-9]{64}$';
  device:=public.list_login_devices()->0;
  assert position(key1 in device::text)=0 and position('key_hash' in device::text)=0;
  assert device#>>'{credential,prefix}'=left(key1,15);
  cred:=(device#>>'{credential,id}')::uuid;
  perform set_config('test.cred',cred::text,true);
  perform set_config('test.hash',encode(sha256(convert_to(key1,'UTF8')),'hex'),true);
  begin
    perform public.create_webhook_credential('ios-a');
    raise exception 'issued twice';
  exception when sqlstate 'P0001' then
    assert sqlerrm='Revoke the existing credential first';
  end;
  begin
    perform public.revoke_webhook_credential(cred,false);
    raise exception 'unconfirmed revocation';
  exception when insufficient_privilege then null; end;
end;
$$;
set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000002';
do $$
declare device jsonb;
begin
  perform public.register_login_device(auth.uid(),'ios-a','Renamed','ios','Phone','26','1.1');
  device:=public.list_login_devices()->0;
  assert jsonb_array_length(device->'logins')=2;
  assert device#>>'{logins,0,ip}'='2001:db8::2' and device#>>'{logins,1,ip}'='192.0.2.1';
  assert device#>>'{credential,id}'=current_setting('test.cred');
end;
$$;

set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000004';
do $$
begin
  begin
    perform public.register_login_device(auth.uid(),'ios-a','Other','ios','Phone','26','1');
    raise exception 'wrong session accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000002';
do $$
begin
  perform public.register_login_device(auth.uid(),'ios-a','Other','ios','Phone','26','1');
  assert jsonb_array_length(public.list_login_devices())=1;
  assert public.list_login_devices()#>>'{0,credential}' is null;
  perform public.create_webhook_credential('ios-a');
  begin
    perform public.revoke_webhook_credential(current_setting('test.cred')::uuid,true);
    raise exception 'revoked another account';
  exception when insufficient_privilege then null; end;
end;
$$;

set role service_role;
do $$
declare
  hash text:=current_setting('test.hash');
  cred uuid:=current_setting('test.cred')::uuid;
  result jsonb;
begin
  assert public.consume_webhook_credential('invalid') is null;
  for idx in 1..60 loop
    result:=public.consume_webhook_credential(hash);
    assert result->>'user_id'='10000000-0000-4000-8000-000000000001';
    assert result->>'credential_id'=cred::text;
  end loop;
  assert public.consume_webhook_credential(hash)->>'limited'='true';
  insert into public.transaction_inbox(user_id,raw_message,webhook_credential_id)
    values ('10000000-0000-4000-8000-000000000001','synthetic allowed',cred);
  assert found;
  begin
    insert into public.transaction_inbox(user_id,raw_message,webhook_credential_id)
      values ('10000000-0000-4000-8000-000000000002','synthetic',cred);
    raise exception 'wrong inbox accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;
update public.webhook_credentials set window_start=now()-interval '2 minutes'
  where id=current_setting('test.cred')::uuid;
do $$ begin
  assert public.consume_webhook_credential(current_setting('test.hash'))->>'credential_id'=current_setting('test.cred');
end $$;
update public.webhook_credentials set expires_at=now()-interval '1 minute'
  where id=current_setting('test.cred')::uuid;
do $$ begin
  assert public.consume_webhook_credential(current_setting('test.hash')) is null;
end $$;
update public.webhook_credentials set expires_at=null where id=current_setting('test.cred')::uuid;
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000003';
do $$
begin
  perform public.register_login_device(auth.uid(),'android-b','Phone B','android','Pixel','15','1.0');
  assert (select fcm_token='token' from public.devices where device_id='android-b');
  perform public.revoke_webhook_credential(current_setting('test.cred')::uuid,true);
  assert public.list_login_devices()#>>'{1,credential}' is null;
end;
$$;
set role service_role;
do $$
begin
  assert public.consume_webhook_credential(current_setting('test.hash')) is null;
  begin
    insert into public.transaction_inbox(user_id,raw_message,webhook_credential_id)
      values ('10000000-0000-4000-8000-000000000001','synthetic',current_setting('test.cred')::uuid);
    raise exception 'revoked during processing';
  exception when insufficient_privilege then null; end;
end;
$$;
set role authenticated;
set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000002';
do $$
begin
  perform public.create_webhook_credential('ios-a');
  begin
    perform public.revoke_webhook_credential(current_setting('test.cred')::uuid,true);
    raise exception 'stale revoke';
  exception when insufficient_privilege then null; end;
  assert public.list_login_devices()#>>'{0,credential,id}'<>current_setting('test.cred');
end;
$$;
reset role;
delete from auth.sessions where id='81000000-0000-4000-8000-000000000002';
set role authenticated;
do $$
begin
  begin
    perform public.list_login_devices();
    raise exception 'logged out session accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;
do $$ begin
  assert (select count(*)=4 from public.device_logins);
  assert (select count(*)=1 from public.transaction_inbox where webhook_credential_id=current_setting('test.cred')::uuid);
  assert (select count(*)=2 from public.webhook_credentials where is_active);
  assert (select count(*)=1 from public.webhook_credentials where not is_active and last_used_at is not null);
end $$;
