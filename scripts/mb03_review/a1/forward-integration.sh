#!/usr/bin/env bash
# Private throwaway PostgreSQL instance. Never use a configured server.
set -euo pipefail
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGDATABASE PGUSER PGPASSFILE
root=$(mktemp -d /tmp/mb03-a1.XXXXXXXX)
export PGHOST="$root" PGDATA="$root/db" PGPORT=5432
initdb -U fixture_admin --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
trap 'pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null && rm -rf "$root"' EXIT
pg_ctl -D "$PGDATA" -l "$root/postgres.log" -w start -o "-k $root -c listen_addresses=''" >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -U fixture_admin postgres <<'SQL'
CREATE ROLE pbos_runner_owner LOGIN CREATEROLE;
GRANT pg_read_all_data TO pbos_runner_owner;
CREATE ROLE pbos_mb03_staging_executor NOLOGIN;
CREATE ROLE pbos_mb03_rehearsal_executor NOLOGIN;
CREATE DATABASE mb03_rehearsal_clean OWNER pbos_runner_owner;
REVOKE ALL ON DATABASE mb03_rehearsal_clean FROM PUBLIC;
SQL
export PGUSER=pbos_runner_owner PGDATABASE=mb03_rehearsal_clean
export PGOPTIONS="-c neon.branch_id=br-blue-thunder-arwow6zx -c neon.endpoint_id=ep-crimson-hall-arwa9ba2"
psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA pbos_runner;
CREATE TABLE pbos_runner.execution_lease(resource text PRIMARY KEY,owner_id uuid NOT NULL,
  fencing_token bigint NOT NULL,expires_at timestamptz NOT NULL,updated_at timestamptz NOT NULL);
CREATE TABLE pbos_runner.mission_checkpoint(mission_id text PRIMARY KEY);
\i infra/neon/mb03-fenced-execution-lease.sql
\i infra/neon/mb03-durable-mission-approval-nonce.sql
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA pbos_runner FROM PUBLIC;
SQL
node scripts/mb03_review/a1/forward-install.cjs > "$root/install.sql"
if PGOPTIONS="-c neon.branch_id=br-wrong -c neon.endpoint_id=ep-crimson-hall-arwa9ba2" \
    psql -X -q -v ON_ERROR_STOP=1 -f "$root/install.sql" 2>"$root/rejected"; then exit 1; fi
grep -q A1_FORWARD_TARGET_OR_BASELINE "$root/rejected"
psql -X -q -v ON_ERROR_STOP=1 -f "$root/install.sql"
if psql -X -q -v ON_ERROR_STOP=1 -f "$root/install.sql" 2>"$root/rejected"; then exit 1; fi
grep -q A1_FORWARD_TARGET_OR_BASELINE "$root/rejected"
node scripts/mb03_review/a1/forward-install.cjs --verify | psql -X -q -v ON_ERROR_STOP=1
echo "A1 forward installation and effective permissions passed"

node scripts/mb03_review/a1/rehearsal-install.cjs > "$root/pair.sql"
# Reproduce the live login state and require a closed role during installation.
psql -X -q -v ON_ERROR_STOP=1 -U fixture_admin -c 'ALTER ROLE pbos_mb03_rehearsal_executor LOGIN'
if psql -X -q -v ON_ERROR_STOP=1 -f "$root/pair.sql" 2>"$root/rejected"; then exit 1; fi
grep -q A1_FORWARD_TARGET_OR_BASELINE "$root/rejected"
psql -X -q -v ON_ERROR_STOP=1 -U fixture_admin -c 'ALTER ROLE pbos_mb03_rehearsal_executor NOLOGIN'
psql -X -q -v ON_ERROR_STOP=1 -f "$root/pair.sql"
node --import tsx scripts/mb03_review/a1/rehearsal-pair-integration.cjs
# The original verification asserts all four forward tables are still empty.
node scripts/mb03_review/a1/forward-install.cjs --verify | psql -X -q -v ON_ERROR_STOP=1
node --import tsx scripts/mb03_review/a1/forward-integration.cjs
