# BRD Studio

Aplikacja mobilna (iOS i Android) do nagrywania wokalu, miksu i masteringu z Bitkiem.

Status: wczesny etap budowy. Repo jest publiczne na czas tworzenia aplikacji, więc **żadnych kluczy ani haseł w kodzie** — tylko w zmiennych środowiskowych i sekretach.

## Zasada: zero kluczy i adresów Supabase w kodzie

- Adres projektu i klucze tylko w zmiennych środowiskowych: lokalnie `.env` (nie trafia do repo, wzór w `.env.example`), w CI i przy budowie aplikacji – sekrety.
- `scripts/check-secrets.sh` szuka adresów `*.supabase.co`, kluczy (JWT, `sb_publishable_`, `sb_secret_`), kluczy prywatnych i haseł w adresach baz.
- Uruchamia się przy każdym pushu i pull requeście (GitHub Actions) oraz przed commitem po `bash scripts/install-hooks.sh`.

## Model płatności

| Element | Zasada |
|---|---|
| Subskrypcja | 3 dni za darmo po podpięciu płatności w sklepie, potem 39,99 zł / mies. |
| BRD Coins w abonamencie | 10 monet przy każdej opłaconej płatności (co miesiąc; nie w okresie próbnym) |
| Generowanie bitu | 1 moneta |
| Dokupienie monet (tylko z aktywną subskrypcją) | 10 monet – 14,99 zł (`brd_coins_10`), 50 monet – 39,99 zł (`brd_coins_50`); zakupy jednorazowe w App Store / Google Play |
| Wgranie własnego bitu, nagrywanie, miks | bez monet, w ramach subskrypcji |

Ceny i liczby monet są w tabeli `app_config`, nie w kodzie aplikacji.

## Baza (Supabase)

Migracje: [`supabase/migrations`](supabase/migrations).

- `profiles`, `wallets` – tworzone automatycznie przy rejestracji.
- `coin_ledger` – każda zmiana salda z powodem i identyfikatorem (transakcja sklepu / zadanie); to samo zdarzenie nalicza się tylko raz.
- `coins_apply(owner, delta, reason, ref)` – jedyna droga zmiany salda, tylko dla serwera.
- `subscriptions` – stan subskrypcji ze sklepów, aktualizowany przez serwer po weryfikacji paragonu i powiadomieniach sklepu.
- `projects`, `assets`, `jobs` – projekty, pliki audio (prywatny kubełek `audio`, folder = id użytkownika) i kolejka zadań (bit, master, oczyszczanie, BRD TUNE).

Klient widzi tylko swoje dane (RLS). Saldo, subskrypcje i zadania zmienia wyłącznie serwer.

## Plan

0. Baza i schemat ✓
1. Szkielet aplikacji: logowanie (Apple, Google, e-mail), projekty, bit (wgranie / generowanie), odsłuch
2. Nagrywanie natywne z kompensacją opóźnienia, prosty miks, oczyszczanie
3. Mastering, BRD TUNE, Bitek
4. Subskrypcja i BRD Coins: StoreKit 2, Google Play Billing, weryfikacja na serwerze
5. Powiadomienia, eksport, testy (TestFlight / testy wewnętrzne), publikacja
