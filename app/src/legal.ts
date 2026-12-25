// Regulamin i Polityka prywatności – jedno źródło dla aplikacji i strony www (scripts/build-site.mjs).
// Do przeglądu przez prawnika przed publikacją w sklepach.

export const OWNER = {
  name: 'Dawid Thai Thanh',
  address: 'ul. Poświęcka 17C/26, 51-128 Wrocław',
  nip: '8952035524',
  email: 'dawid.thai@int.pl',
}
export const UPDATED = '23 grudnia 2026'

export type Doc = { title: string; sections: [string, string[]][] }

export const TERMS: Doc = {
  title: 'Regulamin',
  sections: [
    ['1. Kto świadczy usługę', [
      `Aplikację BRD Studio udostępnia ${OWNER.name}, ${OWNER.address}, NIP ${OWNER.nip}, kontakt: ${OWNER.email} („my”).`,
      'Regulamin określa zasady korzystania z aplikacji na iOS i Androida. Korzystając z aplikacji, akceptujesz regulamin.',
    ]],
    ['2. Co robi aplikacja', [
      'BRD Studio służy do nagrywania wokalu na bicie, miksu, strojenia wokalu BRD TUNE i masteringu. W aplikacji jest katalog bitów BRD Studio; możesz też wgrać własny bit.',
      'Generowanie bitów z opisu udostępnimy w późniejszej wersji aplikacji.',
      'Do korzystania potrzebne jest konto (e-mail, Apple albo Google) i urządzenie z mikrofonem.',
    ]],
    ['3. Subskrypcja', [
      'Bez subskrypcji i bez podawania karty możesz zrobić jeden darmowy utwór: wybierasz bit z katalogu (w katalogu odsłuchujesz krótkie fragmenty), nagrywasz wokal i robisz miks w aplikacji. Eksport plików, master, własne bity, dodatkowe ścieżki, kopie i kolejne projekty wymagają subskrypcji.',
      'Darmowy utwór przysługuje raz na osobę i raz na telefon. Bitu nie można w nim zmienić, a usunięcie projektu, konta lub aplikacji nie daje kolejnego. Możemy zmienić albo wyłączyć tę ofertę; rozpoczęte utwory zostają.',
      'Pełny dostęp wymaga subskrypcji BRD Studio. Nowa subskrypcja zaczyna się od 3 dni okresu próbnego bez opłat, potem kosztuje 39,99 zł miesięcznie albo 439,99 zł rocznie (plan roczny).',
      'Plan roczny daje podwójne limity (ścieżki, arkusze, mastery, kopie w chmurze) i 10 BRD Coins co miesiąc.',
      'W okresie próbnym pełny miks i master możesz zrobić w 2 projektach. Usunięcie projektu nie zwalnia miejsca; limit można raz odnowić.',
      'Płatność i odnawianie obsługuje App Store albo Google Play. Subskrypcja odnawia się automatycznie, dopóki nie anulujesz jej w ustawieniach sklepu najpóźniej 24 godziny przed końcem okresu.',
      'Anulowanie w okresie próbnym oznacza brak opłaty. Usunięcie aplikacji lub konta nie anuluje subskrypcji w sklepie.',
      'Zwroty płatności rozpatruje sklep (Apple lub Google) według swoich zasad.',
      'Kody promocyjne: kod realizujesz w App Store albo Google Play według zasad sklepu. Kod jest jednorazowy, nie ma wartości pieniężnej, nie można go wymienić na pieniądze ani sprzedać i działa do daty podanej przy kodzie. Po okresie z kodu subskrypcja odnawia się według ceny planu, chyba że ją anulujesz. Możemy unieważnić kod użyty niezgodnie z tymi zasadami.',
    ]],
    ['4. BRD Coins', [
      'BRD Coins to jednostki w aplikacji. 1 moneta daje: dodatkowy arkusz tekstu w projekcie, 1 master więcej w tygodniowym limicie konta, dodatkową ścieżkę wokalu we wszystkich projektach albo kopię mastera w chmurze dla kolejnego projektu. Po udostępnieniu generowania bitów 1 moneta = 1 wygenerowany bit.',
      'Za każdy opłacony miesiąc subskrypcji miesięcznej dostajesz 5 BRD Coins, a w planie rocznym 10 BRD Coins co miesiąc. W okresie próbnym monety nie są przyznawane.',
      'Z aktywną subskrypcją możesz dokupić pakiety: 10 BRD Coins za 14,99 zł albo 50 BRD Coins za 39,99 zł.',
      'Monety nie mają wartości pieniężnej, nie podlegają wymianie na pieniądze ani przeniesieniu na inne konto. Przepadają przy usunięciu konta.',
      'Jeśli generowanie bitu się nie uda, moneta wraca automatycznie.',
    ]],
    ['5. Prawo odstąpienia', [
      'Subskrypcja i BRD Coins to treści cyfrowe dostarczane od razu po zakupie. Kupując, zgadzasz się na rozpoczęcie świadczenia przed upływem 14 dni i przyjmujesz do wiadomości, że tracisz prawo odstąpienia od umowy w zakresie już dostarczonych treści.',
      'Nie ogranicza to Twoich praw z tytułu niezgodności treści cyfrowej z umową.',
    ]],
    ['6. Twoje nagrania i bity', [
      'Nagrania, miksy i mastery, które tworzysz, należą do Ciebie. Udzielasz nam tylko zgody na ich przechowywanie i przetwarzanie w celu działania aplikacji.',
      'Bity z katalogu BRD Studio możesz wykorzystywać w utworach nagranych w aplikacji i publikować je w serwisach streamingowych (np. Spotify, Apple Music, Tidal), na YouTube, TikToku i Instagramie, także zarabiając na nich (streamy, reklamy, sprzedaż). Licencja obowiązuje bezterminowo, również po zakończeniu subskrypcji.',
      'Licencja jest niewyłączna: z tego samego bitu mogą korzystać inne osoby.',
      'Nie wolno sprzedawać ani udostępniać samego bitu (bez Twojego wokalu) jako bitu lub podkładu.',
      'Nie wolno zgłaszać bitu ani utworu z bitem z katalogu do YouTube Content ID ani podobnych systemów identyfikacji treści.',
      'Możesz (nie musisz) podać przy publikacji „prod. BRD Studio”.',
      'Bity wygenerowane w aplikacji możesz wykorzystywać w swoich utworach, także komercyjnie. Bity tworzy model AI, więc podobne brzmienia mogą powstać też u innych osób; nie gwarantujemy wyłączności.',
      'Nie wolno wgrywać cudzych utworów, do których nie masz praw, ani treści niezgodnych z prawem.',
    ]],
    ['7. Odpowiedzialność i dostępność', [
      'Dbamy o ciągłość działania, ale mogą zdarzyć się przerwy techniczne. Rób kopie ważnych nagrań – możesz je eksportować w każdej chwili.',
      'Możemy zawiesić lub usunąć konto, które łamie regulamin albo prawo.',
    ]],
    ['8. Reklamacje i kontakt', [
      `Reklamacje i pytania wysyłaj na ${OWNER.email}. Odpowiadamy w ciągu 14 dni.`,
      'Sprawy płatności możesz zgłaszać także bezpośrednio w App Store albo Google Play.',
    ]],
    ['9. Usunięcie konta', [
      'Konto usuniesz w aplikacji: Konto → Usuń konto. Usuwamy wtedy wszystkie projekty, nagrania, bity, mastery i BRD Coins. Zostaje tylko nieodwracalny skrót informujący, że darmowy utwór został wykorzystany (Prywatność, pkt 5).',
    ]],
    ['10. Zmiany regulaminu', [
      'O zmianach poinformujemy w aplikacji z wyprzedzeniem. W sprawach nieuregulowanych stosuje się prawo polskie; nie ogranicza to praw konsumenta wynikających z przepisów jego kraju.',
    ]],
  ],
}

