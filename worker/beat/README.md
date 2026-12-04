# Worker bitów (ACE-Step 1.5 na GPU)

Przepływ: aplikacja → `beat-create` (pobiera 1 BRD Coin, zakłada zadanie) → RunPod Serverless → worker
generuje warianty, sprawdza jakość, wgrywa MP3 na podpisany URL → `beat-callback` zapisuje bit
(albo oddaje monetę przy błędzie). Zadania zawieszone > 20 min zamyka `sweep_stale_jobs` (pg_cron co 5 min).

Kontrola jakości w `handler.py`: 2 seedy (do 4 prób), tempo z krokiem 0,25 BPM, tonacja (Krumhansl),
głos (Demucs, próg −20 dB), długie ciszę; obróbka: barwa → −14 LUFS → limiter na końcu (≤ −1 dBTP), pomiar pliku końcowego.

Sprawdzone 4.12.2026 na RTX 4090: generowanie 2 wariantów 6 s, całe zadanie ok. 48 s od startu do zapisu.

## Uruchomienie (wymaga zgody na stałą usługę)
1. RunPod → Serverless → New Endpoint → źródło: to repo (GitHub), Dockerfile `worker/beat/Dockerfile`.
2. GPU 24 GB (RTX 4090 / L4), Min workers 0, Max workers 2, Idle timeout 5 s, FlashBoot włączony.
3. W Supabase → Edge Functions → Secrets dodaj `RUNPOD_ENDPOINT_ID` i `RUNPOD_API_KEY` (osobny klucz tylko dla tego endpointu).

Bez tych sekretów `beat-create` od razu zwraca komunikat i oddaje monetę.

Test bez endpointu: `python handler.py --wait-input input.json` na zwykłym podzie GPU (konto testowe z flagą `brd_tester`).
