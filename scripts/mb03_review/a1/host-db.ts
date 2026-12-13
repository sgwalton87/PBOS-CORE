import { rehearsalSql } from "../../../pbos/production-runtime/a1-rehearsals";
import { neon } from "@neondatabase/serverless";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { timeLeft } from "./google-identity";
import { archiveOperationSql } from "./observer";

export const archiveMutationSql = "SELECT mb03_a1.retain_mutation_response($1::uuid,$2,$3,$4) AS ok";

const branch = "br-blue-thunder-arwow6zx";
const endpoint = "ep-crimson-hall-arwa9ba2";
const database = "mb03_rehearsal_clean";

export function checkDbUrl(raw: string, role: string) {
    const url = new URL(raw);
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(role) || !url.password || url.protocol !== "postgresql:" ||
        !/^ep-crimson-hall-arwa9ba2(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/.test(url.hostname) ||
        (url.port && url.port !== "5432") || url.hash || url.pathname !== "/" + database ||
        decodeURIComponent(url.username) !== role ||
        [...url.searchParams].some(([k, v]) => !["sslmode", "channel_binding"].includes(k) ||
            v !== "require" || url.searchParams.getAll(k).length !== 1)) throw Error("A1_DB_TARGET");
}

/** Node client always reaches Neon over HTTPS. Every function call is a separate autocommit transaction. */
export async function privateDb(raw: string, role: string, deadline: number, forward: boolean): Promise<NeonLeaseSql> {
    if (!forward && !/^mb03_a1_rehearsal_(issuer|launcher|observer|state|publisher|reader)$/.test(role))
        throw Error("A1_REHEARSAL_ROLE");
    checkDbUrl(raw, role);
    const sql = neon(raw, {fullResults: true});
    const db: NeonLeaseSql = {
        async query<T extends Record<string, unknown>>(query: string, params: readonly unknown[]) {
            // The sole post-expiry write is a received original operation reference.
            // It cannot unspend the reservation, bind an execution or start any effect.
            const archival = query === archiveOperationSql ||
                query === "SELECT mb03_a1.archive_response($1::uuid,$2::text,$3::text) AS ref" ||
                query === archiveMutationSql;
            const result = await sql.query(forward ? query : rehearsalSql(query), [...params], {fetchOptions: {
                signal: AbortSignal.timeout(archival ? 4000 : timeLeft(deadline)), redirect: "error"
            }});
            return {rows: result.rows as T[]};
        }
    };
    const result = await db.query(`SELECT current_user::text=$1 AND session_user::text=$1
        AND current_database()=$2 AND current_setting('neon.branch_id',true)=$3
        AND current_setting('neon.endpoint_id',true)=$4 AND NOT EXISTS (
            SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='pbos_runner' AND c.relname='canonical_state')
        AND NOT EXISTS (SELECT FROM pg_roles r WHERE pg_has_role(current_user,r.oid,'MEMBER')
          AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
            OR r.rolname IN ('pg_read_all_data','pg_write_all_data','pg_execute_server_program','pg_write_server_files','pg_read_server_files')))
        AS ok`, [role, database, branch, endpoint]);
    if (result.rows.length !== 1 || result.rows[0].ok !== true) throw Error("A1_DB_IDENTITY");
    // Check the other schema by parameter so its name cannot be rewritten.
    const isolated = await db.query(`SELECT NOT EXISTS (SELECT FROM pg_roles
        WHERE pg_has_role(current_user,oid,'MEMBER') AND
        has_schema_privilege(oid,to_regnamespace($1::text),'USAGE,CREATE')) AS ok`,
        [forward ? "mb03_a1_rehearsal" : "mb03_a1"]);
    if (isolated.rows.length!==1 || isolated.rows[0].ok!==true) throw Error("A1_DB_CROSS_SCOPE");
    return db;
}

/** Dedicated service roles may use only their reviewed A1 functions. Reject even
 * a non-inherited membership that could acquire extra authority via SET ROLE. */
export async function verifyHostDbRole(db: NeonLeaseSql, allowed: readonly string[]) {
    const result = await db.query(`WITH reachable AS (
        SELECT oid FROM pg_roles WHERE pg_has_role(current_user,oid,'MEMBER')
    ) SELECT
        has_schema_privilege(current_user,'mb03_a1','USAGE')
        AND NOT EXISTS(SELECT FROM reachable r WHERE has_schema_privilege(r.oid,'mb03_a1','CREATE')
          OR has_schema_privilege(r.oid,'pbos_runner','CREATE'))
        AND NOT EXISTS (SELECT FROM pg_class c CROSS JOIN reachable r
          WHERE c.relnamespace IN ('mb03_a1'::regnamespace,'pbos_runner'::regnamespace) AND
          (r.oid=c.relowner OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR
           has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))
        AND NOT EXISTS (SELECT FROM pg_proc p CROSS JOIN reachable r
          WHERE p.pronamespace='pbos_runner'::regnamespace AND
            (p.proowner=r.oid OR (has_schema_privilege(r.oid,p.pronamespace,'USAGE') AND
              has_function_privilege(r.oid,p.oid,'EXECUTE'))))
        AND NOT EXISTS (SELECT FROM pg_proc p CROSS JOIN reachable r
          WHERE p.pronamespace='mb03_a1'::regnamespace AND (r.oid=p.proowner OR
           has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR
           (has_function_privilege(r.oid,p.oid,'EXECUTE') AND NOT p.proname::text=ANY($1::text[]))))
        AND (SELECT count(*) FROM pg_proc WHERE pronamespace='mb03_a1'::regnamespace AND
          proname::text=ANY($1::text[]) AND has_function_privilege(current_user,oid,'EXECUTE'))=$2
        AND (SELECT count(*) FROM pg_proc WHERE pronamespace='mb03_a1'::regnamespace AND proname::text=ANY($1::text[]))=$2
        AS ok`, [allowed, allowed.length]);
    if (result.rows.length !== 1 || result.rows[0].ok !== true) throw Error("A1_HOST_DB_PRIVILEGES");
}