export const PRIVACY: Doc = {
  title: 'Prywatność i dane',
  sections: [
    ['1. Administrator', [
      `Administratorem danych jest ${OWNER.name}, ${OWNER.address}, kontakt: ${OWNER.email}.`,
    ]],
    ['2. Jakie dane i po co', [
      'Konto: e-mail albo identyfikator Apple/Google – do logowania i obsługi konta (wykonanie umowy).',
      'Twoje pliki: nagrania wokalu, bity, miksy i mastery – do działania studia (wykonanie umowy).',
      'Zakupy: identyfikatory transakcji ze sklepu, stan subskrypcji i historia BRD Coins – do przyznania dostępu i rozliczeń (umowa i obowiązki prawne).',
      'Darmowy utwór: jednokierunkowe skróty adresu e-mail, identyfikatora logowania i identyfikatora telefonu – żeby darmowy utwór przysługiwał raz na osobę i telefon (prawnie uzasadniony interes: ochrona przed nadużyciami). Ze skrótu nie odczytujemy adresu ani identyfikatora telefonu. Nie używamy go do reklam ani śledzenia.',
      'Opis bitu i ustawienia (styl, tempo, nastrój) – do wygenerowania bitu.',
      'Raporty błędów: gdy aplikacja napotka błąd, wysyła jego opis, wersję aplikacji i systemu oraz nazwę ekranu – żeby naprawiać awarie (prawnie uzasadniony interes). Bez danych konta, nagrań i adresu e-mail. Żeby chronić system przed nadużyciami, liczymy, ile raportów przychodzi z jednego konta albo adresu IP. Licznik zawiera tylko skrót, zmieniany codziennie, i nie jest połączony z treścią raportu.',
      'Nie sprzedajemy danych, nie wyświetlamy reklam i nie śledzimy Cię między aplikacjami.',
    ]],
    ['3. Mikrofon', [
      'Mikrofonu używamy tylko podczas nagrywania, które sam uruchamiasz.',
    ]],
    ['4. Komu powierzamy dane', [
      'Contabo GmbH – serwer, na którym działają baza danych, logowanie i przechowywanie plików; Niemcy (UE).',
      'Brevo – wysyłka maili z potwierdzeniem konta i zmianą hasła; UE.',
      'RunPod – serwery GPU, które generują bity. Trafia tam tylko opis i ustawienia bitu, bez Twoich nagrań i danych konta. Serwery mogą znajdować się poza UE (m.in. w USA); przekazanie odbywa się na podstawie standardowych klauzul umownych.',
      'Apple i Google – płatności i logowanie, według ich własnych zasad prywatności.',
    ]],
    ['5. Jak długo', [
      'Dane konta i pliki przechowujemy do usunięcia konta. Usunięcie konta kasuje je od razu, a kopie zapasowe wygasają najpóźniej po 30 dniach.',
      'Wyjątek: skróty związane z darmowym utworem (pkt 2) przechowujemy 24 miesiące od jego rozpoczęcia, także po usunięciu konta, a potem kasujemy.',
      'Raporty błędów kasujemy po 30 dniach. Liczniki raportów (pkt 2) kasujemy najpóźniej po 2 dniach, także po usunięciu konta.',
      'Dane o płatnościach możemy przechowywać dłużej, jeśli wymaga tego prawo podatkowe.',
    ]],
    ['6. Twoje prawa', [
      'Masz prawo do dostępu do danych, ich poprawienia, usunięcia, ograniczenia przetwarzania, przeniesienia oraz sprzeciwu.',
      `Napisz na ${OWNER.email}. Możesz też złożyć skargę do Prezesa Urzędu Ochrony Danych Osobowych (uodo.gov.pl).`,
    ]],
    ['7. Bezpieczeństwo', [
      'Pliki są prywatne: dostęp ma tylko Twoje konto. Połączenia są szyfrowane.',
    ]],
    ['8. Dzieci', [
      'Aplikacja nie jest przeznaczona dla osób poniżej 16 lat bez zgody rodzica lub opiekuna.',
    ]],
  ],
}
