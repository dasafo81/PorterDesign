-- ── Zmiany w wycenie uzupełniają puste dane powiązanego kontaktu ────────────────
-- Kontakt powstaje przy założeniu wyceny (np. z samym imieniem „Agata”), a późniejsze
-- uzupełnienie wyceny (nazwisko, telefon, e-mail, adres) nie wracało do kontaktu —
-- kontakt zostawał pusty. Ten trigger przy zapisie wyceny:
--   * uzupełnia WYŁĄCZNIE puste pola kontaktu (telefon, e-mail, adres, kod, miasto),
--   * gdy nazwa kontaktu to samo imię, a wycena zaczyna się od tego imienia + nazwisko,
--     dopełnia nazwę do „Imię Nazwisko” (tylko dwa pierwsze słowa — reszta to etykieta
--     wyceny: „Parter”, „jadalnia” itd.) i ustawia rodzaj „osoba”.
-- Nic wypełnionego nie jest nadpisywane. Istniejące braki uzupełnisz w aplikacji:
-- Kontakty → „Uzupełnij braki” (z podglądem i zaznaczaniem).
-- Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

create or replace function pd_sync_client_to_contact() returns trigger
language plpgsql as $$
declare
  w1 text := split_part(btrim(new.name), ' ', 1);
  w2 text := split_part(btrim(new.name), ' ', 2);
begin
  if new.contact_id is null then return new; end if;

  update contacts c set
    phone  = case when btrim(coalesce(c.phone,''))  = '' then coalesce(new.phone,'')  else c.phone  end,
    email  = case when btrim(coalesce(c.email,''))  = '' then coalesce(new.email,'')  else c.email  end,
    street = case when btrim(coalesce(c.street,'')) = '' then coalesce(new.addr,'')   else c.street end,
    postal = case when btrim(coalesce(c.postal,'')) = '' then coalesce(new.postal,'') else c.postal end,
    city   = case when btrim(coalesce(c.city,''))   = '' then coalesce(new.city,'')   else c.city   end,
    name   = case
               when position(' ' in btrim(c.name)) = 0 and btrim(c.name) <> ''
                    and lower(w1) = lower(btrim(c.name))
                    and w2 ~ '^[A-ZĄĆĘŁŃÓŚŹŻ][A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż''-]+$'
               then w1 || ' ' || w2 else c.name end,
    kind   = case
               when position(' ' in btrim(c.name)) = 0 and btrim(c.name) <> ''
                    and lower(w1) = lower(btrim(c.name))
                    and w2 ~ '^[A-ZĄĆĘŁŃÓŚŹŻ][A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż''-]+$'
               then 'osoba' else c.kind end,
    updated_at = now()
  where c.id = new.contact_id
    and c.tenant_id = new.tenant_id
    and (
      (btrim(coalesce(c.phone,''))  = '' and btrim(coalesce(new.phone,''))  <> '') or
      (btrim(coalesce(c.email,''))  = '' and btrim(coalesce(new.email,''))  <> '') or
      (btrim(coalesce(c.street,'')) = '' and btrim(coalesce(new.addr,''))   <> '') or
      (btrim(coalesce(c.postal,'')) = '' and btrim(coalesce(new.postal,'')) <> '') or
      (btrim(coalesce(c.city,''))   = '' and btrim(coalesce(new.city,''))   <> '') or
      (position(' ' in btrim(c.name)) = 0 and btrim(c.name) <> '' and lower(w1) = lower(btrim(c.name)) and w2 <> '')
    );
  return new;
end $$;

drop trigger if exists trg_client_to_contact on clients;
create trigger trg_client_to_contact
  after insert or update of name, phone, email, addr, postal, city, contact_id on clients
  for each row execute function pd_sync_client_to_contact();
