#!/usr/bin/env bash
# PostgreSQL integration tests (npm run test:pg).
#
# Starts a throwaway local Postgres, applies the Supabase shim and every
# migration in ../supabase/migrations, runs test/pg/*.test.js against it, then
# deletes it. Nothing touches the hosted Supabase database: DATABASE_URL is
# replaced for the test process, and the tests refuse a non-local database.
#
#   PG_BIN       Postgres binaries (default: newest /usr/lib/postgresql/*/bin)
#   PG_TEST_PORT port for the temporary server (default 55432)
#   KEEP_PG=1    leave the database running afterwards (prints its URL)
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
MIGRATIONS="$HERE/../supabase/migrations"
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${PG_TEST_PORT:-55432}"

if [ -z "$PG_BIN" ] || [ ! -x "$PG_BIN/initdb" ]; then
  echo "Postgres server binaries not found; set PG_BIN (e.g. /usr/lib/postgresql/18/bin)" >&2
  exit 1
fi

DATA="$(mktemp -d "${TMPDIR:-/tmp}/bilopay-pgtest.XXXXXX")"
cleanup() {
  if [ "${KEEP_PG:-}" = "1" ]; then
    echo "Kept: TEST_DATABASE_URL=postgres://postgres@127.0.0.1:$PORT/bilopay_test  (stop: $PG_BIN/pg_ctl -D $DATA stop)"
    return
  fi
  "$PG_BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DATA"
}
trap cleanup EXIT

"$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust -E UTF8 >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA" -l "$DATA/server.log" -w \
  -o "-p $PORT -k $DATA -c listen_addresses=127.0.0.1 -c fsync=off" start >/dev/null

PSQL=("$PG_BIN/psql" -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres)
"${PSQL[@]}" -d postgres -c 'create database bilopay_test' >/dev/null
"${PSQL[@]}" -d bilopay_test -f "$HERE/test/pg/supabase-shim.sql" >/dev/null
for f in "$MIGRATIONS"/*.sql; do
  echo "migrate: $(basename "$f")"
  "${PSQL[@]}" -d bilopay_test -f "$f" >/dev/null
done

export TEST_DATABASE_URL="postgres://postgres@127.0.0.1:$PORT/bilopay_test"
cd "$HERE"
node --test --test-concurrency=1 "${@:-test/pg/*.test.js}"
