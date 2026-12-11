-- 0085: nowa lista szablonów maili — dopasowana do tego, co faktycznie wysyłamy (analiza 25 ostatnich wysłanych maili).
--
-- Co robi:
--  1) Kopia zapasowa CAŁEJ tabeli mail_templates do public.mail_templates_backup_0085 (tylko przy pierwszym uruchomieniu).
--  2) Ustawia listę 13 szablonów w nowej kolejności (sort_order) z nazwami i ikonami z kodu (src/lib/mailTemplates.js):
--     oferty dla klienta → płatności → po realizacji → dostawcy i szwalnie.
--  3) Treść (temat + body) NADPISUJE tylko tam, gdzie wysyłki pokazały rozbieżność z szablonem:
--     wstepna (5 tygodni, zdanie o zmianie wyceny, bez „rolet rzymskich" na sztywno, bez zdania o okresie przedświątecznym),
--     wycena_po_spotkaniu (5 tygodni), instrukcja_prania i opinia (bez podwójnego zakończenia, jeden link),
--     zamowienie_tkaniny (styl „Zamówienie p. …" + cena belkowa + dopisek na przesyłce),
--     zlecenie_szycia (NOWY — dotąd treść była zaszyta w kodzie).
--     Pozostałe szablony (faktura, ponaglenie, faktura_zaliczkowa, wycena_eko_owu, wplata_start, eko_start,
--     zamowienie_osprzetu) zachowują dotychczasową treść z bazy — zmienia się tylko nazwa, ikona i kolejność.
--  4) Załączniki szablonów (template_files) i pozostałe kolumny zostają bez zmian.
--  5) USUWA z listy wszystkie inne szablony tego tenanta (własne, stare, „Własny" itp.) — ich treść jest w kopii
--     zapasowej z kroku 1. Pliki tych szablonów w Storage nie są kasowane.
-- Dotyczy szablonów Porter Design (najstarszy tenant z szablonami maili, jak w 0057/0077/0079).
-- Idempotentna. Uruchom w Supabase SQL Editor:
-- https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

do $mig$
declare
  v_tenant uuid;
begin
  select id into v_tenant from public.tenants
   where id in (select tenant_id from public.mail_templates)
   order by created_at asc limit 1;
  if v_tenant is null then
    raise exception 'Brak tenanta z szablonami maili (tabela mail_templates jest pusta?)';
  end if;

  -- 1) Kopia zapasowa (raz): przywrócenie = insert z mail_templates_backup_0085 z powrotem do mail_templates
  if to_regclass('public.mail_templates_backup_0085') is null then
    create table public.mail_templates_backup_0085 as select * from public.mail_templates;
    alter table public.mail_templates_backup_0085 enable row level security;  -- bez polityk: niedostępna dla anon
  end if;

  create temp table new_tpl (
    template_id text primary key, label text, icon text, subject text, body text, sort_order int, rewrite boolean
  ) on commit drop;

  insert into new_tpl (template_id, label, icon, subject, body, sort_order, rewrite) values
    ('wstepna', $l$Wstępna wycena$l$, '📨', $s$Wycena aranżacji okiennych$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>Dziękuję za przesłane zapytanie, w odpowiedzi przesyłam wstępną, orientacyjną wycenę oraz informacje odnośnie rodzajów szycia w ofercie. Wycena może ulec zmianie po uwzględnieniu wyboru tkanin, dodatkowych ustaleń i warunków montażowych.</div><div><br></div><div>Podane ceny są cenami brutto, wyszczególniony jest również koszt montażu, obejmujący montaż osprzętu, powieszenie, wyprasowanie i ułożenie dekoracji.</div><div><br></div><div>Informacje organizacyjne:</div><div><br></div><div><b>Spotkanie:</b> W przypadku zainteresowania, umawiamy się na spotkanie u Państwa na dobór tkanin i wykonanie dokładnego pomiaru. Koszt spotkania wynosi 250 zł i jest odejmowany od całości zamówienia. Po spotkaniu przesyłam dokładną wycenę.</div><div><b>Warunki płatności:</b> Rozpoczęcie zamówienia następuje po wpłacie zaliczki w wysokości 50% wartości zlecenia.</div><div><b>Czas realizacji:</b> Wynosi ok. 5 tygodni od momentu zaksięgowania wpłaty.</div><div><br></div><div>W razie jakichkolwiek pytań, pozostaję do dyspozycji.</div>$b$, 1, true),
    ('wycena_po_spotkaniu', $l$Wycena po spotkaniu$l$, '📋', $s$Oferta aranżacji okiennych$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>Bardzo dziękuję za niezwykle miłe spotkanie. Zgodnie z naszymi ustaleniami, w załączniku przesyłam ofertę oraz dokładne informacje dotyczące aranżacji okiennych.</div><div><br></div><div>Poniżej przesyłam kluczowe informacje organizacyjne:</div><div><br></div><div><b>Warunki płatności:</b> Rozpoczęcie zamówienia następuje po wpłacie zaliczki w wysokości 50% wartości zlecenia.</div><div><b>Czas realizacji:</b> Wynosi ok. 5 tygodni od momentu zaksięgowania wpłaty.</div><div><br></div><div>Jeśli akceptują Państwo przedstawioną ofertę i przechodzimy do działania, bardzo proszę o potwierdzenie oraz przesłanie danych do wystawienia faktury na wspomnianą zaliczkę.</div><div><br></div><div>W razie jakichkolwiek pytań do załączonego projektu, pozostaję do dyspozycji.</div>$b$, 2, true),
    ('wycena_eko_owu', $l$Zamówienie i OWU$l$, '📎', $s$Aranżacje okienne - zamówienie i OWU$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>w załączeniu przesyłam zamówienie aranżacji okiennych oraz Ogólne Warunki Umowy (OWU).</div><div><br></div><div>Bardzo proszę o zapoznanie się z OWU. Zgodnie z nimi dokonanie wpłaty jest równoznaczne z zapoznaniem się z ich treścią i pełną akceptacją.</div><div><br></div><div>W razie jakichkolwiek pytań pozostaję do dyspozycji.</div>$b$, 3, false),
    ('faktura_zaliczkowa', $l$Faktura zaliczkowa i OWU$l$, '💶', $s$Faktura nr {numer} i Ogólne Warunki Umowy$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>w załączeniu przesyłamy fakturę nr <b>{numer}</b> oraz Ogólne Warunki Umowy (OWU).</div>$b$, 4, false),
    ('wplata_start', $l$Potwierdzenie wpłaty i start realizacji$l$, '✅', $s$Potwierdzenie wpłaty i rozpoczęcie realizacji zamówienia$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>potwierdzam zarejestrowanie wpłaty{wplata} i informuję, że rozpoczynamy realizację zamówienia.</div><div><br></div><div>{terminZdanie}</div>$b$, 5, false),
    ('eko_start', $l$Zamówienie, OWU i start realizacji (EKO)$l$, '📦', $s$Aranżacje okienne - szczegóły zamówienia i rozpoczęcie realizacji$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>przesyłamy szczegóły zamówienia oraz Ogólne Warunki Umowy (OWU) i przystępujemy do realizacji.</div><div><br></div><div>Jeśli mieliby Państwo jeszcze jakieś uwagi do zamówienia, mamy 2 dni na wprowadzenie modyfikacji.</div>$b$, 6, false),
    ('faktura', $l$Faktura$l$, '🧾', $s$Faktura nr {numer} — {sprzedawca}$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>w załączeniu przesyłam fakturę nr <b>{numer}</b> na kwotę <b>{kwota}</b>{czesc}.</div><div><br></div><div>{terminZdanie}</div><div><br></div><div>Dziękujemy za współpracę. W razie jakichkolwiek pytań pozostaję do dyspozycji.</div>$b$, 7, false),
    ('ponaglenie', $l$Ponaglenie do zapłaty$l$, '⏰', $s$Przypomnienie o płatności — faktura nr {numer}$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>uprzejmie przypominam, że termin płatności faktury nr <b>{numer}</b> na kwotę <b>{kwota}</b> upłynął{terminZdanie}.</div><div><br></div><div>Jeśli wpłata została już zrealizowana, proszę potraktować tę wiadomość jako bezprzedmiotową. W przeciwnym razie bardzo proszę o uregulowanie należności w najbliższym możliwym terminie.</div><div><br></div><div>Fakturę przesyłam ponownie w załączeniu. W razie jakichkolwiek pytań pozostaję do dyspozycji.</div>$b$, 8, false),
    ('instrukcja_prania', $l$Instrukcja prania i czyszczenia$l$, '🧼', $s$Instrukcja prania i czyszczenia aranżacji okiennych$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>Pięknie dziękuję za zaufanie. Cieszę się, że dekoracje okienne są już na swoim miejscu i dopełniają przestrzeń.</div><div><br></div><div>Przesyłam w załączniku praktyczną instrukcję pielęgnacji. Zachęcam do zachowania pliku na przyszłość – wskazówki w nim zawarte będą pomocne zwłaszcza przy pierwszym praniu lub czyszczeniu po sezonie.</div><div><br></div><div>W przypadku jakichkolwiek pytań służę pomocą.</div>$b$, 9, true),
    ('opinia', $l$Prośba o opinię$l$, '⭐', $s$Drobna sprawa i wielka prośba 😉$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>Chciałabym bardzo podziękować za naszą współpracę, która była dla mnie czystą przyjemnością 🙂</div><div><br></div><div>Piszę z małą, serdeczną prośbą. Wkładam mnóstwo energii w to, co robię i zależy mi, aby moje usługi dawały jak najlepsze efekty. Każda opinia to dla mnie najlepszy kompas na przyszłość i ogromna pomoc w rozwoju marki.</div><div><br></div><div>Będzie mi bardzo miło, jeśli podzielą się Państwo swoimi wrażeniami. To zajmie tylko chwilę, a mi da świetną motywację do dalszego działania!</div><div><br></div><div>Wystarczy kliknąć w link:</div><div>👉 Google: https://g.page/r/CR7udABsD3C-EAE/review</div><div><br></div><div>Z góry ogromnie dziękuję za Państwa czas.</div>$b$, 10, true),
    ('zamowienie_tkaniny', $l$Zamówienie tkaniny$l$, '🧵', $s$Zamówienie p. {clientName}$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>Bardzo proszę o realizację zamówienia na tkaninę — pozycje, metraż i adres wysyłki w załączeniu. Cena belkowa zgodnie z wcześniejszymi ustaleniami.</div><div><br></div><div>Proszę o wysyłkę z dopiskiem: <b>Porter Design, zlecenie p. {clientName}</b>.</div><div><br></div><div>Proszę o potwierdzenie przyjęcia zamówienia i terminu wysyłki.</div>$b$, 11, true),
    ('zamowienie_osprzetu', $l$Zamówienie osprzętu$l$, '🔩', $s$Zamówienie osprzętu — {clientName}$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>W załączeniu przesyłam zamówienie osprzętu.</div><div><br></div><div>Proszę o potwierdzenie terminu dostawy.</div>$b$, 12, false),
    ('zlecenie_szycia', $l$Zlecenie szycia (szwalnia)$l$, '✂️', $s$Zlecenie szycia — {clientName}$s$,
     $b$<div>Dzień dobry,</div><div><br></div><div>W załączeniu przesyłam zlecenie szycia.</div><div><br></div><div>Proszę o potwierdzenie przyjęcia i terminu realizacji.</div>$b$, 13, true);

  -- 2+3) Istniejące szablony: nazwa, ikona, kolejność; temat i treść tylko tam, gdzie rewrite = true
  update public.mail_templates t
     set label = n.label,
         icon = n.icon,
         sort_order = n.sort_order,
         subject = case when n.rewrite then n.subject else t.subject end,
         body = case when n.rewrite then n.body else t.body end
    from new_tpl n
   where t.tenant_id = v_tenant and t.template_id = n.template_id;

  -- Brakujące szablony (np. zlecenie_szycia): wstawiamy z treścią z kodu
  insert into public.mail_templates (tenant_id, template_id, label, icon, subject, body, sort_order)
  select v_tenant, n.template_id, n.label, n.icon, n.subject, n.body, n.sort_order
    from new_tpl n
   where not exists (select 1 from public.mail_templates t where t.tenant_id = v_tenant and t.template_id = n.template_id);

  -- 5) Reszta listy znika (treść zostaje w mail_templates_backup_0085)
  delete from public.mail_templates
   where tenant_id = v_tenant
     and (template_id is null or template_id <> all (array['wstepna','wycena_po_spotkaniu','wycena_eko_owu','faktura_zaliczkowa','wplata_start','eko_start','faktura','ponaglenie','instrukcja_prania','opinia','zamowienie_tkaniny','zamowienie_osprzetu','zlecenie_szycia']));
end
$mig$;
