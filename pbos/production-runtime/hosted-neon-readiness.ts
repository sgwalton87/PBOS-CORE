import type { NeonLeaseSql } from "./neon-fenced-lease-provider";

export const HOSTED_NEON_DATABASE = "pbos_runner";
export const CLEAN_REHEARSAL_NEON_DATABASE = "mb03_rehearsal_clean";
export const MISSION_NEON_BRANCH = "br-billowing-forest-ar8pwj81";
export const MISSION_NEON_ENDPOINT = "ep-silent-lab-ar43qcr3";

export type CleanRehearsalNeonIdentity = Readonly<{ branch: string; endpoint: string }>;

const REQUIRED_TABLES = ["canonical_state", "execution_lease", "mission_approval_nonce", "mission_checkpoint"];
const REQUIRED_FUNCTIONS = [
  "acquire_execution_lease(text,uuid,integer)",
  "renew_execution_lease(text,uuid,bigint,integer)",
  "release_execution_lease(text,uuid,bigint)",
  "consume_mission_approval_nonce(uuid,text,text,timestamp with time zone)",
  "commit_mission_checkpoint(text,text,text,uuid,bigint,bigint,bytea)"
];

const REHEARSAL_FUNCTIONS = [...REQUIRED_FUNCTIONS, "inspect_mb03_disposable_namespace(text)"];
const NAMESPACE_WRITE_FUNCTIONS = [
  "initialize_mb03_disposable_namespace(text,text,uuid)",
  "append_mb03_disposable_event(text,uuid,text,text,text,jsonb,text,bigint,bigint)",
  "append_mb03_disposable_event(text,uuid,text,text,text,jsonb,bigint,bigint)"
];

/** Verifies role and catalog bindings without invoking any mission function. */
export async function verifyHostedNeonReadiness(db: NeonLeaseSql, expectedDatabase: string, expectedRole: string): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(`SELECT (
    current_database() = $1 AND current_user::text = $2
    AND current_setting('transaction_read_only') = 'on'
    AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))
    AND has_schema_privilege(current_user, 'pbos_runner', 'USAGE')
    AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) AS t(name)
      WHERE to_regclass('pbos_runner.' || t.name) IS NULL)
    AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) AS f(signature)
      WHERE to_regprocedure('pbos_runner.' || f.signature) IS NULL
        OR NOT has_function_privilege(current_user, to_regprocedure('pbos_runner.' || f.signature), 'EXECUTE'))
  ) AS ready`, [expectedDatabase, expectedRole, REQUIRED_TABLES, REQUIRED_FUNCTIONS]);
  return result.rows.length === 1 && result.rows[0].ready === true;
}

