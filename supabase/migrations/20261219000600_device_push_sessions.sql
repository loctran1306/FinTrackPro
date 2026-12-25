-- Keep device / webhook history separate from the current delivery address.
-- Ambiguous pre-upgrade subscriptions must register again before delivery.
alter table public.device_logins add column push_released_at timestamptz;
alter table public.devices add column push_session_id uuid;
revoke select on public.devices from authenticated;
grant select (id,user_id,device_id,device_name,platform,model,os_version,app_version,fcm_token,last_seen)
  on public.devices to authenticated;
update public.devices set fcm_token=null where btrim(fcm_token)='' or fcm_token in
  (select fcm_token from public.devices where fcm_token is not null group by fcm_token having count(*)>1);
create unique index devices_one_push_owner on public.devices(fcm_token) where fcm_token is not null;

create or replace function public.register_login_device(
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
  perform pg_advisory_xact_lock(hashtextextended('push-session:'||session_key::text,0));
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
  p_fcm_token:=nullif(btrim(p_fcm_token),'');
  if p_fcm_token is not null then
    -- Never let a delayed token callback reattach a released session.
    if exists (select from public.device_logins where session_id=session_key and push_released_at is not null) then
      raise insufficient_privilege;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fcm:'||p_fcm_token,0));
    update public.devices set fcm_token=null,push_session_id=null
      where fcm_token=p_fcm_token and (user_id,device_id) is distinct from (owner_id,p_device_id);
  end if;
  insert into public.devices as d
    (user_id,device_id,device_name,platform,model,os_version,app_version,fcm_token,push_session_id,last_seen)
    values (owner_id,p_device_id,p_device_name,p_platform,p_model,p_os_version,p_app_version,p_fcm_token,case when p_fcm_token is not null then session_key end,now())
    on conflict (user_id,device_id) do update set
      device_name=excluded.device_name, platform=excluded.platform, model=excluded.model,
      os_version=excluded.os_version, app_version=excluded.app_version,
      push_session_id=coalesce(excluded.push_session_id,d.push_session_id),
      fcm_token=coalesce(excluded.fcm_token,d.fcm_token), last_seen=now();
  insert into public.device_logins(session_id,user_id,device_id,device_name,login_ip,logged_in_at)
    values (session_key,owner_id,p_device_id,p_device_name,address,login_at)
    on conflict (session_id) do update set login_ip=excluded.login_ip
    where device_logins.login_ip is null and excluded.login_ip is not null
      and device_logins.user_id=excluded.user_id and device_logins.device_id=excluded.device_id;
  if not exists (select from public.device_logins l where l.session_id=session_key
      and l.user_id=owner_id and l.device_id=p_device_id) then
    raise insufficient_privilege;
  end if;
end;
$$;

-- A stale logout cannot clear a token that has moved to another session.
create function public.release_device_push(p_expected_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
  sid uuid := (auth.jwt()->>'session_id')::uuid;
  did text;
begin
  if auth.uid() is null or auth.uid() is distinct from p_expected_user or sid is null then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('push-session:'||sid::text,0));
  update public.device_logins set push_released_at=now()
    where user_id=auth.uid() and session_id=sid returning device_id into did;
  update public.devices set fcm_token=null,push_session_id=null
    where user_id=auth.uid() and device_id=did and (push_session_id=sid or push_session_id is null);
end;
$$;

-- Filter revoked or expired sessions even if logout lost its network response.
-- Older Android clients still use the unbound token column.
create function public.active_reminder_devices() returns table(fcm_token text)
language sql stable security definer set search_path='' as $$
  select d.fcm_token from public.devices d where d.fcm_token is not null
    and (d.push_session_id is null or exists (
      select from auth.sessions s join public.device_logins l on l.session_id=s.id and l.user_id=s.user_id
      where s.id=d.push_session_id and s.user_id=d.user_id and l.device_id=d.device_id
        and l.push_released_at is null and (s.not_after is null or s.not_after>now())
    ))
$$;
revoke all on function public.active_reminder_devices(),public.release_device_push(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.active_reminder_devices() to service_role;
grant execute on function public.release_device_push(uuid) to authenticated;
