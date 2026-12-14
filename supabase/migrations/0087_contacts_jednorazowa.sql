-- ── KONTAKTY: nowy typ „Jednorazowa transakcja” ────────────────────────────────
-- Typ „klient” = z kontaktem był deal w CRM (deals.client_id → clients.contact_id).
-- Kontakt typu „klient” BEZ żadnego dealu, ale z fakturą (strona faktury) → „jednorazowa”.
-- Kontakty bez dealu i bez faktury (np. sama wycena) zostają „klient” — nie ruszamy ich.
-- W aplikacji: pierwszy deal w CRM awansuje „jednorazowa” z powrotem na „klient”,
-- a nowy kontakt zapisany z faktury sprzedażowej dostaje od razu „jednorazowa”.
-- Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

begin;

-- KONTROLA PRZED
select role, count(*) from contacts group by role order by 2 desc;

update contacts m
set role = 'jednorazowa', updated_at = now()
where m.role = 'klient'
  and not exists (
    select 1 from clients c join deals d on d.client_id = c.id
    where c.contact_id = m.id
  )
  and exists (select 1 from invoices i where i.contact_id = m.id);

-- KONTROLA PO
select role, count(*) from contacts group by role order by 2 desc;

-- Klienci nadal bez dealu i bez faktury (np. same wyceny) — do decyzji
select count(*) as klienci_bez_dealu_i_faktury
from contacts m
where m.role = 'klient'
  and not exists (select 1 from clients c join deals d on d.client_id = c.id where c.contact_id = m.id)
  and not exists (select 1 from invoices i where i.contact_id = m.id);

commit;
