-- One inert install. Abort on any collision or wrong target, never resume partial DDL.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
DO $guard$
BEGIN
    IF current_database() <> 'mb03_rehearsal_clean'
        OR current_setting('neon.branch_id',true) IS DISTINCT FROM 'br-blue-thunder-arwow6zx'
        OR current_setting('neon.endpoint_id',true) IS DISTINCT FROM 'ep-crimson-hall-arwa9ba2'
        OR current_user <> 'pbos_runner_owner' OR current_user <> session_user
        OR to_regclass('pbos_runner.canonical_state') IS NOT NULL
        OR to_regnamespace('mb03_a1') IS NOT NULL
        OR has_database_privilege('pbos_mb03_staging_executor',current_database(),'CONNECT')
        OR EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database())
        OR EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid())
        OR EXISTS (SELECT FROM pbos_runner.execution_lease WHERE expires_at>clock_timestamp())
        OR EXISTS (SELECT FROM pbos_runner.mission_approval_nonce
            WHERE mission_id='MB03-MISSION-001' AND repository='sgwalton87/playbook-platform'
              AND nonce IN ('6ce074d6-b49d-4d25-bcfb-ce13864556bf','3a437073-c1a1-47ab-b150-e757655ebe4b',
                            'efaaa848-19a7-434e-8443-6e03cf4a03c3'))
        OR EXISTS (SELECT FROM pbos_runner.mission_checkpoint WHERE mission_id='MB03-MISSION-001')
    THEN RAISE EXCEPTION 'A1_FORWARD_TARGET_OR_BASELINE'; END IF;
END $guard$;
