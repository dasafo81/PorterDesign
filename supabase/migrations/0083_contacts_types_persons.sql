-- ── KONTAKTY (dawniej Kontrahenci): nowe typy + osoby kontaktowe ────────────────
-- Rodzaj (contacts.kind): firma | osoba (osoba prywatna) — bez zmian.
-- Typ (contacts.role): klient | producent | podwykonawca | projektant | wspolpraca | przedstawiciel
--   Dotychczasowe wartości: dostawca → producent, oba → klient.
-- Osoby kontaktowe (contacts.persons): tablica JSON
--   [{ "name": "Jan Kowalski", "role": "przedstawiciel|biuro|zamowienia", "email": "", "phone": "" }]
-- Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

alter table contacts
  add column if not exists persons jsonb not null default '[]'::jsonb;

update contacts set role = 'producent' where role = 'dostawca';
update contacts set role = 'klient'    where role = 'oba';
