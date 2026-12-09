-- 0082: dokumenty źródłowe faktur kosztowych (PDF / skan / zdjęcie) + waluta obca.
-- Idempotentna. Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql
--
-- Po co: faktury od dostawców spoza KSeF (zagraniczne albo krajowe wystawione poza systemem)
-- nie mają XML-a z KSeF, więc trzeba móc dołączyć sam dokument i zarejestrować go jako wydatek.
--
-- Model danych:
--   * plik leży w PRYWATNYM buckecie Storage `invoice-docs`, ścieżka: <tenant_id>/<invoice_id>/<plik>,
--   * invoices.doc_file_* trzyma ścieżkę i metadane pliku,
--   * waluta obca: invoices.currency (istnieje od 0001) = waluta dokumentu; pozycje faktury są w tej
--     walucie, a total_net/vat/gross w nagłówku są ZAWSZE w PLN (przeliczone po exchange_rate),
--     żeby sumy kosztów na liście i w statystykach pozostały spójne. Kwota oryginalna: foreign_total_gross.

alter table public.invoices
  add column if not exists doc_file_path     text,
  add column if not exists doc_file_name     text,
  add column if not exists doc_file_type     text,
  add column if not exists doc_file_size     integer,
  add column if not exists exchange_rate     numeric,
  add column if not exists foreign_total_gross numeric;

comment on column public.invoices.doc_file_path is
  'Ścieżka dokumentu w buckecie invoice-docs (<tenant_id>/<invoice_id>/<plik>); NULL = brak załączonego pliku';
comment on column public.invoices.exchange_rate is
  'Kurs waluty dokumentu do PLN (tylko faktury kosztowe w walucie obcej); NULL dla PLN';
comment on column public.invoices.foreign_total_gross is
  'Kwota brutto w walucie dokumentu (invoices.currency); total_* w nagłówku są w PLN';

-- ── Bucket (prywatny, 10 MB, PDF + obrazy) ──────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'invoice-docs', 'invoice-docs', false, 10485760,
  array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ── Dostęp: tylko własny tenant (pierwszy segment ścieżki = tenant_id z JWT) ─
drop policy if exists invoice_docs_select on storage.objects;
create policy invoice_docs_select on storage.objects
  for select to authenticated
  using (bucket_id = 'invoice-docs' and (storage.foldername(name))[1] = pd_current_tenant()::text);

drop policy if exists invoice_docs_insert on storage.objects;
create policy invoice_docs_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'invoice-docs' and (storage.foldername(name))[1] = pd_current_tenant()::text);

drop policy if exists invoice_docs_update on storage.objects;
create policy invoice_docs_update on storage.objects
  for update to authenticated
  using (bucket_id = 'invoice-docs' and (storage.foldername(name))[1] = pd_current_tenant()::text)
  with check (bucket_id = 'invoice-docs' and (storage.foldername(name))[1] = pd_current_tenant()::text);

drop policy if exists invoice_docs_delete on storage.objects;
create policy invoice_docs_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'invoice-docs' and (storage.foldername(name))[1] = pd_current_tenant()::text);
