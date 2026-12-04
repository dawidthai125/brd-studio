#!/usr/bin/env bash
# Blokuje klucze i adresy Supabase oraz inne sekrety w kodzie.
# Adres i klucze podaje się tylko przez zmienne środowiskowe / sekrety CI.
set -euo pipefail
PATTERN='[a-z0-9]{20}\.supabase\.(co|in)|https?://[a-z0-9-]+\.supabase\.(co|in)|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|sb_(publishable|secret)_[A-Za-z0-9_-]{10,}|sk_(live|test)_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|postgres(ql)?://[^ "'"'"']*:[^ "'"'"']*@'
if [ "${1:-}" = "--staged" ]; then
  hits=$(git diff --cached -U0 --no-color | grep -E '^\+' | grep -nIE "$PATTERN" || true)
else
  hits=$(git grep --untracked -nIE "$PATTERN" -- . ':!scripts/check-secrets.sh' || true)
fi
if [ -n "$hits" ]; then
  echo "Znaleziono klucz lub adres Supabase / sekret – usuń go i użyj zmiennej środowiskowej:" >&2
  echo "$hits" | sed -E 's/(eyJ|sb_|sk_)[A-Za-z0-9_.-]{6}[A-Za-z0-9_.-]*/\1…(ukryte)/g' >&2
  exit 1
fi
echo "OK: brak kluczy i adresów Supabase."
