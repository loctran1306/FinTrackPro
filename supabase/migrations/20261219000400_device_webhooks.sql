-- Phase 1B. A device belongs to an account, independently of push permission.
alter table public.devices alter column fcm_token drop not null,
  add column platform text, add column model text, add column os_version text,
  add column app_version text;
-- Keep the original Android upsert working, but disallow deleting/replacing devices
-- to bypass confirmation or erase login history.
revoke delete, update, insert on public.devices from public, anon, authenticated;
grant insert (user_id,device_id,device_name,fcm_token,last_seen),
      update (user_id,device_id,device_name,fcm_token,last_seen)
  on public.devices to authenticated;

create table public.device_logins (
  session_id uuid primary key,
  user_id uuid not null,
  device_id text not null,
  device_name text not null,
  login_ip inet,
  logged_in_at timestamptz not null,
  foreign key (user_id,device_id) references public.devices(user_id,device_id) on delete cascade
);
create index device_login_history on public.device_logins(user_id,device_id,logged_in_at desc);

create table public.webhook_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  device_id text not null,
  device_name text not null,
  key_hash text not null unique check (key_hash ~ '^[a-f0-9]{64}$'),
  key_prefix text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  is_active boolean generated always as (revoked_at is null) stored,
  window_start timestamptz,
  window_count integer not null default 0,
  foreign key (user_id,device_id) references public.devices(user_id,device_id) on delete cascade
);
-- Expiration does not silently release a slot. Only explicit revocation does.
create unique index one_webhook_per_device on public.webhook_credentials(user_id,device_id)
  where revoked_at is null;
alter table public.device_logins enable row level security;
alter table public.webhook_credentials enable row level security;
revoke all on public.device_logins,public.webhook_credentials from public,anon,authenticated;

-- Use only Supabase Auth's session ID, owner, IP and sign-in time. Keep the
-- snapshot after logout. Token refresh and reopening the app are idempotent.
create function public.register_login_device(
  p_expected_user uuid, p_device_id text, p_device_name text, p_platform text,
  p_model text, p_os_version text, p_app_version text, p_fcm_token text default null
) returns void language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  session_key uuid := (auth.jwt()->>'session_id')::uuid;
  login_at timestamptz;
  address inet;
begin
  if owner_id is null or p_expected_user is distinct from owner_id then
    raise insufficient_privilege;
  end if;
  select s.created_at,s.ip::inet into login_at,address from auth.sessions s
    where s.id=session_key and s.user_id=owner_id and (s.not_after is null or s.not_after>now());
  if not found then raise insufficient_privilege; end if;
  if nullif(btrim(p_device_id),'') is null or length(p_device_id)>256
     or p_device_id<>btrim(p_device_id) or lower(p_device_id)='unknown'
     or nullif(btrim(p_device_name),'') is null or length(p_device_name)>160
     or p_platform is null or p_platform not in ('ios','android')
     or length(p_model)>160 or length(p_os_version)>80 or length(p_app_version)>80
     or length(p_fcm_token)>4096 then
    raise invalid_parameter_value;
  end if;
  insert into public.devices as d
    (user_id,device_id,device_name,platform,model,os_version,app_version,fcm_token,last_seen)
    values (owner_id,p_device_id,p_device_name,p_platform,p_model,p_os_version,p_app_version,p_fcm_token,now())
    on conflict (user_id,device_id) do update set
      device_name=excluded.device_name, platform=excluded.platform, model=excluded.model,
      os_version=excluded.os_version, app_version=excluded.app_version,
      fcm_token=coalesce(excluded.fcm_token,d.fcm_token), last_seen=now();
  insert into public.device_logins(session_id,user_id,device_id,device_name,login_ip,logged_in_at)
    values (session_key,owner_id,p_device_id,p_device_name,address,login_at)
    on conflict (session_id) do nothing;
  if not exists (select from public.device_logins l where l.session_id=session_key
      and l.user_id=owner_id and l.device_id=p_device_id) then
    raise insufficient_privilege;
  end if;
end;
$$;

-- Internal helper. Never accept a client-supplied owner or arbitrary target
-- device for issuance. A revoked Supabase session cannot manage credentials.
create function public.current_login_device() returns text
language sql stable security definer set search_path = ''
as $$
  select l.device_id from public.device_logins l
    join auth.sessions s on s.id=l.session_id and s.user_id=l.user_id
    where l.session_id=(auth.jwt()->>'session_id')::uuid and l.user_id=auth.uid()
      and (s.not_after is null or s.not_after>now());
$$;

