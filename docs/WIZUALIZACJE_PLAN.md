# Wizualizacje — plan modułu

Status: **prototyp renderu gotowy** (`src/lib/viz/`), reszta (dane, ekran w aplikacji) jeszcze nie.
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

## Prototyp renderu (zrobiony)
- `src/lib/viz/homography.js`, `src/lib/viz/render.js` — silnik na surowych pikselach RGBA (przeglądarka i Node).
  Perspektywa z 4 narożników okna, nieregularne fałdy, skala tekstury w cm, mipmapy, cień na ścianie,
  karnisz, rozsunięcie (ta sama tkanina na mniejszej szerokości = gęstsze fałdy), firana z przezroczystością,
  dopasowanie jasności do ściany wokół okna. Zdjęcie wejściowe nie jest modyfikowane.
- `scripts/test_viz.mjs` (w `npm test`) — homografia, determinizm, rozsunięcie, firana, tekstura, jasność.
- `scripts/viz_demo/index.html` — **interaktywna wersja do wypróbowania** (tylko dev: `npm run dev`, potem
  `/scripts/viz_demo/index.html`): wgraj własne zdjęcie okna i próbkę tkaniny, przeciągaj narożniki, suwaki.
  Render ~75 ms przy 1000 px.
- `src/lib/viz/texture.js` — obróbka wgranego zdjęcia próbki: wycinek środka, wyrównanie oświetlenia,
  płynne łączenie brzegów (kafelek bez szwu), obrót 90°. Wniosek z pierwszego testu na prawdziwym zdjęciu:
  zdjęcie próbki NIE kafelkuje się samo, a ramka okna musi mieć proporcje okna, inaczej tkanina jest rozciągnięta.
- `scripts/viz_fixtures.mjs`, `scripts/viz_proto.mjs` — syntetyczny pokój i tekstury do testów, render do PNG.

### Znane ograniczenia prototypu (do dopracowania w Etapie 1)
- Fałdy to model proceduralny (sinus + szum), nie symulacja tkaniny — wygląda dobrze dla fali/zasłon prostych,
  nie odda ciężkich draperii ani zebrań na posadzce.
- Brak zasłaniania przez meble/parapet (maska „przed zasłoną”) — przydatna w edytorze jako pędzel.
- Górna krawędź to prosty pas pod karniszem; brak wariantów zawieszenia (taśma, kółka, przelotki).
- Ramka w demie domyślnie oznacza **obszar zasłony** (od karnisza do dołu) — prościej niż „okno + nadwieszenia”; tryb „samo okno” zostaje opcją.
- Jedna płaszczyzna: okna w głębokiej wnęce będą wymagały osobnej korekty.
- Tekstury testowe są syntetyczne — prawdziwe próbki mogą wymagać korekty skali i balansu bieli.

## Realizm v2 i automatyczne wykrywanie okna (zrobione)
- `src/lib/viz/detectWindow.js`: **AI (Claude vision przez istniejące `/api/claude`)** jako tor główny — zwraca 4 narożniki okna
  i linię podłogi (`floor_y`, z niej policzymy długość zasłony do podłogi zamiast zgadywać 90 cm); parser odpowiedzi
  waliduje geometrię i jest pokryty testami z podstawionym `fetch`. **Nie testowane na żywo** (brak klucza w sandboxie) —
  do sprawdzenia po podpięciu w aplikacji. Zapas bez sieci: heurystyka jasnej, prostokątnej szyby (działa w dzień,
  przy braku pewności zwraca `null` zamiast zgadywać).
- Render v2: światło i kolor ze zdjęcia (kierunek, temperatura barwowa), fałdy z ostrymi załamaniami i okrągłymi grzbietami,
  drobne zmarszczki, nieregularny brzeg, ziarno i miękkość dopasowane do zdjęcia, połysk tkaniny, rozmyty prześwit przez firanę.
- Błąd naprawiony: szczelina na styku płatów przy małej rozdzielczości (test regresji).

### Nadal nie zrobione / granice podejścia
- **Istniejące zasłony na zdjęciu nie znikają** — nowa zasłona musi je zakryć. Prawdziwe usuwanie wymaga inpaintingu (AI).
- Brak zasłaniania przez meble (maska), brak odbić i prawdziwej symulacji tkaniny.
- Fotorealizm „jak z aparatu” da dopiero tor hybrydowy: ten silnik jako szkic sterujący + model obrazu (decyzja czeka na test u użytkownika).
