#!/bin/bash
# Uruchomienie na macOS: zbudowana aplikacja w symulatorze iPhone'a, trzy fazy (nagranie; ponowne otwarcie z urwanym spisem nagrań; potem z urwanym spisem i jego kopią).
# Użycie: uruchom.sh <App.app> <katalog wyników>. Kod 0 = oba podejścia grają w każdej fazie.
set -euo pipefail
APP=$1; OUT=$2; ID=pl.brdstudio.app; mkdir -p "$OUT"
UDID=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
d=json.load(sys.stdin)["devices"]
c=[([int(x) for x in r.split("iOS-")[1].split("-")],v["name"],v["udid"]) for r,l in d.items() if "iOS-" in r for v in l if v["name"].startswith("iPhone")]
c.sort(); print(c[-1][2]); print(c[-1][:2],file=sys.stderr)')
xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b > /dev/null
xcrun simctl install "$UDID" "$APP"
xcrun simctl privacy "$UDID" grant microphone "$ID" || true
DATA=$(xcrun simctl get_app_container "$UDID" "$ID" data)/Documents
bad=0
for f in 1 2 3; do
  # zapis spisu przerwany w połowie: po zamknięciu aplikacji skracamy plik
  if [ $f -ge 2 ]; then
    for p in index.json $([ $f = 3 ] && echo index.bak.json); do
      python3 -c 'import sys; p=sys.argv[1]; b=open(p,"rb").read(); assert len(b)>100; open(p,"wb").write(b[:len(b)//2]); print("urwany",p.split("/")[-1],len(b),"->",len(b)//2)' "$DATA/brd/demo/$p"
    done
  fi
  xcrun simctl launch "$UDID" "$ID"
  for _ in $(seq 180); do [ -s "$DATA/wynik-$f.json" ] && break; sleep 1; done
  xcrun simctl io "$UDID" screenshot "$OUT/faza-$f.png" || true
  echo "=== FAZA $f ==="
  if [ -s "$DATA/wynik-$f.json" ]; then sleep 1; cp "$DATA/wynik-$f.json" "$OUT/"; cat "$OUT/wynik-$f.json"; echo
    python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1]))["ok"] else 1)' "$OUT/wynik-$f.json" || bad=1
  else echo "BRAK WYNIKU"; bad=1; break; fi
  xcrun simctl terminate "$UDID" "$ID" || true
done
cp -R "$DATA/brd" "$OUT/pliki" || true
find "$DATA/brd" -type f -exec ls -l {} + || true
[ $bad = 0 ] && echo "WSZYSTKO OK" || { echo "ZLE"; exit 1; }