create function public.list_login_devices() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  current_id text := public.current_login_device();
begin
  if current_id is null then raise insufficient_privilege; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'device_id', d.device_id, 'device_name', d.device_name, 'current', d.device_id=current_id,
      'platform', d.platform, 'model', d.model, 'os_version', d.os_version,
      'app_version', d.app_version, 'last_seen', d.last_seen,
      'credential', case when c.id is not null then jsonb_build_object(
        'id', c.id, 'prefix', c.key_prefix, 'created_at', c.created_at,
        'last_used_at', c.last_used_at, 'expires_at', c.expires_at) end,
      'logins', coalesce((select jsonb_agg(h order by h.logged_in_at desc) from (
        select host(l.login_ip) as ip, l.logged_in_at from public.device_logins l
          where l.user_id=d.user_id and l.device_id=d.device_id
          order by l.logged_in_at desc limit 5
      ) h),'[]'::jsonb)
    ) order by (d.device_id=current_id) desc, d.last_seen desc nulls last)
    from public.devices d left join public.webhook_credentials c
      on c.user_id=d.user_id and c.device_id=d.device_id and c.revoked_at is null
    where d.user_id=auth.uid()
  ),'[]'::jsonb);
end;
$$;

create function public.create_webhook_credential(p_device_id text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  current_id text := public.current_login_device();
  secret text;
begin
  if current_id is null or p_device_id is distinct from current_id then
    raise insufficient_privilege;
  end if;
  secret := 'ftp_wh_' || replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  insert into public.webhook_credentials(user_id,device_id,device_name,key_hash,key_prefix)
    select owner_id,current_id,d.device_name,encode(sha256(convert_to(secret,'UTF8')),'hex'),left(secret,15)
      from public.devices d where d.user_id=owner_id and d.device_id=current_id
    on conflict (user_id,device_id) where revoked_at is null do nothing;
  if not found then
    raise exception 'Revoke the existing credential first' using errcode='P0001';
  end if;
  return secret;
end;
$$;

-- Remote revocation is allowed for a lost device on the same account.
-- An old confirmation can never revoke a newly issued credential.
create function public.revoke_webhook_credential(p_credential_id uuid,p_confirm boolean)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_confirm is not true or public.current_login_device() is null then
    raise insufficient_privilege;
  end if;
  update public.webhook_credentials set revoked_at=clock_timestamp()
    where user_id=auth.uid() and id=p_credential_id and revoked_at is null;
  if not found then raise insufficient_privilege; end if;
end;
$$;

-- Edge only. Serialise concurrent requests per credential, including revocation.
create function public.consume_webhook_credential(p_key_hash text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.webhook_credentials%rowtype;
  ts timestamptz;
begin
  select * into c from public.webhook_credentials where key_hash=p_key_hash for update;
  ts := clock_timestamp();
  if not found or c.revoked_at is not null or c.expires_at<=ts then return null; end if;
  if c.window_start is null or c.window_start<=ts-interval '1 minute' then
    c.window_start:=ts;
    c.window_count:=0;
  end if;
  if c.window_count>=60 then return jsonb_build_object('limited',true); end if;
  update public.webhook_credentials set last_used_at=ts,window_start=c.window_start,
    window_count=c.window_count+1 where id=c.id;
  return jsonb_build_object('user_id',c.user_id,'credential_id',c.id);
end;
$$;

-- Recheck at the write boundary if the owner revoked during parsing.
alter table public.transaction_inbox add column webhook_credential_id uuid;
create function public.check_webhook_credential() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.webhook_credentials c where c.id=new.webhook_credential_id
    and c.user_id=new.user_id and c.revoked_at is null
    and (c.expires_at is null or c.expires_at>clock_timestamp()) for share;
  if not found then raise insufficient_privilege; end if;
  return new;
end;
$$;
create trigger check_webhook_credential before insert on public.transaction_inbox
  for each row when (new.webhook_credential_id is not null)
  execute function public.check_webhook_credential();

revoke all on function public.register_login_device(uuid,text,text,text,text,text,text,text),
  public.current_login_device(), public.list_login_devices(),
  public.create_webhook_credential(text), public.revoke_webhook_credential(uuid,boolean),
  public.consume_webhook_credential(text), public.check_webhook_credential()
  from public,anon,authenticated,service_role;
grant execute on function public.register_login_device(uuid,text,text,text,text,text,text,text),
  public.list_login_devices(), public.create_webhook_credential(text),
  public.revoke_webhook_credential(uuid,boolean) to authenticated;
grant execute on function public.consume_webhook_credential(text) to service_role;
