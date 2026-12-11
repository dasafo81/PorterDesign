-- 0084: automatyczne pobieranie faktur z KSeF (co godzinę, bez otwartej aplikacji)
--
-- Jak to działa:
--   pg_cron (co godzinę, minuta 17) → private.pd_ksef_autosync_dispatch()
--   → dla każdego podmiotu z tokenem KSeF wysyła (pg_net, asynchronicznie) żądanie do
--     Edge Function ksef-autosync → ksef-session + ksef-receive (okno ostatnich 14 dni).
--
-- WYMAGANE JEDNORAZOWO PO URUCHOMIENIU MIGRACJI:
--   1) Wygeneruj długi losowy sekret (min. 24 znaki), np.: openssl rand -hex 32
--   2) Ustaw go w funkcjach:  supabase secrets set KSEF_CRON_SECRET=<sekret>
--   3) Zapisz ten sam sekret w bazie (SQL Editor):
--        select vault.create_secret('<sekret>', 'ksef_cron_secret');
--   4) Wdróż funkcje:
--        supabase functions deploy ksef-autosync --no-verify-jwt
--        supabase functions deploy ksef-session  --no-verify-jwt
--        supabase functions deploy ksef-receive  --no-verify-jwt
-- Bez kroku 3 dispatcher nic nie wysyła (tylko NOTICE), więc migracja jest bezpieczna.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Stan ostatniego automatycznego pobrania (widoczny w panelu Faktury) i wyłącznik per podmiot.
alter table public.entities
  add column if not exists ksef_auto_sync          boolean not null default true,
  add column if not exists ksef_last_auto_sync_at  timestamptz,
  add column if not exists ksef_last_auto_sync_ok  boolean,
  add column if not exists ksef_last_auto_sync_msg text;

comment on column public.entities.ksef_auto_sync is
  'Automatyczne godzinowe pobieranie faktur z KSeF (pg_cron → ksef-autosync)';

create schema if not exists private;

create or replace function private.pd_ksef_autosync_dispatch()
returns integer
language plpgsql
security definer
set search_path = public, extensions, vault, net
as $$
declare
  v_secret text;
  v_url    text := 'https://rkcidwusjzvfwxszotnb.supabase.co/functions/v1/ksef-autosync';
  r        record;
  n        integer := 0;
begin
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'ksef_cron_secret' limit 1;
  if v_secret is null or length(v_secret) < 24 then
    raise notice 'ksef autosync: brak sekretu ksef_cron_secret w vault — pomijam';
    return 0;
  end if;

  for r in
    select e.tenant_id, e.id as entity_id
    from public.entities e
    join public.ksef_credentials k
      on k.tenant_id = e.tenant_id and k.entity_id = e.id and k.token_encrypted is not null
    join public.tenants t on t.id = e.tenant_id
    where e.ksef_auto_sync
      and coalesce(t.is_demo, false) = false
      and (
        t.subscription_status = 'active'
        or (t.subscription_status = 'trialing' and (t.trial_ends_at is null or t.trial_ends_at > now()))
      )
  loop
    perform net.http_post(
      url     := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
      body    := jsonb_build_object('tenantId', r.tenant_id, 'entityId', r.entity_id),
      timeout_milliseconds := 140000
    );
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function private.pd_ksef_autosync_dispatch() from public, anon, authenticated;

-- Harmonogram: co godzinę w 17. minucie (idempotentnie).
do $$
begin
  perform cron.unschedule('ksef-autosync')
  where exists (select 1 from cron.job where jobname = 'ksef-autosync');
  perform cron.schedule('ksef-autosync', '17 * * * *', 'select private.pd_ksef_autosync_dispatch()');
end $$;
