-- 0090: przywrócenie szablonów maili usuniętych przez migrację 0085 ("nowa lista" 11 szablonów).
--
-- 0085 przed usunięciem zrobiła kopię CAŁEJ tabeli do public.mail_templates_backup_0085.
-- Ta migracja wstawia z powrotem do mail_templates wszystkie szablony z kopii, których teraz brakuje
-- (porównanie po tenant_id + template_id). Szablony, które już są na liście (11 nowych), NIE są ruszane
-- ani nadpisywane. Przywrócone trafiają na koniec listy (sort_order po największym istniejącym),
-- z zachowaną treścią, tematem, nazwą, ikoną, podpisem i załącznikami (template_files).
-- Pliki załączników nie były kasowane ze Storage, więc linki w template_files nadal działają.
--
-- Uwaga: wycena_eko_owu i zamowienie_osprzetu też wrócą — aplikacja ich już nie używa (scalone w eko_start
-- i zamowienie_tkaniny), więc po przywróceniu można je w Poczta → Szablony usunąć ręcznie, jeśli niepotrzebne.
--
-- Idempotentna (drugie uruchomienie nic nie doda). Jeśli kopii nie ma, rzuca czytelny błąd.
-- Uruchom w Supabase SQL Editor:
-- https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

do $mig$
declare
  v_cols text;
  v_sel  text;
  v_n    int;
begin
  if to_regclass('public.mail_templates_backup_0085') is null then
    raise exception 'Brak tabeli mail_templates_backup_0085 — migracja 0085 nie była uruchomiona lub kopia została usunięta';
  end if;

  -- Kolumny wspólne dla obu tabel, bez id (nowe id z sekwencji) i sort_order (ustawiany niżej)
  select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position),
         string_agg('b.' || quote_ident(c.column_name), ', ' order by c.ordinal_position)
    into v_cols, v_sel
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'mail_templates'
     and c.column_name not in ('id', 'sort_order')
     and exists (select 1 from information_schema.columns b
                  where b.table_schema = 'public' and b.table_name = 'mail_templates_backup_0085'
                    and b.column_name = c.column_name);

  execute format($f$
    insert into public.mail_templates (%s, sort_order)
    select %s,
           coalesce((select max(m.sort_order) from public.mail_templates m where m.tenant_id = b.tenant_id), 0)
             + row_number() over (partition by b.tenant_id order by b.sort_order nulls last, b.id)
      from public.mail_templates_backup_0085 b
     where not exists (select 1 from public.mail_templates t
                        where t.tenant_id = b.tenant_id
                          and t.template_id is not distinct from b.template_id)
  $f$, v_cols, v_sel);

  get diagnostics v_n = row_count;
  raise notice 'Przywrócono szablonów: %', v_n;
end
$mig$;
