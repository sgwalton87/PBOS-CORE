-- Review source only. Outside migrations. No grant, approval row or dispatch.
-- Install only under an independently controlled NOLOGIN owner after release review.
BEGIN;
CREATE SCHEMA mb03_a1;
REVOKE ALL ON SCHEMA mb03_a1 FROM PUBLIC;

-- The independent issuer must verify the signed manifest and separate executive
-- dispatch decision before inserting one row. Never allow the worker to insert.
CREATE TABLE mb03_a1.admission (
    attempt uuid PRIMARY KEY CHECK (attempt = '1de355a4-a25a-44bd-8086-ba546b5613b0'),
    manifest text NOT NULL CHECK (manifest ~ '^[a-f0-9]{64}$' AND manifest <> repeat('0',64)),
    package_sha text NOT NULL CHECK (package_sha ~ '^[a-f0-9]{64}$' AND package_sha <> repeat('0',64)),
    release_digest text NOT NULL CHECK (release_digest ~ '^sha256:[a-f0-9]{64}$'
        AND release_digest <> 'sha256:' || repeat('0',64)),
    job_generation bigint NOT NULL CHECK (job_generation > 0),
    valid_from timestamptz NOT NULL CHECK (isfinite(valid_from)),
    expires timestamptz NOT NULL CHECK (expires > valid_from AND expires <= valid_from + interval '900 seconds'),
    reservation uuid UNIQUE,
    reserved_at timestamptz,
    sending_at timestamptz,
    CHECK (sending_at IS NULL OR (reserved_at IS NOT NULL AND reserved_at <= sending_at AND sending_at < expires)),
    operation text UNIQUE CHECK (operation ~ '^projects/(pbos-genesis-staging|211508256780)/locations/us-west1/operations/[a-zA-Z0-9_-]+$'),
    CHECK (operation IS NULL OR sending_at IS NOT NULL),
    execution text UNIQUE CHECK (length(execution) <= 63 AND execution ~ '^pbos-mb03-playbook-rehearsal-[a-z0-9]+$'),
    bound_at timestamptz,
    CHECK (execution IS NULL OR operation IS NOT NULL),
    entry_id uuid UNIQUE,
    started_at timestamptz,
    CHECK ((entry_id IS NULL) = (started_at IS NULL)),
    revoked_at timestamptz,
    CHECK ((reservation IS NULL) = (reserved_at IS NULL)),
    CHECK ((execution IS NULL) = (bound_at IS NULL)),
    CHECK (reserved_at IS NULL OR (valid_from <= reserved_at AND reserved_at < expires)),
    CHECK (bound_at IS NULL OR (reserved_at IS NOT NULL AND reserved_at <= bound_at AND bound_at < expires)),
    CHECK (started_at IS NULL OR (bound_at IS NOT NULL AND bound_at <= started_at AND started_at < expires))
);
REVOKE ALL ON TABLE mb03_a1.admission FROM PUBLIC;

-- A committed reservation is spent even on a lost dispatch response. Never
-- return a previous reservation on conflict. The original ledger consumes
-- the approval nonce at worker admission, exactly as before.
CREATE FUNCTION mb03_a1.reserve(p_attempt uuid, p_manifest text, p_image text, p_generation bigint)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    UPDATE mb03_a1.admission a SET reservation=gen_random_uuid(), reserved_at=clock_timestamp()
    WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.release_digest=p_image
      AND a.job_generation=p_generation AND a.reservation IS NULL AND a.revoked_at IS NULL
      AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
      AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
    RETURNING a.reservation
$$;

