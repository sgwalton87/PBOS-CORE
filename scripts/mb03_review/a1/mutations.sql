-- Review source only. Install after reservation.sql under the same NOLOGIN owner.
-- Only the independent storage service may call these two functions. Neither the
-- controller nor the worker receives this role or direct storage mutation rights.
BEGIN;
CREATE TABLE mb03_a1.mutation (
    ticket uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt uuid NOT NULL REFERENCES mb03_a1.admission(attempt),
    kind text NOT NULL CHECK (kind IN ('state','journal')),
    expected text NOT NULL CHECK (expected ~ '^(0|[1-9][0-9]{0,19})$'),
    digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
    owner_id uuid NOT NULL, fence bigint NOT NULL CHECK (fence > 0),
    phase text NOT NULL CHECK (phase IN ('reserved','lock-sent','state-sent','release-sent','journal-sent','done')),
    lock_generation text, stored_generation text, wire_records jsonb NOT NULL DEFAULT '{}',
    UNIQUE (attempt,kind,expected)
);
CREATE UNIQUE INDEX mutation_unresolved ON mb03_a1.mutation(attempt) WHERE phase <> 'done';
REVOKE ALL ON mb03_a1.mutation FROM PUBLIC;

-- The service derives seed, limit and policy from the protected file whose
-- complete digest must equal the independently admitted manifest column.
CREATE FUNCTION mb03_a1.reserve_mutation(p_entry uuid,p_manifest text,p_execution text,p_owner uuid,p_fence bigint,
    p_kind text,p_expected text,p_digest text,p_seed text,p_limit integer,p_package text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a mb03_a1.admission%ROWTYPE; ticket_id uuid;
BEGIN
    SELECT * INTO a FROM mb03_a1.admission WHERE entry_id=p_entry AND execution=p_execution
      AND manifest=p_manifest AND package_sha=p_package AND revoked_at IS NULL AND clock_timestamp() >= started_at
      AND clock_timestamp()<expires FOR UPDATE;
    IF NOT FOUND OR NOT mb03_a1.live_worker(a.attempt,p_owner,p_fence)
       OR EXISTS (SELECT FROM mb03_a1.mutation m WHERE m.attempt=a.attempt AND phase <> 'done')
    THEN RETURN NULL; END IF;
    IF p_kind='state' THEN
        IF p_expected !~ '^[1-9][0-9]{0,19}$' OR p_limit IS NULL OR p_limit < 1
          OR (SELECT count(*) FROM mb03_a1.mutation WHERE attempt=a.attempt AND kind='state') >= p_limit
          OR NOT (p_expected IS NOT DISTINCT FROM p_seed OR EXISTS (
            SELECT FROM mb03_a1.mutation WHERE attempt=a.attempt AND kind='state' AND phase='done' AND stored_generation=p_expected))
        THEN RETURN NULL; END IF;
    ELSIF p_kind IS DISTINCT FROM 'journal' OR p_expected IS DISTINCT FROM '0' THEN RETURN NULL;
    END IF;
    INSERT INTO mb03_a1.mutation(attempt,kind,expected,digest,owner_id,fence,phase)
      VALUES(a.attempt,p_kind,p_expected,p_digest,p_owner,p_fence,'reserved')
      ON CONFLICT DO NOTHING RETURNING ticket INTO ticket_id;
    RETURN ticket_id;
END $$;

-- Each send gets one committed transition. A lost reply, a failed receipt or
-- revocation leaves the attempt occupied, including when a lock already exists.
CREATE FUNCTION mb03_a1.advance_mutation(p_ticket uuid,p_digest text,p_next text,p_generation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    WITH advanced AS (
      UPDATE mb03_a1.mutation m SET phase=p_next,
        lock_generation=CASE WHEN p_next='state-sent' THEN p_generation ELSE m.lock_generation END,
        stored_generation=CASE WHEN p_next='release-sent' OR (m.kind='journal' AND p_next='done')
                              THEN p_generation ELSE m.stored_generation END
      FROM mb03_a1.admission a
      WHERE m.ticket=p_ticket AND m.attempt=a.attempt AND m.digest=p_digest
        AND a.revoked_at IS NULL AND clock_timestamp()>=a.started_at AND clock_timestamp()<a.expires
        AND mb03_a1.live_worker(a.attempt,m.owner_id,m.fence)
        AND ((m.kind='state' AND (
            (m.phase='reserved' AND p_next='lock-sent' AND p_generation IS NULL)
            OR (m.phase='lock-sent' AND p_next='state-sent' AND p_generation ~ '^[1-9][0-9]{0,19}$')
            OR (m.phase='state-sent' AND p_next='release-sent' AND p_generation ~ '^[1-9][0-9]{0,19}$'
                AND p_generation<>m.expected)
            OR (m.phase='release-sent' AND p_next='done' AND p_generation=m.lock_generation)))
          OR (m.kind='journal' AND (
            (m.phase='reserved' AND p_next='journal-sent' AND p_generation IS NULL)
            OR (m.phase='journal-sent' AND p_next='done' AND p_generation ~ '^[1-9][0-9]{0,19}$'))))
      RETURNING 1)
    SELECT EXISTS(SELECT FROM advanced)
$$;
-- This narrowly limited append remains available after expiry/revocation. It
-- records an existing response once and cannot authorize another external call.
CREATE FUNCTION mb03_a1.retain_mutation_response(p_ticket uuid,p_digest text,p_phase text,p_wire text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    WITH saved AS (
        UPDATE mb03_a1.mutation m SET wire_records=m.wire_records || jsonb_build_object(
            p_phase,jsonb_build_object('collectedAt',clock_timestamp(),'original',p_wire))
        WHERE m.ticket=p_ticket AND m.digest=p_digest AND m.phase=p_phase
          AND p_phase IN ('lock-sent','state-sent','release-sent','journal-sent')
          AND octet_length(p_wire) BETWEEN 1 AND 65536 AND NOT (m.wire_records ? p_phase)
        RETURNING 1)
    SELECT EXISTS(SELECT FROM saved)
$$;
CREATE FUNCTION mb03_a1.review_mutation_responses(p_manifest text,p_execution text)
RETURNS TABLE(kind text,expected text,digest text,phase text,stored_generation text,records jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT m.kind,m.expected,m.digest,m.phase,m.stored_generation,m.wire_records
    FROM mb03_a1.admission a JOIN mb03_a1.mutation m USING(attempt)
    WHERE a.manifest=p_manifest AND a.execution=p_execution
$$;
REVOKE ALL ON FUNCTION mb03_a1.reserve_mutation(uuid,text,text,uuid,bigint,text,text,text,text,integer,text),
    mb03_a1.advance_mutation(uuid,text,text,text),mb03_a1.retain_mutation_response(uuid,text,text,text),
    mb03_a1.review_mutation_responses(text,text) FROM PUBLIC;
COMMIT;
