import {neon} from "@neondatabase/serverless";
import type {NeonLeaseSql} from "./neon-fenced-lease-provider";

export const a1ControllerRole="mb03_a1_controller";
export const a1Endpoint="ep-crimson-hall-arwa9ba2";
export const a1Branch="br-blue-thunder-arwow6zx";
export function validateForwardDbTarget(raw:string) {
    const url=new URL(raw);
    if (url.protocol!=="postgresql:" || !url.password || url.username!==a1ControllerRole ||
        url.pathname!=="/mb03_rehearsal_clean" || url.hash || (url.port && url.port!=="5432") ||
        !/^ep-crimson-hall-arwa9ba2(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/.test(url.hostname) ||
        [...url.searchParams].some(([k,v])=>!["sslmode","channel_binding"].includes(k) ||
            v!=="require" || url.searchParams.getAll(k).length!==1)) throw Error("A1_FORWARD_DB_TARGET");
}

export async function verifyForwardDb(db:NeonLeaseSql) {
    const result=await db.query(`SELECT current_user::text=$1 AND session_user::text=$1
      AND current_setting('neon.branch_id',true)=$2 AND current_setting('neon.endpoint_id',true)=$3
      AND current_database()='mb03_rehearsal_clean'
      AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
      AND NOT has_database_privilege('pbos_mb03_staging_executor',current_database(),'CONNECT')
      AND NOT has_schema_privilege('pbos_runner','USAGE,CREATE')
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='pbos_runner' AND c.relname='canonical_state')
      AND NOT EXISTS (SELECT FROM pg_roles r WHERE pg_has_role(current_user,r.oid,'MEMBER')
          AND (r.rolname<>current_user OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR
               r.rolbypassrls OR r.rolreplication)) AS ok`,[a1ControllerRole,a1Branch,a1Endpoint]);
    if (result.rows.length!==1 || result.rows[0].ok!==true) throw Error("A1_FORWARD_DB_IDENTITY");
}
export async function forwardAdmissionDb(raw:string):Promise<NeonLeaseSql> {
    validateForwardDbTarget(raw);
    const sql=neon(raw,{fullResults:true});
    const db: NeonLeaseSql={
        async query<T extends Record<string,unknown>>(query:string,params:readonly unknown[]) {
            const result=await sql.query(query,[...params],{fetchOptions:{signal:AbortSignal.timeout(4000),redirect:"error"}});
            return {rows:result.rows as T[]};
        }
    };
    await verifyForwardDb(db);
    return db;
}
