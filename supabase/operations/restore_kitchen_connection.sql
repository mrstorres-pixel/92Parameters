-- INCIDENT RECOVERY: paste this ENTIRE file into the café Supabase SQL Editor.
-- Pause kitchen actions while it runs; refresh kitchen tablets afterward.
-- First repair conflict handling. No business records or access rules change.
-- A stale revision is an application conflict, not a transient serialization
-- failure. PostgREST can retry SQLSTATE 40001 forever; PT409 returns HTTP 409.
-- Changes function error codes only. Preserves their bodies, grants, security
-- modes and all existing receipts, stock, payments, orders and ticket records.
-- Existing looping backend processes must be stopped separately after this runs.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '20s';

do $repair$
declare
  fn record;
  definition text;
  repaired text;
  seen integer := 0;
begin
  for fn in
    select p.oid, p.proname from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'app_dispatch_v1', 'app_ticket_action_v1', 'app_checkout_v1',
      'app_save_bill_v1', 'app_link_bill_v1'
    )
  loop
    seen := seen + 1;
    definition := pg_get_functiondef(fn.oid);
    repaired := regexp_replace(definition,
      $pattern$errcode[[:space:]]*=[[:space:]]*'40001'$pattern$,
      'errcode=''PT409''', 'gi');
    if repaired <> definition then execute repaired; end if;
  end loop;
  if seen <> 5 then
    raise exception 'Expected all five secure POS functions; found %. Repair was rolled back.', seen;
  end if;
end
$repair$;

notify pgrst, 'reload schema';
commit;

select p.proname as function_name,
  case when pg_get_functiondef(p.oid) ~ $pattern$errcode[[:space:]]*=[[:space:]]*'40001'$pattern$
    then 'NEEDS REVIEW' else 'Conflict retry loop fixed' end as status
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
  'app_dispatch_v1', 'app_ticket_action_v1', 'app_checkout_v1',
  'app_save_bill_v1', 'app_link_bill_v1'
)
order by p.proname;


-- A function repair does not stop requests already looping inside PostgREST.
-- Clear only PostgREST connections whose current or most recent statement is
-- the kitchen ticket-action RPC identified in the error logs. Checkout, payment,
-- cash, reporting and other connections are not selected by this operation.
select pid as kitchen_backend, pg_terminate_backend(pid) as stopped
from pg_stat_activity
where datname = current_database()
  and usename = 'authenticator'
  and backend_type = 'client backend'
  and pid <> pg_backend_pid()
  and position('app_ticket_action_v1' in query) > 0;
