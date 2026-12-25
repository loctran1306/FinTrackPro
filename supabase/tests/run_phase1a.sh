#!/usr/bin/env bash
# Disposable PostgreSQL cluster. Never use a linked project or an existing DB.
set -euo pipefail
cd "$(dirname "$0")/../.."
unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS
PGHOST="$(mktemp -d "${TMPDIR:-/tmp}/ft.XXXXXXXX")"
export PGHOST
export PGPORT=55437 PGUSER=postgres PGDATABASE=postgres
cluster="$PGHOST/data"
trap 'if [[ -f "$cluster/postmaster.pid" ]]; then pg_ctl -D "$cluster" -m immediate -w stop >/dev/null; fi; if [[ "$cluster" == */ft.????????/data ]]; then rm -rf -- "$PGHOST"; fi' EXIT
initdb -D "$cluster" -U postgres --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$cluster" -l "$PGHOST/server.log" -o "-k '$PGHOST' -h '' -p $PGPORT" -w start >/dev/null || { cat "$PGHOST/server.log"; exit 1; }
db() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
db <<'SQL'
create role anon;
create role authenticated;
create role service_role bypassrls;
SQL
createdb fresh
for PGDATABASE in postgres fresh; do
export PGDATABASE
echo "Testing $PGDATABASE"
db <<'SQL'
create schema auth;
create function auth.jwt() returns jsonb language sql stable as
  $$ select jsonb_build_object('session_id',current_setting('request.jwt.claim.session_id',true)) $$;
create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz,
  ip inet, not_after timestamptz);

