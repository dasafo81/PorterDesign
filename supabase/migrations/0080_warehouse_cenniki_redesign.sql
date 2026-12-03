-- supabase/migrations/0080_warehouse_cenniki_redesign.sql
-- ── MAGAZYN + CENNIKI: przebudowa ────────────────────────────────────────
-- Magazyn: Tkaniny | Szyny | Karnisze | Mechanizmy i akcesoria | Gotowe produkty.
-- Cenniki (dawny Katalog): nowe etykiety tkanin Transparentne / Recykling / Tapicerska.
-- Migracja jest bezpieczna do ponownego uruchomienia.
-- Uruchom w Supabase SQL Editor: https://supabase.com/dashboard/project/rkcidwusjzvfwxszotnb/sql

-- 1) warehouse_items: osobne pola zamiast wpisywania wymiarów w uwagach
alter table warehouse_items add column if not exists product   text not null default '';      -- rodzaj, np. "Tkanina zasłonowa", "Silnik"
alter table warehouse_items add column if not exists width_cm  numeric;                       -- szerokość ścinka / wymiar
alter table warehouse_items add column if not exists height_cm numeric;                       -- wysokość (długość) ścinka / wymiar
alter table warehouse_items add column if not exists unit_kind text not null default 'szt';   -- szt | dl | sz  (co oznacza liczba w "Jednostka")

-- 2) Ścinki tkanin zapisane dotąd w uwagach jako "Ścinek: 140 × 110 cm" → szerokość i wysokość
update warehouse_items
set width_cm  = replace((regexp_match(notes, 'Ścinek:\s*([0-9]+(?:[.,][0-9]+)?)\s*×\s*([0-9]+(?:[.,][0-9]+)?)\s*cm'))[1], ',', '.')::numeric,
    height_cm = replace((regexp_match(notes, 'Ścinek:\s*([0-9]+(?:[.,][0-9]+)?)\s*×\s*([0-9]+(?:[.,][0-9]+)?)\s*cm'))[2], ',', '.')::numeric,
    notes     = btrim(regexp_replace(notes, 'Ścinek:\s*[0-9]+(?:[.,][0-9]+)?\s*×\s*[0-9]+(?:[.,][0-9]+)?\s*cm\.?', '', 'g'), E' \n')
where category = 'tkanina'
  and width_cm is null
  and notes ~ 'Ścinek:\s*[0-9]+(?:[.,][0-9]+)?\s*×\s*[0-9]+(?:[.,][0-9]+)?\s*cm';

-- 3) Tkaniny wpisane w metrach bieżących (bez wymiarów ścinka) → wysokość = długość w cm
update warehouse_items
set height_cm = quantity * 100
where category = 'tkanina' and width_cm is null and height_cm is null and unit = 'mb' and quantity > 0;

-- 4) Próbniki/Katalogi nie są już osobną kategorią → Gotowe produkty
update warehouse_items
set category = 'gotowy',
    product  = case when product = '' then 'Próbnik/Katalog' else product end
where category = 'probnik';

-- 5) Szyny (rail_scraps): nazwa i producent
alter table rail_scraps add column if not exists name     text not null default '';
alter table rail_scraps add column if not exists producer text not null default '';

-- 6) Cenniki: nowe etykiety tkanin (Rodzaj / Zastosowanie)
alter table catalog_items add column if not exists transparentne boolean not null default false;
alter table catalog_items add column if not exists recykling     boolean not null default false;
alter table catalog_items add column if not exists tapicerska    boolean not null default false;
