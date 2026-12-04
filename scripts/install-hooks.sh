#!/usr/bin/env bash
# Instaluje lokalny hook: commit z kluczem lub adresem Supabase zostanie zatrzymany.
set -e
root=$(git rev-parse --show-toplevel)
printf '#!/usr/bin/env bash\nexec bash "%s/scripts/check-secrets.sh" --staged\n' "$root" > "$root/.git/hooks/pre-commit"
chmod +x "$root/.git/hooks/pre-commit"
echo "Hook zainstalowany."