-- Last database check after external authorization and before the single RPC.
CREATE FUNCTION mb03_a1.begin_launch(p_reservation uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH sending AS (UPDATE mb03_a1.admission a SET sending_at=clock_timestamp()
        WHERE a.reservation=p_reservation AND a.sending_at IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp()>=a.reserved_at AND clock_timestamp()<a.expires
          AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
        RETURNING 1)
    SELECT EXISTS(SELECT FROM sending)
$$;

-- Attach the single original launch response. Never recover by job recency.
CREATE FUNCTION mb03_a1.attach_operation(p_reservation uuid,p_operation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH attached AS (UPDATE mb03_a1.admission a SET operation=p_operation
      WHERE a.reservation=p_reservation AND a.operation IS NULL AND a.sending_at IS NOT NULL AND p_operation IS NOT NULL
        AND a.revoked_at IS NULL AND clock_timestamp() >= a.reserved_at AND clock_timestamp()<a.expires
      RETURNING 1)
    SELECT EXISTS(SELECT FROM attached)
$$;

-- Only an independent provider observer can bind. Require the full resource
-- path from the original launch operation, never a "latest execution" lookup.
CREATE FUNCTION mb03_a1.bind_execution(p_reservation uuid, p_operation text, p_manifest text, p_resource text,
    p_image text, p_generation bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH bound AS (
        UPDATE mb03_a1.admission a SET execution=split_part(p_resource,'/',8),bound_at=clock_timestamp()
        WHERE a.reservation=p_reservation AND a.operation=p_operation AND a.manifest=p_manifest AND a.release_digest=p_image
          AND a.job_generation=p_generation AND a.execution IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
          AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
          AND p_resource ~ '^projects/(pbos-genesis-staging|211508256780)/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-[a-z0-9]+$'
        RETURNING 1
    ) SELECT EXISTS(SELECT FROM bound)
$$;

-- Poll only an existing, live reservation. Never poll enter_once itself.
CREATE FUNCTION mb03_a1.binding_status(p_attempt uuid, p_package text, p_execution text)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT CASE WHEN a.execution IS NULL THEN 'pending'
                WHEN a.execution=p_execution THEN a.manifest ELSE 'denied' END
    FROM mb03_a1.admission a WHERE a.attempt=p_attempt
      AND a.package_sha=p_package AND a.reservation IS NOT NULL AND a.revoked_at IS NULL
      AND a.started_at IS NULL AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
      AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
$$;

-- The observer has checked release_digest and job_generation at binding.
-- Only the controller that won entry receives the private capability.
CREATE FUNCTION mb03_a1.enter_once(p_attempt uuid, p_manifest text, p_package text, p_execution text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    UPDATE mb03_a1.admission a SET started_at=clock_timestamp(),entry_id=gen_random_uuid()
    WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.execution=p_execution
      AND a.package_sha=p_package AND a.started_at IS NULL AND a.revoked_at IS NULL
      AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
      AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
    RETURNING a.entry_id
$$;

CREATE FUNCTION mb03_a1.entry_current(p_attempt uuid, p_manifest text, p_package text,
    p_execution text, p_entry uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT FROM mb03_a1.admission a
        WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.package_sha=p_package
          AND a.execution=p_execution AND a.entry_id=p_entry AND a.revoked_at IS NULL
          AND clock_timestamp() >= a.started_at AND clock_timestamp() < a.expires)
$$;

CREATE FUNCTION mb03_a1.revoke_attempt(p_attempt uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH stopped AS (
        UPDATE mb03_a1.admission SET revoked_at=clock_timestamp()
        WHERE attempt=p_attempt AND revoked_at IS NULL RETURNING 1
    ) SELECT EXISTS(SELECT FROM stopped)
$$;
-- One fixed evidence destination per attempt. The runtime can submit candidate
-- bytes and read the result. Only a separate publisher can claim or complete.
CREATE TABLE mb03_a1.evidence (
    attempt uuid PRIMARY KEY REFERENCES mb03_a1.admission(attempt),
    owner_id uuid NOT NULL,
    fence bigint NOT NULL CHECK (fence > 0),
    body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8388608),
    digest text NOT NULL CHECK (digest = encode(sha256(convert_to(body,'UTF8')), 'hex')),
    submitted timestamptz NOT NULL DEFAULT clock_timestamp(),
    claim uuid UNIQUE,
    sending_at timestamptz CHECK (sending_at IS NULL OR (claim IS NOT NULL AND sending_at >= submitted)),
    receipt text CHECK (receipt IS NULL OR (claim IS NOT NULL AND sending_at IS NOT NULL AND octet_length(receipt) BETWEEN 1 AND 4096))
);
REVOKE ALL ON TABLE mb03_a1.evidence FROM PUBLIC;

CREATE FUNCTION mb03_a1.live_worker(p_attempt uuid,p_owner uuid,p_fence bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT FROM pbos_runner.execution_lease l
        WHERE l.resource='pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:' || p_attempt::text
          AND l.owner_id=p_owner AND l.fencing_token=p_fence AND l.expires_at>clock_timestamp())
        AND EXISTS (SELECT FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=p_attempt)
$$;

CREATE FUNCTION mb03_a1.submit_bytes(p_entry uuid,p_owner uuid,p_fence bigint,p_body text)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    INSERT INTO mb03_a1.evidence(attempt,owner_id,fence,body,digest)
    SELECT a.attempt,p_owner,p_fence,p_body,encode(sha256(convert_to(p_body,'UTF8')), 'hex')
    FROM mb03_a1.admission a WHERE a.entry_id=p_entry AND a.revoked_at IS NULL
      AND clock_timestamp() >= a.started_at AND clock_timestamp()<a.expires
      AND mb03_a1.live_worker(a.attempt,p_owner,p_fence)
    ON CONFLICT DO NOTHING RETURNING digest
$$;

CREATE FUNCTION mb03_a1.claim_bytes(p_manifest text,p_package text,p_execution text)
RETURNS TABLE(ticket uuid,body text,digest text,owner_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    UPDATE mb03_a1.evidence e SET claim=gen_random_uuid() FROM mb03_a1.admission a
    WHERE e.attempt=a.attempt AND a.manifest=p_manifest AND a.package_sha=p_package
      AND a.execution=p_execution AND a.revoked_at IS NULL AND e.claim IS NULL
      AND clock_timestamp()>=a.started_at AND clock_timestamp()<a.expires
      AND mb03_a1.live_worker(e.attempt,e.owner_id,e.fence)
    RETURNING e.claim,e.body,e.digest,e.owner_id
$$;

CREATE FUNCTION mb03_a1.claim_current(p_ticket uuid,p_digest text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT FROM mb03_a1.evidence e JOIN mb03_a1.admission a USING(attempt)
      WHERE e.claim=p_ticket AND e.digest=p_digest AND e.receipt IS NULL AND a.revoked_at IS NULL
        AND clock_timestamp()>=a.started_at AND clock_timestamp()<a.expires
        AND mb03_a1.live_worker(e.attempt,e.owner_id,e.fence))
$$;

CREATE FUNCTION mb03_a1.begin_upload(p_ticket uuid,p_digest text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH sending AS (UPDATE mb03_a1.evidence e SET sending_at=clock_timestamp()
      WHERE e.claim=p_ticket AND e.digest=p_digest AND e.sending_at IS NULL
        AND mb03_a1.claim_current(p_ticket,p_digest) RETURNING 1)
    SELECT EXISTS(SELECT FROM sending)
$$;

CREATE FUNCTION mb03_a1.complete_bytes(p_ticket uuid,p_digest text,p_receipt text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH saved AS (UPDATE mb03_a1.evidence e SET receipt=p_receipt
      WHERE e.claim=p_ticket AND e.digest=p_digest AND e.receipt IS NULL AND e.sending_at IS NOT NULL AND p_receipt IS NOT NULL
        AND mb03_a1.claim_current(p_ticket,p_digest) RETURNING 1)
    SELECT EXISTS(SELECT FROM saved)
$$;

CREATE FUNCTION mb03_a1.delivery(p_entry uuid,p_digest text)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT coalesce(e.receipt,'pending') FROM mb03_a1.evidence e JOIN mb03_a1.admission a USING(attempt)
      WHERE a.entry_id=p_entry AND e.digest=p_digest AND a.revoked_at IS NULL
        AND clock_timestamp()>=a.started_at AND clock_timestamp()<a.expires
        AND mb03_a1.live_worker(e.attempt,e.owner_id,e.fence)
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mb03_a1 FROM PUBLIC;
COMMIT;
