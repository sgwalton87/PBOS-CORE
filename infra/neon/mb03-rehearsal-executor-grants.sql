-- Apply after the MB-03 runner migrations, only on the isolated rehearsal database.
-- Provision the dedicated login and seed each approved namespace under separate custody.
DO $$
BEGIN
  IF current_database() NOT IN ('pbos_runner', 'mb03_rehearsal_clean')
     OR to_regclass('pbos_runner.canonical_state') IS NOT NULL THEN
    RAISE EXCEPTION 'rehearsal grants require an isolated runner database without canonical state';
  END IF;
  IF current_database() = 'mb03_rehearsal_clean' AND (
     to_regclass('pbos_runner.canon_document_archive') IS NOT NULL
     OR NOT has_database_privilege('pbos_mb03_rehearsal_executor', current_database(), 'CONNECT')
     OR has_database_privilege('pbos_mb03_rehearsal_executor', current_database(), 'CREATE,TEMP,CONNECT WITH GRANT OPTION')
     OR has_database_privilege('pbos_mb03_staging_executor', current_database(), 'CONNECT')
     OR EXISTS (SELECT 1 FROM pg_database AS sibling WHERE sibling.datname = 'pbos_runner'
                AND has_database_privilege('pbos_mb03_rehearsal_executor', sibling.oid, 'CONNECT'))
  ) THEN
    RAISE EXCEPTION 'clean rehearsal database isolation or connection privileges differ';
  END IF;
  GRANT USAGE ON SCHEMA pbos_runner TO pbos_mb03_rehearsal_executor;

  -- The existing fencing and checkpoint functions run with invoker privileges.
  GRANT SELECT, INSERT, UPDATE ON pbos_runner.execution_lease, pbos_runner.mission_checkpoint
    TO pbos_mb03_rehearsal_executor;
  GRANT INSERT ON pbos_runner.mission_approval_nonce TO pbos_mb03_rehearsal_executor;
  -- The nonce is the conflict target for the insert's replay check.
  GRANT SELECT (nonce) ON pbos_runner.mission_approval_nonce TO pbos_mb03_rehearsal_executor;

  GRANT EXECUTE ON FUNCTION
    pbos_runner.acquire_execution_lease(text,uuid,integer),
    pbos_runner.renew_execution_lease(text,uuid,bigint,integer),
    pbos_runner.release_execution_lease(text,uuid,bigint),
    pbos_runner.consume_mission_approval_nonce(uuid,text,text,timestamp with time zone),
    pbos_runner.commit_mission_checkpoint(text,text,text,uuid,bigint,bigint,bytea),
    pbos_runner.inspect_mb03_disposable_namespace(text)
    TO pbos_mb03_rehearsal_executor;
END $$;
