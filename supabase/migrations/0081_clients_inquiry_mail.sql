-- 0081: zapytanie klienta (mail) zapisane na karcie klienta
-- Wczytywane w oknie "Mail do klienta" (Podsumowanie → Wycena uproszczona → Wyślij mailem)
-- i doklejane jako cytat pod odpowiedzią. Dla klientów od polecających zapisujemy treść
-- przekazanego maila BEZ nagłówków forwardu ("Piotr napisał", Od:/Do:/Temat: itd.).
-- Idempotentna. Uruchom w Supabase SQL Editor.

alter table public.clients
  add column if not exists inquiry_mail jsonb;

comment on column public.clients.inquiry_mail is
  'Zapytanie klienta: {text, from, fromEmail, date, subject, source: "forward"|"paste"|"inbox", saved_at}. Treść bez nagłówków forwardu.';
