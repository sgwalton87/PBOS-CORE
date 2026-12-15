-- Offline schema proposal only. No grants, provisioning, approval or production migration.
BEGIN;
CREATE SCHEMA mb03_storage;
REVOKE ALL ON SCHEMA mb03_storage FROM PUBLIC;
CREATE TABLE mb03_storage.slots (
    slot uuid PRIMARY KEY,
    attempt uuid NOT NULL,
    execution text NOT NULL,
    value_sha text NOT NULL CHECK (value_sha ~ '^[a-f0-9]{64}$'),
    binding_sha text NOT NULL UNIQUE CHECK (binding_sha ~ '^[a-f0-9]{64}$'),
    body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8388608),
    proof text NOT NULL CHECK (octet_length(proof) BETWEEN 1 AND 1100000),
    approval_reference text NOT NULL CHECK (length(trim(approval_reference)) > 0),
    valid_from timestamptz NOT NULL,
    expires timestamptz NOT NULL,
    withdrawn timestamptz,
    consumed timestamptz,
    CHECK (expires > valid_from AND expires <= valid_from + interval '15 minutes'),
    UNIQUE(attempt, execution, value_sha)
);
REVOKE ALL ON TABLE mb03_storage.slots FROM PUBLIC;

CREATE FUNCTION mb03_storage.load_slot(uuid,text,text)
RETURNS TABLE(slot uuid,body text,proof text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT s.slot,s.body,s.proof FROM mb03_storage.slots s
    WHERE s.attempt=$1 AND s.execution=$2 AND s.value_sha=$3 AND s.consumed IS NULL
      AND s.withdrawn IS NULL AND clock_timestamp() >= s.valid_from AND clock_timestamp() < s.expires
$$;

CREATE FUNCTION mb03_storage.check_slot(uuid,text,boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF $3 IS TRUE THEN
        UPDATE mb03_storage.slots SET consumed=clock_timestamp()
        WHERE slot=$1 AND binding_sha=$2 AND consumed IS NULL AND withdrawn IS NULL
          AND clock_timestamp() >= valid_from AND clock_timestamp() < expires;
        RETURN FOUND;
    END IF;
    RETURN EXISTS (SELECT 1 FROM mb03_storage.slots
        WHERE slot=$1 AND binding_sha=$2 AND consumed IS NOT NULL AND withdrawn IS NULL
          AND clock_timestamp() >= valid_from AND clock_timestamp() < expires);
END
$$;
REVOKE ALL ON FUNCTION mb03_storage.load_slot(uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mb03_storage.check_slot(uuid,text,boolean) FROM PUBLIC;
COMMIT;
