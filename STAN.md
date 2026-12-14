
## 14.12.2026 ~19:50 – audyt 3 (test po zmianach)
- Testy API na produkcji (konto testowe utworzone i usunięte, bez śladów): 31/31 OK – logowanie/odświeżenie, bez subskrypcji blokada projektów i wgrywania, z subskrypcją projekty/notatki (limit 5)/ścieżki (limit 4 z bitem), upload/asset/pobranie, cudzy folder zablokowany, limit 1 GB, master_use, coins_sync, store-verify/apple-notifications/google-rtdn odrzucają fałszywki, RLS.
- 57e9931: czytelne komunikaty zamiast „database error, code: P0001” przy odrzuconym zapisie pliku; APK #80 zielony (nie w sklepach).
- Test T65 zlecony mostem (most-brd-studio-20261214184915-14862), czekam na raport.
