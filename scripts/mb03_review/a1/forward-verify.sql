DO $verify$
DECLARE actor record;
BEGIN
    IF current_database()<>'mb03_rehearsal_clean'
        OR current_setting('neon.branch_id',true) IS DISTINCT FROM 'br-blue-thunder-arwow6zx'
        OR current_setting('neon.endpoint_id',true) IS DISTINCT FROM 'ep-crimson-hall-arwa9ba2'
        OR to_regclass('pbos_runner.canonical_state') IS NOT NULL
        OR has_database_privilege('pbos_mb03_staging_executor',current_database(),'CONNECT')
        OR (SELECT nspowner FROM pg_namespace WHERE nspname='mb03_a1') IS DISTINCT FROM 'mb03_a1_owner'::regrole
        OR EXISTS (SELECT FROM pg_class WHERE relnamespace='mb03_a1'::regnamespace AND relowner<>'mb03_a1_owner'::regrole)
        OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='mb03_a1'::regnamespace AND
            (NOT prosecdef OR proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
            OR proowner<>CASE WHEN proname='forward_fence' THEN 'mb03_a1_fence'::regrole ELSE 'mb03_a1_owner'::regrole END
            OR EXISTS(SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) WHERE grantee=0)))
        OR EXISTS (SELECT FROM mb03_a1.admission) OR EXISTS (SELECT FROM mb03_a1.issuance_guard)
        OR EXISTS (SELECT FROM mb03_a1.evidence) OR EXISTS (SELECT FROM mb03_a1.mutation)
    THEN RAISE EXCEPTION 'A1_FORWARD_CATALOG'; END IF;
    FOR actor IN SELECT * FROM (VALUES /* role matrix */) AS a(name,allowed) LOOP
        IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=actor.name AND NOT
            (rolsuper OR rolcanlogin OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolinherit))
            OR EXISTS(SELECT FROM pg_auth_members WHERE member=actor.name::regrole OR (roleid=actor.name::regrole AND NOT (member='pbos_runner_owner'::regrole AND admin_option AND NOT inherit_option AND NOT set_option)))
            OR NOT has_schema_privilege(actor.name,'mb03_a1','USAGE')
            OR has_schema_privilege(actor.name,'mb03_a1','CREATE')
            OR has_schema_privilege(actor.name,'pbos_runner','USAGE,CREATE')
            OR NOT has_database_privilege(actor.name,current_database(),'CONNECT')
            OR has_database_privilege(actor.name,current_database(),'CREATE,TEMP')
            OR EXISTS (SELECT FROM pg_class c WHERE c.relnamespace IN ('mb03_a1'::regnamespace,'pbos_runner'::regnamespace)
                AND c.relkind IN ('r','p','v','m') AND (has_table_privilege(actor.name,c.oid,'DELETE,TRUNCATE,TRIGGER')
                OR has_any_column_privilege(actor.name,c.oid,'SELECT,UPDATE,REFERENCES')
                OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                  AND has_column_privilege(actor.name,c.oid,a.attnum,'INSERT') IS DISTINCT FROM
                  (actor.name='mb03_a1_issuer' AND c.oid='mb03_a1.admission'::regclass AND a.attname IN
                  ('attempt','manifest','package_sha','policy_sha','release_digest','job_generation','valid_from','expires','writer_ref','sandbox_ref')))))
            OR (SELECT array_agg(p.proname::text ORDER BY p.proname::text) FROM pg_proc p WHERE
                p.pronamespace='mb03_a1'::regnamespace AND has_function_privilege(actor.name,p.oid,'EXECUTE'))
                IS DISTINCT FROM ARRAY(SELECT unnest(actor.allowed) ORDER BY 1)
            OR EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='mb03_a1'::regnamespace
                AND has_function_privilege(actor.name,p.oid,'EXECUTE WITH GRANT OPTION'))
        THEN RAISE EXCEPTION 'A1_FORWARD_ACL %',actor.name; END IF;
    END LOOP;
    IF EXISTS(SELECT FROM pg_roles WHERE rolname IN ('mb03_a1_owner','mb03_a1_fence') AND
          (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication
            OR has_database_privilege(oid,current_database(),'CREATE')
            OR EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid OR (roleid=pg_roles.oid AND NOT (member='pbos_runner_owner'::regrole AND admin_option AND NOT inherit_option AND NOT set_option)))))
       OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('pbos_mb03_staging_executor','pbos_mb03_rehearsal_executor')
          AND has_schema_privilege(oid,'mb03_a1','USAGE,CREATE'))
    THEN RAISE EXCEPTION 'A1_FORWARD_OWNER'; END IF;
END $verify$;
