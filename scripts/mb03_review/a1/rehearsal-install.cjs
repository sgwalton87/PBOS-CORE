// Render only. Install separately from the live, single-use forward reservation.
// Keep the three reviewed SQL inputs byte-for-byte intact.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const {join} = require("node:path");
const ids = require("../../../pbos/genesis-state/a1-rehearsals.json");
const {roles,role} = require("./forward-install.cjs");
const schema = "mb03_a1_rehearsal";
const read = file => readFileSync(join(__dirname,file),"utf8");
const pins = [
    ["reservation.sql","ff4e1121c739de52f3d3c42f6411bbc027cb066f"],
    ["mutations.sql","0bc6d31f826f2c5a75be057b7af6fc5f31575b63"],
    ["retrospective.sql","abc214fc36da8e304a48361517a738b2745be560"]
];
function render(){
    assert.equal(ids.ack,"1de355a4-a25a-44bd-8086-ba546b5613b0");
    assert.equal(ids.full,"c8d7be86-2e92-4bc3-9497-84f4a8c5ddec");
    const pair="('"+ids.ack+"'::uuid,'"+ids.full+"'::uuid)";
    const sql=pins.map(([file,pin])=>{
        const s=read(file);
        assert.equal(createHash("sha1").update("blob "+Buffer.byteLength(s)+"\0").update(s).digest("hex"),pin);
        return s.replace(/^(BEGIN|COMMIT);$/gm,"");
    }).join("\n").replaceAll(/\bmb03_a1\b/g,schema)
        .replace("p_attempt IS DISTINCT FROM '"+ids.ack+"'::uuid","p_attempt IS NULL OR p_attempt NOT IN "+pair)
        .replace(/\b((?:a\.)?attempt|p_attempt)\s*=\s*'1de355a4-a25a-44bd-8086-ba546b5613b0'(?:::uuid)?/g,"$1 IN "+pair);
    assert.equal(sql.split(pair).length,6);
    const grants = Object.fromEntries(Object.entries(roles).map(([actor,fns])=>
        [actor,fns.filter(name=>name!=="forward_fence")]));
    const actors=Object.keys(grants);
    const dbRole = actor => actor==="controller"?"pbos_mb03_rehearsal_executor":schema+"_"+actor;
    const owner=dbRole("owner");
    const preflight=read("forward-preflight.sql")
        .replace("OR to_regnamespace('mb03_a1') IS NOT NULL",
            "OR to_regnamespace('mb03_a1') IS NULL OR to_regnamespace('"+schema+"') IS NOT NULL"+
            " OR EXISTS (SELECT FROM mb03_a1.admission) OR EXISTS (SELECT FROM mb03_a1.issuance_guard)"+
            " OR EXISTS (SELECT FROM pbos_runner.mission_approval_nonce WHERE nonce IN "+pair+")"+
            " OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='pbos_mb03_rehearsal_executor' AND NOT rolcanlogin)");
    assert(preflight.includes("OR EXISTS (SELECT FROM mb03_a1.admission)"));
    const lines=[preflight,
        "DO $scope$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname='pbos_mb03_rehearsal_executor' "+
            "AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR "+
            "EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid))) "+
            "THEN RAISE EXCEPTION 'A1_REHEARSAL_EXECUTOR_PRIVILEGES'; END IF; END $scope$;",
        ...["owner",...actors.filter(a=>a!=="controller")].map(a=>"CREATE ROLE "+dbRole(a)+" NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;"),
        "GRANT "+owner+" TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;",
        "GRANT CREATE ON DATABASE mb03_rehearsal_clean TO "+owner+";",
        "GRANT USAGE ON SCHEMA pbos_runner TO "+owner+";",
        "GRANT SELECT(nonce,mission_id,repository,approval_expires_at,consumed_at) ON pbos_runner.mission_approval_nonce TO "+owner+";",
        "GRANT SELECT(resource,owner_id,fencing_token,expires_at) ON pbos_runner.execution_lease TO "+owner+";",
        "SET LOCAL ROLE "+owner+";",sql,
        ...["manifest","package_sha","writer_ref","sandbox_ref"].map(col=>
            "CREATE UNIQUE INDEX one_"+col+" ON "+schema+".admission ("+col+");"),
        "RESET ROLE;","REVOKE CREATE ON DATABASE mb03_rehearsal_clean FROM "+owner+";",
        ...actors.filter(a=>a!=="controller").map(a=>"GRANT CONNECT ON DATABASE mb03_rehearsal_clean TO "+dbRole(a)+";"),
        "SET LOCAL ROLE "+owner+";",
        ...actors.map(a=>"GRANT USAGE ON SCHEMA "+schema+" TO "+dbRole(a)+";\nGRANT EXECUTE ON FUNCTION "+
            grants[a].map(n=>schema+"."+n).join(",")+" TO "+dbRole(a)+";"),
        "GRANT INSERT(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref) ON "+schema+".admission TO "+dbRole("issuer")+";",
        "RESET ROLE;", "REVOKE "+owner+" FROM CURRENT_USER;",
        "DO $check$ BEGIN",
        "IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='"+schema+"'::regnamespace AND "+
            "(NOT prosecdef OR proowner<>'"+owner+"'::regrole OR proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] "+
            "OR EXISTS(SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) WHERE grantee=0))) "+
            "THEN RAISE EXCEPTION 'A1_REHEARSAL_FUNCTION'; END IF;",
        ...actors.map(a=>"IF has_schema_privilege('"+dbRole(a)+"','mb03_a1','USAGE,CREATE') OR "+
            "has_schema_privilege('"+role(a)+"','"+schema+"','USAGE,CREATE') OR "+
            "has_schema_privilege('"+dbRole(a)+"','"+schema+"','CREATE') OR "+
            "(SELECT array_agg(proname::text ORDER BY proname::text COLLATE \"C\") FROM pg_proc WHERE pronamespace='"+schema+
            "'::regnamespace AND has_function_privilege('"+dbRole(a)+"',oid,'EXECUTE')) IS DISTINCT FROM ARRAY['"+
            grants[a].sort().join("','")+"']::text[] THEN RAISE EXCEPTION 'A1_REHEARSAL_ACL_"+a+"'; END IF;"),
        "IF EXISTS (SELECT FROM pg_class c CROSS JOIN pg_roles r WHERE c.relnamespace='"+schema+"'::regnamespace "+
            "AND c.relkind='r' AND r.rolname IN ('"+actors.map(dbRole).join("','")+"') AND "+
            "(has_any_column_privilege(r.oid,c.oid,'SELECT,UPDATE,REFERENCES') OR "+
            "has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER') OR "+
            "EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND "+
            "has_column_privilege(r.oid,c.oid,a.attnum,'INSERT') IS DISTINCT FROM (r.rolname='"+dbRole("issuer")+"' "+
            "AND c.relname='admission' AND a.attname IN ('attempt','manifest','package_sha','policy_sha','release_digest',"+
            "'job_generation','valid_from','expires','writer_ref','sandbox_ref'))))) "+
            "THEN RAISE EXCEPTION 'A1_REHEARSAL_TABLE_ACL'; END IF;",
        "END $check$;","COMMIT;"];
    return lines.join("\n");
}
module.exports={render};
if(require.main===module)process.stdout.write(render());