create table auth.users(id uuid primary key, email text default 'fixture@example.invalid', raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select current_user::text $$;
grant usage on schema auth to anon,authenticated,service_role;
SQL
if [[ $PGDATABASE == postgres ]]; then
  db <<'SQL'
create schema extensions;
create extension "uuid-ossp" schema extensions;
grant usage on schema extensions to anon,authenticated,service_role;
SQL
  db -f supabase/schema.sql
  db -1 -f supabase/migrations/20261122000000_fintrack_baseline.sql
db <<'SQL'
insert into auth.users values ('10000000-0000-4000-8000-000000000003');
insert into public.wallets(user_id,display_name,wallet_type,initial_balance,current_balance)
  values ('10000000-0000-4000-8000-000000000003','Existing wallet','cash',1,1);
insert into public.transactions(id,user_id,wallet_id,type,amount,deleted_at)
  select '94000000-0000-4000-8000-000000000001',user_id,id,'income',2,now() from public.wallets;
insert into public.devices(user_id,device_id,device_name,fcm_token)
  select '10000000-0000-4000-8000-000000000003','legacy-'||n,'Legacy','duplicate-token' from generate_series(1,2) n;
SQL
for migration in supabase/migrations/202612*.sql; do db -1 -f "$migration"; done
db <<'SQL'
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000003';
do $$
declare
  seeded jsonb:=public.pull_data(1790000000000);
  later jsonb;
begin
  assert (select count(*)=2 from public.devices where fcm_token is null);
  assert cardinality(public.legacy_restore_candidates(auth.uid(),array['94000000-0000-4000-8000-000000000001']::uuid[]))=1;
  assert seeded#>>'{changes,wallets,created,0,display_name}'='Existing wallet';
  later:=public.pull_mobile_data(auth.uid(),(seeded->>'timestamp')::bigint);
  assert later#>'{changes,wallets,created}'='[]'::jsonb;
  update public.wallets set display_name='After migration' where user_id=auth.uid();
  later:=public.pull_mobile_data(auth.uid(),(seeded->>'timestamp')::bigint);
  assert later#>>'{changes,wallets,updated,0,display_name}'='After migration';
end;
$$;
SQL
else
  for migration in supabase/migrations/*.sql; do db -1 -f "$migration"; done
  db <<'SQL'
do $$ begin
  begin
    insert into auth.users(id) values (gen_random_uuid());
    raise exception 'fresh signup was not gated';
  exception when insufficient_privilege then null; end;
end $$;
SQL
  export PGOPTIONS='-c app.allowed_email=fixture@example.invalid'
fi
db -f supabase/tests/phase1a.sql
approve() {
  db <<'SQL'
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
select public.approve_inbox('70000000-0000-4000-8000-000000000004',500,'transfer',
  '20000000-0000-4000-8000-000000000001','2026-01-01','payment','20000000-0000-4000-8000-000000000003');
SQL
}
approve & first=$!
approve & second=$!
wait "$first"
wait "$second"
db <<'SQL'
do $$
begin
  assert (select current_balance=99.5 from public.wallets where display_name='A');
  assert (select current_balance=1.5 from public.wallets where display_name='Credit');
  assert (select count(*)=1 from public.transactions where note='payment');
end;
$$;
SQL
echo "Phase 1A database checks passed"

db -1 -f supabase/tests/phase1b.sql
issue_device_key() {
  db -At <<'SQL'
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set request.jwt.claim.session_id='81000000-0000-4000-8000-000000000003';
do $$
begin
  perform public.create_webhook_credential('android-b');
  raise notice 'issued';
exception when sqlstate 'P0001' then
  assert sqlerrm='Revoke the existing credential first';
  raise notice 'conflict';
end;
$$;
SQL
}
issue_device_key 2>"$PGHOST/first.log" & first=$!
issue_device_key 2>"$PGHOST/second.log" & second=$!
wait "$first" || { cat "$PGHOST/first.log"; exit 1; }
wait "$second" || { cat "$PGHOST/second.log"; exit 1; }
grep -q 'issued' "$PGHOST/first.log" "$PGHOST/second.log"
grep -q 'conflict' "$PGHOST/first.log" "$PGHOST/second.log"
db <<'SQL'
do $$ begin
  assert (select count(*)=1 from public.webhook_credentials where device_id='android-b' and is_active);
end $$;
SQL
echo "Phase 1B device, login history and concurrent webhook issuance checks passed"
db -f supabase/tests/phase1a_sync.sql
echo "Concurrent pull, account binding, offline delete, restore, purge and adjustment checks passed"
db -f supabase/tests/phase1c.sql
echo "Phase 1C checks passed ($PGDATABASE)"
db -1 -f supabase/tests/phase1c1.sql
# Both devices start from the same cursor. The stale deleter must pull again.
db <<'SQL'
insert into public.wallets(id,user_id,display_name,wallet_type,initial_balance,current_balance)
  values('99000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Concurrent','cash',100,100);
SQL
race_cursor=$(db -Atc "select revision from public.mobile_sync_clocks where user_id='10000000-0000-4000-8000-000000000001'")
race_wallet() {
  db -v cursor="$race_cursor" -v change="$1" <<'SQL'
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
set test.cursor=:'cursor';
set test.change=:'change';
do $$
declare payload jsonb:=current_setting('test.change')::jsonb;
begin
  begin
    perform public.push_mobile_data(auth.uid(),payload,current_setting('test.cursor')::bigint);
  exception when serialization_failure then
    perform public.push_mobile_data(auth.uid(),payload,(public.pull_data(0)->>'timestamp')::bigint);
  end;
end $$;
SQL
}
race_wallet '{"wallets":{"deleted":["99000000-0000-4000-8000-000000000001"]}}' & first=$!
race_wallet '{"transactions":{"created":[{"id":"99000000-0000-4000-8000-000000000002","wallet_id":"99000000-0000-4000-8000-000000000001","amount":15,"type":"expense","date":"2026-12-19"}]}}' & second=$!
wait "$first"
wait "$second"
db <<'SQL'
do $$
declare
  wid uuid:='99000000-0000-4000-8000-000000000001';
  tid uuid:='99000000-0000-4000-8000-000000000002';
begin
  if (select deleted_at is null from public.wallets where id=wid) then
    assert (select current_balance=85 from public.wallets where id=wid);
    assert exists(select from public.transactions where id=tid and deleted_at is null);
    assert exists(select from public.mobile_sync_conflicts where record_id=wid and kind='wallet');
  else
    assert (select current_balance=100 from public.wallets where id=wid);
    assert not exists(select from public.transactions where id=tid);
    assert exists(select from public.mobile_sync_conflicts where record_id=tid and kind='transaction');
  end if;
end $$;
SQL
echo "Phase 1C.1 checks passed ($PGDATABASE)"
done
