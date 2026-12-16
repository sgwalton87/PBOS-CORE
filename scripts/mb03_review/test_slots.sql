-- Run only against a fresh disposable database after storage-slots.sql.
BEGIN;
DO $$
DECLARE
    id uuid := gen_random_uuid();
    attempt_id uuid := gen_random_uuid();
BEGIN
    INSERT INTO mb03_storage.slots(slot,attempt,execution,value_sha,binding_sha,body,proof,
        approval_reference,valid_from,expires)
    VALUES(id,attempt_id,'fixture',repeat('a',64),repeat('b',64),'{}','{}','offline',
        clock_timestamp(),clock_timestamp()+interval '5 minutes');
    IF (SELECT count(*) FROM mb03_storage.load_slot(attempt_id,'fixture',repeat('a',64))) <> 1
        OR EXISTS (SELECT 1 FROM mb03_storage.load_slot(attempt_id,'wrong',repeat('a',64)))
        OR mb03_storage.check_slot(id,repeat('c',64),true)
        OR mb03_storage.check_slot(id,repeat('b',64),false) THEN RAISE EXCEPTION 'binding'; END IF;
    IF NOT mb03_storage.check_slot(id,repeat('b',64),true) THEN RAISE EXCEPTION 'claim'; END IF;
    IF mb03_storage.check_slot(id,repeat('b',64),true)
        OR NOT mb03_storage.check_slot(id,repeat('b',64),false)
        OR EXISTS (SELECT 1 FROM mb03_storage.load_slot(attempt_id,'fixture',repeat('a',64)))
        THEN RAISE EXCEPTION 'replay'; END IF;
    UPDATE mb03_storage.slots SET withdrawn=clock_timestamp() WHERE slot=id;
    IF mb03_storage.check_slot(id,repeat('b',64),false) THEN RAISE EXCEPTION 'withdrawal'; END IF;
    UPDATE mb03_storage.slots SET withdrawn=NULL,valid_from=now()-interval '5 minutes',expires=now() WHERE slot=id;
    IF mb03_storage.check_slot(id,repeat('b',64),false) THEN RAISE EXCEPTION 'expiry'; END IF;
END
$$;
ROLLBACK;

-- Disposable database only. Exercise grants as the actual restricted caller.
BEGIN;
CREATE ROLE fixture_owner NOLOGIN;
CREATE ROLE fixture_runtime NOLOGIN;
CREATE ROLE fixture_outsider NOLOGIN;
ALTER SCHEMA mb03_storage OWNER TO fixture_owner;
ALTER TABLE mb03_storage.slots OWNER TO fixture_owner;
ALTER FUNCTION mb03_storage.load_slot(uuid,text,text) OWNER TO fixture_owner;
ALTER FUNCTION mb03_storage.check_slot(uuid,text,boolean) OWNER TO fixture_owner;
GRANT USAGE ON SCHEMA mb03_storage TO fixture_runtime;
GRANT EXECUTE ON FUNCTION mb03_storage.load_slot(uuid,text,text),
    mb03_storage.check_slot(uuid,text,boolean) TO fixture_runtime;
DO $$
BEGIN
    IF has_schema_privilege('fixture_outsider','mb03_storage','USAGE')
       OR has_function_privilege('fixture_outsider','mb03_storage.load_slot(uuid,text,text)','EXECUTE')
       OR has_function_privilege('fixture_outsider','mb03_storage.check_slot(uuid,text,boolean)','EXECUTE')
       OR has_schema_privilege('fixture_runtime','mb03_storage','CREATE')
       OR pg_has_role('fixture_runtime','fixture_owner','MEMBER')
       OR has_table_privilege('fixture_runtime','mb03_storage.slots','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN RAISE EXCEPTION 'excess privilege'; END IF;
END $$;
SET LOCAL ROLE fixture_owner;
INSERT INTO mb03_storage.slots(slot,attempt,execution,value_sha,binding_sha,body,proof,
    approval_reference,valid_from,expires)
VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',
    'fixture',repeat('a',64),repeat('b',64),'{}','{}','offline',now(),now()+interval '5 minutes');
SET LOCAL ROLE fixture_runtime;
DO $$
DECLARE id uuid;
BEGIN
    SELECT slot INTO STRICT id FROM mb03_storage.load_slot(
        '00000000-0000-4000-8000-000000000002','fixture',repeat('a',64));
    IF NOT mb03_storage.check_slot(id,repeat('b',64),true) THEN RAISE EXCEPTION 'restricted claim'; END IF;
    IF mb03_storage.check_slot(id,repeat('b',64),true) THEN RAISE EXCEPTION 'restricted replay'; END IF;
    BEGIN
        UPDATE mb03_storage.slots SET consumed=NULL;
        RAISE EXCEPTION 'runtime reset allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
ROLLBACK;