/** Check the rehearsal role's live capabilities in a read-only transaction before admission. */
export async function verifyHostedNeonRehearsalReadiness(
  db: NeonLeaseSql, expectedDatabase: string, expectedRole: string, cleanIdentity?: CleanRehearsalNeonIdentity
): Promise<boolean> {
  if (expectedDatabase === CLEAN_REHEARSAL_NEON_DATABASE ? !cleanIdentity :
    expectedDatabase !== HOSTED_NEON_DATABASE || cleanIdentity) return false;
  const result = await db.query<{ ready: boolean }>(`WITH runtime_permissions(name, privilege) AS (VALUES
    ('execution_lease', 'SELECT'), ('execution_lease', 'INSERT'), ('execution_lease', 'UPDATE'),
    ('mission_checkpoint', 'SELECT'), ('mission_checkpoint', 'INSERT'), ('mission_checkpoint', 'UPDATE'),
    ('mission_approval_nonce', 'INSERT')
  ), protected_tables(name) AS (VALUES ('mb03_disposable_namespace'), ('mb03_disposable_event'))
  SELECT (
    current_database() = $1 AND current_user::text = $2 AND session_user::text = $2
    AND current_setting('transaction_read_only') = 'on'
    AND NOT EXISTS (SELECT 1 FROM pg_roles AS r
      WHERE (r.oid = current_user::regrole OR pg_has_role(current_user, r.oid, 'MEMBER'))
      AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication OR r.rolname IN (
        'pbos_mb03_staging_executor', 'pbos_runner_owner', 'pg_read_all_data', 'pg_write_all_data',
        'pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program', 'pg_maintain')))
    AND has_schema_privilege(current_user, 'pbos_runner', 'USAGE')
    AND NOT has_schema_privilege(current_user, 'pbos_runner', 'CREATE')
    AND to_regclass('pbos_runner.canonical_state') IS NULL
    AND ($1 <> $8 OR (
      current_setting('neon.branch_id', true) = $5
      AND current_setting('neon.endpoint_id', true) = $6
      AND to_regclass('pbos_runner.canon_document_archive') IS NULL
      AND has_database_privilege(current_user, current_database(), 'CONNECT')
      AND NOT has_database_privilege(current_user, current_database(), 'CREATE,TEMP,CONNECT WITH GRANT OPTION')
      AND NOT has_database_privilege('pbos_mb03_staging_executor', current_database(), 'CONNECT')
      AND NOT EXISTS (SELECT 1 FROM pg_database AS sibling
        WHERE sibling.datname = $7 AND has_database_privilege(current_user, sibling.oid, 'CONNECT'))))
    AND to_regclass('pbos_runner.mb03_disposable_namespace') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text($3::jsonb) AS f(signature)
      WHERE to_regprocedure('pbos_runner.' || f.signature) IS NULL
        OR NOT has_function_privilege(current_user, to_regprocedure('pbos_runner.' || f.signature), 'EXECUTE')
        OR has_function_privilege(current_user, to_regprocedure('pbos_runner.' || f.signature), 'EXECUTE WITH GRANT OPTION'))
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text($4::jsonb) AS f(signature)
      WHERE has_function_privilege(current_user, to_regprocedure('pbos_runner.' || f.signature), 'EXECUTE'))
    AND NOT EXISTS (SELECT 1 FROM runtime_permissions AS p
      WHERE to_regclass('pbos_runner.' || p.name) IS NULL
        OR NOT has_table_privilege(current_user, to_regclass('pbos_runner.' || p.name), p.privilege)
        OR has_table_privilege(current_user, to_regclass('pbos_runner.' || p.name), p.privilege || ' WITH GRANT OPTION')
        OR has_table_privilege(current_user, to_regclass('pbos_runner.' || p.name), 'DELETE,TRUNCATE,TRIGGER'))
    AND NOT EXISTS (SELECT 1 FROM (SELECT DISTINCT name FROM runtime_permissions) AS t
      WHERE has_any_column_privilege(current_user, to_regclass('pbos_runner.' || t.name),
        'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION'))
    -- ON CONFLICT needs SELECT on nonce alone. Check effective privileges on every other column,
    -- including grants inherited from table ACLs or role membership.
    AND NOT EXISTS (SELECT 1 FROM pg_attribute AS a
      WHERE a.attrelid = to_regclass('pbos_runner.mission_approval_nonce') AND a.attnum > 0
        AND NOT a.attisdropped AND a.attname <> 'nonce'
        AND has_column_privilege(current_user, a.attrelid, a.attnum, 'SELECT'))
    AND has_column_privilege(current_user, to_regclass('pbos_runner.mission_approval_nonce'), 'nonce', 'SELECT')
    AND NOT has_any_column_privilege(current_user, to_regclass('pbos_runner.mission_approval_nonce'), 'UPDATE')
    AND NOT EXISTS (SELECT 1 FROM protected_tables AS t
      WHERE has_any_column_privilege(current_user, to_regclass('pbos_runner.' || t.name), 'SELECT,INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(current_user, to_regclass('pbos_runner.' || t.name), 'DELETE,TRUNCATE,TRIGGER'))
  ) AS ready`, [expectedDatabase, expectedRole, JSON.stringify(REHEARSAL_FUNCTIONS), JSON.stringify(NAMESPACE_WRITE_FUNCTIONS),
    cleanIdentity?.branch ?? "", cleanIdentity?.endpoint ?? "", HOSTED_NEON_DATABASE, CLEAN_REHEARSAL_NEON_DATABASE]);
  return result.rows.length === 1 && result.rows[0].ready === true;
}
