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
