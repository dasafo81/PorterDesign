# Wizualizacje — plan modułu

Status: **planowanie** (nic jeszcze nie zaimplementowane).
Decyzja właściciela: **mockup na zdjęciu okna klienta, z teksturą tkaniny z katalogu**.

## Cel
Projektant wgrywa zdjęcie okna, zaznacza je, wybiera produkt (na start zasłona/firana) i tkaninę —
aplikacja pokazuje realistyczny podgląd „jak to będzie wyglądać”. Wynik zapisuje się przy kliencie,
można go wyeksportować (PNG/PDF) i dołączyć do oferty/maila.

## Założenia (do potwierdzenia)
- Pierwsza wersja: **zasłony i firany**. Rolety, żaluzje, plisy — kolejne etapy.
- Cały render po stronie przeglądarki (canvas), bez kosztów zewnętrznych i bez AI.
- Używane na tablecie u klienta i na komputerze → obsługa dotyku (przeciąganie punktów palcem).
- Tekstury: zdjęcia próbek wgrywane do aplikacji (pojedynczo i zbiorczo ZIP-em).

## Architektura

### Dane (migracja `0091_visualizations.sql` — do uruchomienia w Supabase)
- **`fabric_textures`** — tekstura przypisana do tkaniny po kluczu `(producent, nazwa)`, a nie po
  `catalog_items.id`. Dzięki temu działa i dla wbudowanego `FABRICS` z `data.js`, i dla katalogu
  tenanta (`catalog_items`).
  Kolumny: `tenant_id`, `producer`, `name`, `file_path`, `tile_cm` (rzeczywista szerokość próbki
  w cm — potrzebna do skali wzoru), `avg_color`, `created_at`. RLS jak w `warehouse_items`.
- **`visualizations`** — `tenant_id`, `client_id`, `room_id`/`window_id` (opcjonalnie, z `clients.rooms`),
  `title`, `photo_path`, `thumb_path`, `config jsonb` (patrz niżej), `created_at`, `updated_at`. RLS per tenant.
- **Buckety** (prywatne, wzorzec z `invoice-docs`, pierwszy segment ścieżki = `tenant_id`):
  `viz-photos` (zdjęcia okien, do 10 MB, jpg/png/webp/heic) oraz `fabric-textures` (do 5 MB).

`config` (JSON, wersjonowany `v:1`):
```
{ v:1,
  window:   { quad:[[x,y]×4] },            // rogi okna na zdjęciu, współrzędne 0–1
  scale:    { widthCm, heightCm },          // rzeczywisty wymiar okna → skala fałd i wzoru
  layers:   [ { type:"zaslona"|"firana",
                fabric:{producer,name}, fullness:2.0, // krotność marszczenia
                rail:{ yCm, overhangCm },   // wysokość karnisza nad oknem, wysunięcie
                length:"floor"|"sill"|cm,
                opening:"center"|"left"|"right"|"closed" } ],
  tweaks:   { brightness, warmth, opacity } // dopasowanie do światła na zdjęciu
}
```
Zapisujemy **konfigurację, nie wynik** — render zawsze da się powtórzyć w innej rozdzielczości,
a zdjęcie źródłowe zostaje nietknięte.

### Silnik renderu (`src/lib/viz/`)
Czysty JS, bez bibliotek, testowalny w Node (`scripts/test_viz.mjs`, dopisany do `npm test`).
1. **Geometria** — z 4 punktów okna i wymiarów w cm liczymy homografię (pojęcie „płaszczyzny ściany”),
   żeby karnisz i zasłona leżały w perspektywie zdjęcia.
2. **Fałdy** — profil fali (suma sinusów z lekkim szumem, krotność z `fullness`) steruje
   *przesunięciem* tekstury i *cieniowaniem* (jasne grzbiety, ciemne doliny).
3. **Tekstura** — kafelkowana wg `tile_cm`; wzór skaluje się realnie (kratka 10 cm jest 10 cm).
4. **Światło** — jasność/ciepło dopasowane do zdjęcia (średnia jasność okolicy okna), miękki cień
   przy karniszu i na ścianie.
