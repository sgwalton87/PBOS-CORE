-- Run with psql against postgres on the reviewed Neon rehearsal compute.
-- Adapt only the two database OIDs when testing in a private PostgreSQL fixture.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;

DO $open_clean$
DECLARE
    original_oid CONSTANT oid := 16394::oid;
    clean_oid CONSTANT oid := 24576::oid;
    existing_logins CONSTANT text[] := ARRAY[
        'neon_service', 'pbos_canon_archive_reader', 'pbos_mb03_staging_executor', 'pbos_runner_owner'
    ];
    owner_oid oid := to_regrole('pbos_runner_owner');
    neon_admin_oid oid := to_regrole('neon_superuser');
    original_acl aclitem[];
    original_after aclitem[];
    clean_after aclitem[];
BEGIN
    IF current_database() <> 'postgres' OR session_user <> 'pbos_runner_owner'
       OR current_user <> session_user OR neon_admin_oid IS NULL
       OR current_setting('neon.branch_id', true) IS DISTINCT FROM 'br-blue-thunder-arwow6zx'
       OR current_setting('neon.endpoint_id', true) IS DISTINCT FROM 'ep-crimson-hall-arwa9ba2'
    THEN
        RAISE EXCEPTION 'Unexpected rehearsal maintenance identity';
    END IF;
    PERFORM pg_advisory_xact_lock(184948, 41);

    SELECT datacl INTO STRICT original_acl FROM pg_database
    WHERE oid = original_oid AND datname = 'pbos_runner' AND datdba = owner_oid
          AND datallowconn AND NOT datistemplate;
    IF NOT EXISTS (
        SELECT FROM pg_database
        WHERE oid = clean_oid AND datname = 'mb03_rehearsal_clean' AND datdba = owner_oid
              AND NOT datallowconn AND NOT datistemplate AND datacl IS NULL
    ) OR EXISTS (
        SELECT FROM pg_database WHERE datname = 'mb03_rehearsal_schema_snapshot'
    ) OR to_regrole('pbos_mb03_rehearsal_executor') IS NOT NULL
    THEN
        RAISE EXCEPTION 'Unexpected clean database or rehearsal role; reconcile before retrying';
    END IF;
    IF EXISTS (SELECT FROM pg_stat_activity WHERE datid IN (original_oid, clean_oid))
       OR EXISTS (SELECT FROM pg_prepared_xacts WHERE database IN ('pbos_runner', 'mb03_rehearsal_clean'))
    THEN
        RAISE EXCEPTION 'Rehearsal databases are in use; leave connections intact';
    END IF;

    IF ARRAY(
        SELECT grantee FROM aclexplode(original_acl)
        WHERE privilege_type = 'CONNECT' AND grantor = owner_oid AND NOT is_grantable ORDER BY grantee
    ) <> ARRAY(
        SELECT unnest(ARRAY[0::oid, neon_admin_oid, owner_oid]) ORDER BY 1
    ) OR EXISTS (
        SELECT FROM aclexplode(original_acl)
        WHERE privilege_type = 'CONNECT' AND (grantor <> owner_oid OR is_grantable)
    ) OR ARRAY(
        SELECT rolname::text FROM pg_roles WHERE rolcanlogin AND NOT rolsuper
        AND has_database_privilege(oid, original_oid, 'CONNECT') ORDER BY rolname::text COLLATE "C"
    ) <> existing_logins OR ARRAY(
        SELECT rolname::text FROM pg_roles WHERE rolcanlogin AND NOT rolsuper
        AND has_database_privilege(oid, clean_oid, 'CONNECT') ORDER BY rolname::text COLLATE "C"
    ) <> existing_logins OR ARRAY(
        SELECT rolname::text FROM pg_roles
        WHERE rolname::text = ANY(existing_logins) AND pg_has_role(oid, neon_admin_oid, 'USAGE')
        ORDER BY rolname::text COLLATE "C"
    ) <> ARRAY['pbos_runner_owner']
    THEN
        RAISE EXCEPTION 'Rehearsal database connection privileges or authorized login set changed';
    END IF;

    REVOKE CONNECT ON DATABASE pbos_runner FROM PUBLIC;
    GRANT CONNECT ON DATABASE pbos_runner
        TO neon_service, pbos_canon_archive_reader, pbos_mb03_staging_executor;
    REVOKE ALL PRIVILEGES ON DATABASE mb03_rehearsal_clean FROM PUBLIC;
    ALTER DATABASE mb03_rehearsal_clean ALLOW_CONNECTIONS true;

    SELECT datacl INTO STRICT original_after FROM pg_database
    WHERE oid = original_oid AND datname = 'pbos_runner' AND datdba = owner_oid AND datallowconn;
    SELECT datacl INTO STRICT clean_after FROM pg_database
    WHERE oid = clean_oid AND datname = 'mb03_rehearsal_clean' AND datdba = owner_oid AND datallowconn;
    -- Compare the full expanded ACLs. The only original ACL changes permitted
    -- are removing PUBLIC CONNECT and restoring it for the reviewed logins.
    IF EXISTS (
        WITH expected AS (
            SELECT * FROM aclexplode(original_acl) WHERE grantee <> 0 OR privilege_type <> 'CONNECT'
            UNION ALL
            SELECT owner_oid, oid, 'CONNECT', false FROM pg_roles
            WHERE rolname IN ('neon_service', 'pbos_canon_archive_reader', 'pbos_mb03_staging_executor')
        ), observed AS (SELECT * FROM aclexplode(original_after))
        (SELECT * FROM expected EXCEPT SELECT * FROM observed)
        UNION ALL
        (SELECT * FROM observed EXCEPT SELECT * FROM expected)
    ) OR EXISTS (
        WITH expected AS (
            SELECT * FROM aclexplode(acldefault('d', owner_oid)) WHERE grantee = owner_oid
        ), observed AS (SELECT * FROM aclexplode(clean_after))
        (SELECT * FROM expected EXCEPT SELECT * FROM observed)
        UNION ALL
        (SELECT * FROM observed EXCEPT SELECT * FROM expected)
    ) OR ARRAY(
        SELECT rolname::text FROM pg_roles WHERE rolcanlogin AND NOT rolsuper
        AND has_database_privilege(oid, original_oid, 'CONNECT') ORDER BY rolname::text COLLATE "C"
    ) <> existing_logins
    THEN
        RAISE EXCEPTION 'Rehearsal database connection changes diverged; transaction rolled back';
    END IF;
END
$open_clean$;
COMMIT;

SELECT datname, oid, datallowconn FROM pg_database
WHERE datname IN ('pbos_runner', 'mb03_rehearsal_clean') ORDER BY datname;
