-- ── KONTAKTY: w bazie tylko ci, z którymi był deal w CRM lub faktura ────────────
-- Wycena z zapytania, na którą nie było odpowiedzi, NIE jest kontaktem. Aplikacja
-- przestała zakładać kontakt przy nowej wycenie; kontakt „klient” powstaje dopiero
-- przy pierwszym dealu w CRM (albo przy fakturze → „jednorazowa”).
--
-- 1) Klienci z dealem, którzy nie mają jeszcze kontaktu → dostają kontakt „klient”.
-- 2) Kontakty „klient” utworzone z samych wycen (bez dealu, bez faktury, bez własnych
--    notatek/tagów/osób kontaktowych/NIP) → USUWANE. Wyceny zostają, tracą tylko
--    powiązanie contact_id (on delete set null). Faktur ten skrypt nie dotyka.
--
-- Uruchom NAJPIERW 0087. Skrypt ma podgląd przed usunięciem (pierwsze dwa selecty).
-- Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

begin;

-- ── KONTROLA PRZED ────────────────────────────────────────────────────────
select
  (select count(*) from contacts where role = 'klient')                     as klienci_teraz,
  (select count(distinct c.id) from clients c join deals d on d.client_id = c.id
     where c.contact_id is null and trim(c.name) <> ''
       and lower(trim(c.name)) not in ('nowy klient','nowy klient ai','klient'))  as klienci_z_dealem_bez_kontaktu;

-- Do usunięcia (przejrzyj listę przed commit):
select m.id, m.name, m.phone, m.email, m.created_at
from contacts m
where m.role = 'klient'
  and exists     (select 1 from clients c where c.contact_id = m.id)
  and not exists (select 1 from clients c join deals d on d.client_id = c.id where c.contact_id = m.id)
  and not exists (select 1 from invoices i where i.contact_id = m.id)
  and coalesce(m.notes,'') = '' and coalesce(m.nip,'') = ''
  and coalesce(array_length(m.tags,1),0) = 0
  and m.persons = '[]'::jsonb
order by m.created_at desc;

-- ── 1) klienci z dealem bez kontaktu → podpięcie istniejącego albo nowy kontakt ──
create or replace function pd_norm_phone(p text) returns text language sql immutable as $$
  select nullif(right(regexp_replace(coalesce(p,''), '\D', '', 'g'), 9), '')
$$;

update clients c
set contact_id = m.id
from contacts m
where c.contact_id is null
  and exists (select 1 from deals d where d.client_id = c.id)
  and trim(c.name) <> '' and lower(trim(c.name)) not in ('nowy klient','nowy klient ai','klient')
  and m.tenant_id = c.tenant_id
  and m.role in ('klient','jednorazowa')
  and lower(trim(m.name)) = lower(trim(c.name))
  and (pd_norm_phone(m.phone) is null or pd_norm_phone(c.phone) is null or pd_norm_phone(m.phone) = pd_norm_phone(c.phone));

insert into contacts (tenant_id, kind, role, name, street, postal, city, email, phone)
select distinct on (c.tenant_id, lower(trim(c.name)), coalesce(pd_norm_phone(c.phone),''))
  c.tenant_id, 'osoba', 'klient', trim(c.name),
  coalesce(c.addr,''), coalesce(c.postal,''), coalesce(c.city,''), coalesce(c.email,''), coalesce(c.phone,'')
from clients c
where c.contact_id is null
  and exists (select 1 from deals d where d.client_id = c.id)
  and trim(c.name) <> '' and lower(trim(c.name)) not in ('nowy klient','nowy klient ai','klient')
order by c.tenant_id, lower(trim(c.name)), coalesce(pd_norm_phone(c.phone),''), c.id;

update clients c
set contact_id = m.id
from contacts m
where c.contact_id is null
  and exists (select 1 from deals d where d.client_id = c.id)
  and trim(c.name) <> '' and lower(trim(c.name)) not in ('nowy klient','nowy klient ai','klient')
  and m.tenant_id = c.tenant_id
  and m.role in ('klient','jednorazowa')
  and lower(trim(m.name)) = lower(trim(c.name))
  and (pd_norm_phone(m.phone) is null or pd_norm_phone(c.phone) is null or pd_norm_phone(m.phone) = pd_norm_phone(c.phone));

-- klient z dealem nie może być „jednorazowa”
update contacts m set role = 'klient', updated_at = now()
where m.role = 'jednorazowa'
  and exists (select 1 from clients c join deals d on d.client_id = c.id where c.contact_id = m.id);

drop function pd_norm_phone(text);

-- ── 2) usunięcie kontaktów z samych wycen (bez dealu i bez faktury) ───────────
delete from contacts m
where m.role = 'klient'
  and exists     (select 1 from clients c where c.contact_id = m.id)
  and not exists (select 1 from clients c join deals d on d.client_id = c.id where c.contact_id = m.id)
  and not exists (select 1 from invoices i where i.contact_id = m.id)
  and coalesce(m.notes,'') = '' and coalesce(m.nip,'') = ''
  and coalesce(array_length(m.tags,1),0) = 0
  and m.persons = '[]'::jsonb;

-- ── KONTROLA PO ──────────────────────────────────────────────────────────
select role, count(*) from contacts group by role order by 2 desc;

commit;
