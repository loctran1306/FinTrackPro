-- Keep push delivery until Auth actually ends this session. The FK update
-- clears only the token still bound to the removed session. No Auth triggers
-- or client-provided session IDs are required.
update public.devices d set push_session_id=null,fcm_token=null
  where push_session_id is not null and not exists (
    select from auth.sessions s where s.id=d.push_session_id and s.user_id=d.user_id
  );
create index devices_push_session on public.devices(push_session_id) where push_session_id is not null;
alter table public.devices add constraint devices_push_session_fk
  foreign key(push_session_id) references auth.sessions(id) on delete set null;
create function public.clear_ended_session_token() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.fcm_token:=null;
  return new;
end;
$$;
create trigger clear_ended_session_token before update of push_session_id on public.devices
  for each row when (old.push_session_id is not null and new.push_session_id is null)
  execute function public.clear_ended_session_token();
revoke all on function public.clear_ended_session_token() from public,anon,authenticated;

-- Bind legacy unscoped Android registrations before attempting sign-out.
-- Leave a token already owned by another session alone.
create function public.prepare_device_logout(p_expected_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
  if auth.uid() is null or auth.uid() is distinct from p_expected_user or sid is null then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('push-session:'||sid::text,0));
  update public.devices d set push_session_id=sid
    from public.device_logins l join auth.sessions s on s.id=l.session_id and s.user_id=l.user_id
    where l.user_id=p_expected_user and l.session_id=sid and l.push_released_at is null
      and d.user_id=l.user_id and d.device_id=l.device_id
      and d.push_session_id is null and d.fcm_token is not null;
end;
$$;
revoke all on function public.prepare_device_logout(uuid) from public,anon;
grant execute on function public.prepare_device_logout(uuid) to authenticated;