5. **Firana** — jak zasłona, ale z przezroczystością i widocznym tłem okna.
6. Wyjście: `canvas` (podgląd na żywo) + eksport PNG w pełnej rozdzielczości.

### UI (`src/components/ScreenVisualizations.jsx`, zakładka „Wizualizacje” w `App.jsx`)
Składane z `ui.jsx` zgodnie z `docs/STYLE_GUIDE.md` (`PageHeader`, `Panel`, `FilterMenu`, `Group`,
`OptChip`, `SidePanel`, `Btn`, `Pill`) — bez lokalnych stylów.
- **Lista:** `PageHeader` + wyszukiwarka + `FilterMenu` (klient) → siatka miniatur wizualizacji.
- **Edytor** (układ `SplitView`-podobny: płótno po lewej, `SidePanel` z opcjami po prawej;
  na telefonie panel pod płótnem). Kroki jako `Group` (akordeon):
  1. **Zdjęcie** — wgraj/zrób zdjęcie (`<input capture>` na tablecie), korekta obrotu EXIF.
  2. **Okno** — przeciągnij 4 narożniki, wpisz wymiary okna.
  3. **Produkt** — zasłona / firana, krotność, długość, karnisz.
  4. **Tkanina** — wyszukiwarka katalogu z miniaturami tekstur (tylko pozycje z teksturą lub „wgraj teraz”).
  5. **Dopasowanie** — jasność, ciepło, przezroczystość.
- Zapis automatyczny jak w `SidePanel` (bez przycisku „Zapisz”).

## Etapy
| Etap | Zakres | Efekt dla użytkownika |
|---|---|---|
| **0. Tekstury** | migracja (`fabric_textures`, bucket), wgrywanie tekstury przy tkaninie w Cennikach/Magazynie, import zbiorczy ZIP (nazwa pliku = nazwa tkaniny) | tkaniny mają „twarz” w katalogu |
| **1. Edytor MVP** | zakładka, `visualizations`, wgranie zdjęcia, 4 punkty, zasłona + firana, tkanina, zapis, eksport PNG | pierwsza działająca wizualizacja |
| **2. Proces sprzedaży** | przycisk „Wizualizuj” przy oknie w wycenie (podpowiada wymiary i tkaninę), dołączenie do oferty PDF i maila, warianty A/B | wizualizacja w ofercie |
| **3. Kolejne produkty** | rolety, plisy, żaluzje (inne geometrie), rolety rzymskie | pełna oferta |
| **4. (opcjonalnie) AI** | „dopracuj realizm” modelem obrazu — tylko jeśli canvas nie wystarczy | decyzja po Etapie 1 |

## Ryzyka i decyzje
- **Realizm fałd** to najtrudniejsza część — dlatego prototyp renderu robimy pierwszy, na 2–3
  prawdziwych zdjęciach i teksturach, zanim zbudujemy resztę UI.
- **Ciężar zdjęć** — zmniejszamy do ~2400 px dłuższego boku przed wysyłką, generujemy miniaturę.
- **HEIC z iPhone'a** — przeglądarki (poza Safari) go nie wyświetlą; trzeba konwersji po stronie
  klienta lub wymusić JPEG (`accept` + komunikat).
- **Prywatność** — zdjęcia wnętrz klientów: bucket prywatny, dostęp przez podpisane URL-e,
  usuwane razem z klientem/tenantem (dopisać do `delete_tenant_data`, migracja 0056).
- **Tekstury z internetu** — używamy wyłącznie próbek dostarczonych przez dostawców/własnych zdjęć.

## Otwarte pytania
1. Czy zdjęcia próbek tkanin już masz (od dostawców/własne), w jakiej liczbie i formacie?
2. Czy wizualizacja ma trafiać do oferty PDF i maila od razu (Etap 2), czy później?
3. Czy dla wbudowanego katalogu (`FABRICS`) ma być jedna wspólna biblioteka tekstur dla wszystkich
   tenantów, czy każdy wgrywa własne?
