-- Stage 2. Run with psql -X against the reviewed direct Neon connection after the database ACL handoff.
-- The rehearsal executor remains NOLOGIN pending a separate credential handoff.
\set ON_ERROR_STOP on

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;

DO $$
DECLARE
  original_db pg_database%ROWTYPE;
  rehearsal_db pg_database%ROWTYPE;
  original_logins text[];
  rehearsal_logins text[];
BEGIN
  IF current_database() <> 'mb03_rehearsal_clean'
     OR current_user <> 'pbos_runner_owner' OR session_user <> 'pbos_runner_owner'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM 'br-blue-thunder-arwow6zx'
     OR current_setting('neon.endpoint_id', true) IS DISTINCT FROM 'ep-crimson-hall-arwa9ba2' THEN
    RAISE EXCEPTION 'unexpected rehearsal database, owner, branch or endpoint';
  END IF;
  PERFORM pg_advisory_xact_lock(184948, 41);

  SELECT * INTO original_db FROM pg_database WHERE datname = 'pbos_runner';
  SELECT * INTO rehearsal_db FROM pg_database WHERE datname = 'mb03_rehearsal_clean';
  IF original_db.oid IS DISTINCT FROM 16394::oid OR rehearsal_db.oid IS DISTINCT FROM 24576::oid
     OR original_db.datdba IS DISTINCT FROM current_user::regrole::oid
     OR rehearsal_db.datdba IS DISTINCT FROM current_user::regrole::oid
     OR original_db.datallowconn IS DISTINCT FROM true OR rehearsal_db.datallowconn IS DISTINCT FROM true
     OR original_db.datistemplate OR rehearsal_db.datistemplate THEN
    RAISE EXCEPTION 'reviewed rehearsal database identities or connection state differ';
  END IF;
  IF to_regnamespace('pbos_runner') IS NOT NULL OR to_regrole('pbos_mb03_rehearsal_executor') IS NOT NULL THEN
    RAISE EXCEPTION 'rehearsal runner schema or executor role already exists';
  END IF;

  SELECT array_agg(rolname::text ORDER BY rolname::text COLLATE "C") INTO original_logins
  FROM pg_roles WHERE rolcanlogin AND NOT rolsuper AND has_database_privilege(oid, original_db.oid, 'CONNECT');
  SELECT array_agg(rolname::text ORDER BY rolname::text COLLATE "C") INTO rehearsal_logins
  FROM pg_roles WHERE rolcanlogin AND NOT rolsuper AND has_database_privilege(oid, rehearsal_db.oid, 'CONNECT');
  IF original_logins IS DISTINCT FROM ARRAY['neon_service', 'pbos_canon_archive_reader',
       'pbos_mb03_staging_executor', 'pbos_runner_owner']
     OR rehearsal_logins IS DISTINCT FROM ARRAY['pbos_runner_owner']
     OR (SELECT array_agg(r.rolname::text ORDER BY r.rolname::text COLLATE "C")
         FROM aclexplode(original_db.datacl) AS a LEFT JOIN pg_roles AS r ON r.oid = a.grantee
         WHERE a.privilege_type = 'CONNECT') IS DISTINCT FROM ARRAY['neon_service', 'neon_superuser',
           'pbos_canon_archive_reader', 'pbos_mb03_staging_executor', 'pbos_runner_owner']
     OR EXISTS (SELECT 1 FROM aclexplode(original_db.datacl)
                WHERE privilege_type = 'CONNECT' AND (grantor <> original_db.datdba OR is_grantable))
     OR EXISTS (
       WITH expected AS (
         SELECT * FROM aclexplode(acldefault('d', rehearsal_db.datdba)) WHERE grantee = rehearsal_db.datdba
       ), observed AS (
         SELECT * FROM aclexplode(COALESCE(rehearsal_db.datacl, acldefault('d', rehearsal_db.datdba)))
       )
       (SELECT * FROM expected EXCEPT SELECT * FROM observed)
       UNION ALL
       (SELECT * FROM observed EXCEPT SELECT * FROM expected)
     ) THEN
    RAISE EXCEPTION 'reviewed database CONNECT or ACL handoff differs';
  END IF;
END $$;

CREATE ROLE pbos_mb03_rehearsal_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE mb03_rehearsal_clean TO pbos_mb03_rehearsal_executor;

CREATE SCHEMA pbos_runner AUTHORIZATION pbos_runner_owner;
CREATE TABLE pbos_runner.execution_lease (
  resource text PRIMARY KEY,
  owner_id uuid NOT NULL,
  fencing_token bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE TABLE pbos_runner.mission_checkpoint (
  mission_id text PRIMARY KEY,
  repository text NOT NULL,
  lease_resource text NOT NULL,
  owner_id uuid NOT NULL,
  fencing_token bigint NOT NULL,
  state_version bigint NOT NULL,
  checkpoint_ciphertext bytea NOT NULL,
  updated_at timestamptz NOT NULL
);

\ir mb03-fenced-execution-lease.sql
\ir mb03-fenced-mission-checkpoint.sql
\ir mb03-durable-mission-approval-nonce.sql
\ir mb03-disposable-genesis-state.sql
\ir mb03-disposable-genesis-state-inspection-v2.sql
\ir mb03-rehearsal-executor-grants.sql

DO $$
DECLARE
  rehearsal_role pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO rehearsal_role FROM pg_roles WHERE rolname = 'pbos_mb03_rehearsal_executor';
  IF rehearsal_role.oid IS NULL OR rehearsal_role.rolcanlogin OR rehearsal_role.rolsuper
     OR rehearsal_role.rolcreatedb OR rehearsal_role.rolcreaterole OR rehearsal_role.rolinherit
     OR rehearsal_role.rolreplication OR rehearsal_role.rolbypassrls
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = rehearsal_role.oid)
     OR has_database_privilege(rehearsal_role.oid, 'pbos_runner', 'CONNECT')
     OR NOT has_database_privilege(rehearsal_role.oid, current_database(), 'CONNECT')
     OR has_database_privilege(rehearsal_role.oid, current_database(), 'CREATE,TEMP,CONNECT WITH GRANT OPTION') THEN
    RAISE EXCEPTION 'rehearsal executor isolation differs after grants';
  END IF;

  IF NOT pbos_runner.initialize_mb03_disposable_namespace(
    'mb03-rehearsal-fe459ed7-a16f-408f-b870-64db012dd8f0',
    '2f48068fc89fd278cf4f932ac4ea3cd9ec4e9e2990a330cf78d7551b33ccb47d',
    'e33dc788-dc62-4b86-a26a-21e54ac20d58'::uuid
  ) THEN
    RAISE EXCEPTION 'could not initialize the approved rehearsal namespace';
  END IF;
END $$;
COMMIT;

SELECT 'REHEARSAL_SCHEMA_BOOTSTRAPPED' AS status, current_database() AS database,
       'pbos_mb03_rehearsal_executor' AS role, false AS role_login;
