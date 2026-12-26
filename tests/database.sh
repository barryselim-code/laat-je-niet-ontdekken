#!/usr/bin/env bash
# Maakt een lege testdatabase met het echte schema. Gebruikt de gewone PG-variabelen (PGHOST, PGPORT, PGUSER, PGPASSWORD).
set -euo pipefail
map=$(cd "$(dirname "$0")/.." && pwd)
db=${BETRAPT_TESTDB:-betrapt_test}
case "${PGHOST:-localhost}" in localhost|127.0.0.1|/*) ;; *) echo "Alleen op een lokale database: PGHOST=$PGHOST" >&2; exit 1;; esac
psql -d postgres -qv ON_ERROR_STOP=1 -c "drop database if exists $db" -c "create database $db encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0" 2>/dev/null
export PGOPTIONS='-c client_min_messages=warning'
voer() { psql -d "$db" -qv ON_ERROR_STOP=1 -f "$1" >/dev/null; }
voer "$map/tests/opzet.sql"
voer "$map/supabase/schema.sql"
voer "$map/supabase/import_van_github.sql"
# opnieuw uitvoeren moet veilig zijn (staat zo in schema.sql)
voer "$map/supabase/schema.sql"
voer "$map/supabase/import_van_github.sql"
echo "Testdatabase $db staat klaar."
