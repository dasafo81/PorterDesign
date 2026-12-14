-- supabase/migrations/0086_mail_folders.sql
-- ── WŁASNE FOLDERY POCZTY ───────────────────────────────────────────────────
-- Foldery utworzone w module Mail ("+ Nowy folder") żyły wyłącznie w pamięci
-- przeglądarki i znikały po wyjściu z poczty. Tu zapisujemy je per tenant,
-- razem z przypisaniem wiadomości do folderów (przeniesienie do własnego folderu
-- nie istnieje po stronie Outlooka/Gmaila — to jest widok aplikacji).
--
-- Jeden wiersz na tenant:
--   folders     — [{"id":"f_1700000000000","label":"Realizacje","icon":"📁","system":false}]
--   assignments — {"<id wiadomości>":"<id folderu>"}

create table if not exists mail_folders (
  tenant_id   uuid primary key default (((auth.jwt() -> 'app_metadata'::text) ->> 'tenant_id'::text))::uuid,
  folders     jsonb not null default '[]'::jsonb,
  assignments jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table mail_folders enable row level security;

create policy "tenant_iso_mail_folders" on mail_folders
  using (tenant_id = (((auth.jwt() -> 'app_metadata'::text) ->> 'tenant_id'::text))::uuid);

create policy "tenant_iso_mail_folders_insert" on mail_folders for insert
  with check (tenant_id = (((auth.jwt() -> 'app_metadata'::text) ->> 'tenant_id'::text))::uuid);

drop policy if exists subscription_gate on mail_folders;
create policy subscription_gate on mail_folders
  as restrictive for all to authenticated
  using (private.pd_subscription_active())
  with check (private.pd_subscription_active());

comment on table mail_folders is
  'Własne foldery modułu Mail + przypisanie wiadomości do folderów. Jeden wiersz na tenant.';
