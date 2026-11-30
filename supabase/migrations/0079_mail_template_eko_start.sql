-- 0079: szablon "Zamówienie, OWU i start realizacji (EKO)" (template_id = 'eko_start').
-- Używany w karcie deala → Start realizacji → ✉ Wyślij, gdy klientowi wystawiono fakturę EKO:
-- zamiast potwierdzenia wpłaty (wplata_start) idzie mail ze szczegółami zamówienia i OWU
-- (załączniki: zamówienie PDF + OWU dołączają się automatycznie), bez wzmianki o płatności.
-- Kod ma tę samą treść wbudowaną (src/lib/mailTemplates.js), więc migrację można uruchomić
-- przed lub po wdrożeniu; po niej szablon da się edytować w Poczta -> Szablony.
-- Dotyczy szablonów Porter Design (najstarszy tenant z szablonami maili, jak w 0057/0077).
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

  insert into public.mail_templates (tenant_id, template_id, label, icon, subject, body, sort_order)
  select v_tenant, 'eko_start', $l$Zamówienie, OWU i start realizacji (EKO)$l$, '📦',
  $s$Aranżacje okienne - szczegóły zamówienia i rozpoczęcie realizacji$s$,
  $b$<div>Dzień dobry,</div><div><br></div><div>przesyłamy szczegóły zamówienia oraz Ogólne Warunki Umowy (OWU) i przystępujemy do realizacji.</div><div><br></div><div>Jeśli mieliby Państwo jeszcze jakieś uwagi do zamówienia, mamy 2 dni na wprowadzenie modyfikacji.</div>$b$,
  coalesce((select max(sort_order) from public.mail_templates where tenant_id=v_tenant),0)+1
   where not exists (select 1 from public.mail_templates where tenant_id=v_tenant and template_id='eko_start');
end
$mig$;
