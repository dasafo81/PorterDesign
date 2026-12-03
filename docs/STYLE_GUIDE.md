# Porter Design — przewodnik stylu (design system)

Jeden język wizualny dla całej aplikacji: wyceny, katalog, magazyn, faktury, CRM, poczta.
Wszystkie elementy żyją w **`src/components/ui.jsx`**, a kolory/cienie/promienie w tokenach
`src/index.css` (motyw jasny / ciemny / beżowy działa automatycznie).

**Zasada: nowy ekran lub modal składamy z `ui.jsx`. Nie definiujemy lokalnych `var btn = {...}`,
`var inp = {...}`, `var lbl = {...}` ani własnych "chipów".** Dotykając starego pliku, przy okazji
zamień lokalne style na elementy z `ui.jsx`.

## Tokeny
| Rola | Token |
|---|---|
| Tło strony / kontrolek | `--bg` |
| Karta, panel | `--bg2` + ramka `--bd3` |
| Tekst główny | `--t1` |
| Tekst pomocniczy, **etykiety pól** | `--t2` (min. kontrast) |
| Podpowiedzi, placeholdery | `--t3` |
| Akcent (przyciski główne, aktywne) | `--violet` (tekst na jasnym: `--violet-dark`, tło: `--violet-l`) |
| Błąd / ostrzeżenie / OK | `--red`, `#b45309`, `--gr` |
| Cień wypukły / wciśnięty | `--nm-out-sm` / `--nm-in` |

Promienie: kontrolki **11 px**, panele **14 px**, modale 18 px. Odstępy: 8 / 12 / 16 px.

## Typografia
- Tytuł ekranu: 18 px / 700 (`PageHeader`), pod nim podtytuł 12 px `--t2`.
- Tytuł grupy: 13 px / 700, WIELKIE LITERY, pomarańczowy pasek z lewej (`Group`).
- Etykieta pola: 11 px / 700, wielkie litery, `--t2` (`S.label`).
- Tekst: 14 px; podpis/meta: 12 px `--t2`.

## Elementy (`ui.jsx`)
| Element | Do czego |
|---|---|
| `Btn` (`variant`: primary / secondary / outline / danger / ghost, `size`: md / sm) | każdy przycisk akcji. Jeden `primary` na widok. |
| `S.input`, `S.inputSm`, `S.label`, `S.card`, `S.btn*` | obiekty stylów dla pól i etykiet (`Object.assign({}, S.input, {...})`) |
| `Pill` | przełączany kafelek: filtr, wybór kategorii (wciśnięty = aktywny) |
| `OptChip` + `OptGrid` + `OptRow` | wybór wariantu z podpisem (np. napęd + cena) |
| `FilterMenu` | **rozwijany filtr** (lista z licznikami, szukaj przy >8 pozycji, `multi` dla flag) |
| `FilterTag` | znacznik aktywnego filtru z „×” (pod paskiem filtrów) |
| `Panel` | panel z odstępami (np. pasek filtrów) |
| `Group` | **sekcja formularza jako akordeon**: nagłówek z numerem, tytułem i jednoliniowym podsumowaniem wybranych wartości (liczy się samo z treści sekcji); klik rozwija. Domyślnie rozwinięta tylko pierwsza, jeszcze pusta sekcja. `flat` wyłącza zwijanie. |
| `PageHeader` | tytuł + podtytuł + akcje |
| `CatList` + `SplitView` | **pionowa, uporządkowana lista kategorii** po lewej od tabeli (z licznikami; na telefonie zamienia się w `select`). Zamiast rzędu przycisków-kategorii. |
| `SidePanel` (+ klasy `.pd-edit-split` / `.pd-edit-main`) | panel edycji po prawej od tabeli (klik w wiersz); zapis natychmiast przy zmianie pola, bez przycisku „Zapisz”. Na wąskim ekranie ląduje pod tabelą. |
| `TabBar` | zakładki podkreślane wewnątrz modułu |
| `btnCompat` | tylko zgodność wstecz dla starych `btn({...})` — w nowym kodzie użyj `Btn` |

## Wzorce
- **Lista z filtrami:** `PageHeader` → główne kategorie jako `Pill` (reszta w `FilterMenu`) → `Panel` z wyszukiwarką
  i `FilterMenu` w jednym rzędzie → `FilterTag` dla aktywnych filtrów + „Wyczyść wszystko” → wyniki.
  Nigdy rzędy kilkunastu przycisków.
- **Formularz konfiguracyjny:** kolejne `Group` = akordeon (Wymiary → Napęd → … → Sterowanie), opcje jako `OptChip`,
  zależne pola (kolor, ilość) w ramce pod wybraną opcją. Podsumowanie w nagłówku buduje się samo z pól/przycisków wewnątrz.
- **Tabela z kategoriami (Magazyn, Cenniki):** `PageHeader` → `SplitView` (`CatList` po lewej) → tabela; klik w wiersz otwiera `SidePanel`
  z edycją na żywo. Filtry rozwijane (`FilterMenu multi`) nad tabelą, jeśli kategoria ich potrzebuje.
- **Wiersze listy:** siatka o stałych kolumnach, kolorowy pasek z lewej = stan, akcje po prawej.

## Stan wdrożenia
- ✅ ui.jsx; **wszystkie panele wycen** (ProdCard): zasłony/firany, żaluzje, rolety rzymskie i Shadow, karnisze
  (Premium, Somfy, klasyczny, Prestige, Shuttle, dekoracyjny), szyna KS, plisa, tapeta, „inne”/poduszki;
  Magazyn (lista kategorii + panel edycji) i Cenniki (dawny Katalog); menu boczne; wspólne `S.*` w Fakturach, Kontrahentach, imporcie katalogu, modalu e-mail.
- W ProdCard: `Section` = `Group`, a przyciski wyboru używają `togSt()` / `<Chip>` / `<OptChip>` (bez ciemnych wypełnień).
- ⏳ Do przepięcia na `Btn` / `Pill` / `FilterMenu`: CRM, Poczta, Zadania, Admin, 
  pozostałe modale (pomieszczenie, szycie, klient).
