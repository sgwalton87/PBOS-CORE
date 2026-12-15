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
    policy_sha text NOT NULL CHECK (policy_sha ~ '^[a-f0-9]{64}$' AND policy_sha <> repeat('0',64)),
    release_digest text NOT NULL CHECK (release_digest ~ '^sha256:[a-f0-9]{64}$'
        AND release_digest <> 'sha256:' || repeat('0',64)),
    writer_ref text NOT NULL CHECK (writer_ref ~ '^projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/[1-9][0-9]*$'),
    sandbox_ref text NOT NULL CHECK (sandbox_ref ~ '^projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/[1-9][0-9]*$'),
    job_generation bigint NOT NULL CHECK (job_generation > 0),
    valid_from timestamptz NOT NULL CHECK (isfinite(valid_from)),
    expires timestamptz NOT NULL CHECK (expires > valid_from AND expires <= valid_from + interval '900 seconds'),
    observer_ready_at timestamptz,
    publisher_ready_at timestamptz,
    reservation uuid UNIQUE,
    reserved_at timestamptz,
    sending_at timestamptz,
    CHECK (sending_at IS NULL OR (reserved_at IS NOT NULL AND reserved_at <= sending_at AND sending_at < expires)),
    operation text UNIQUE CHECK (operation ~ '^projects/(pbos-genesis-staging|211508256780)/locations/us-west1/operations/[a-zA-Z0-9_-]+$'),
    CHECK (operation IS NULL OR sending_at IS NOT NULL),
    execution text UNIQUE CHECK (length(execution) <= 63 AND execution ~ '^pbos-mb03-playbook-rehearsal-[a-z0-9]+$'),
    execution_uid uuid UNIQUE CHECK (substring(execution_uid::text,15,1)='4' AND substring(execution_uid::text,20,1) IN ('8','9','a','b')),
    CHECK ((execution_uid IS NULL) = (execution IS NULL)),
    execution_created_at timestamptz,
    CHECK ((execution IS NULL) = (execution_created_at IS NULL)),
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

-- Serialize admission and withdrawal on the same attempt even before an admission
-- exists. A withdrawal survives rollback of a subsequent attempted issuance.
CREATE TABLE mb03_a1.issuance_guard (
    attempt uuid PRIMARY KEY CHECK (attempt='1de355a4-a25a-44bd-8086-ba546b5613b0'),
    withdrawn boolean NOT NULL
);
REVOKE ALL ON mb03_a1.issuance_guard FROM PUBLIC;

CREATE FUNCTION mb03_a1.prevent_withdrawn_admission()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE stopped boolean;
BEGIN
    INSERT INTO mb03_a1.issuance_guard AS g VALUES (NEW.attempt,false)
      ON CONFLICT (attempt) DO UPDATE SET withdrawn=g.withdrawn
      RETURNING withdrawn INTO STRICT stopped;
    IF stopped THEN RAISE EXCEPTION 'A1 admission withdrawn' USING ERRCODE='P0001'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER prevent_withdrawn_admission BEFORE INSERT ON mb03_a1.admission
FOR EACH ROW EXECUTE FUNCTION mb03_a1.prevent_withdrawn_admission();

-- Expose only the boolean pre-sign decision to the issuer. A later race still
-- encounters the locked withdrawal guard and the unique attempt on INSERT.
CREATE FUNCTION mb03_a1.issuer_available(p_attempt uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT p_attempt='1de355a4-a25a-44bd-8086-ba546b5613b0'::uuid
      AND NOT EXISTS (SELECT FROM mb03_a1.issuance_guard WHERE attempt=p_attempt AND withdrawn)
      AND NOT EXISTS (SELECT FROM mb03_a1.admission WHERE attempt=p_attempt)
      AND NOT EXISTS (SELECT FROM pbos_runner.mission_approval_nonce WHERE nonce=p_attempt)
      AND NOT EXISTS (SELECT FROM pbos_runner.execution_lease WHERE
        resource='pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:'||p_attempt::text
        AND expires_at>clock_timestamp())
$$;

-- Each host receives ONLY its own heartbeat capability. These are liveness signals,
-- never substitutes for the independent issuer decision. They may start before
-- reservation and before an execution name exists.
CREATE FUNCTION mb03_a1.observer_ready(p_manifest text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH alive AS (UPDATE mb03_a1.admission a SET observer_ready_at=clock_timestamp()
      WHERE a.manifest=p_manifest AND a.revoked_at IS NULL AND a.sending_at IS NULL
        AND clock_timestamp()>=a.valid_from AND clock_timestamp()<a.expires RETURNING 1)
    SELECT EXISTS(SELECT FROM alive)
$$;
CREATE FUNCTION mb03_a1.publisher_ready(p_manifest text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH alive AS (UPDATE mb03_a1.admission a SET publisher_ready_at=clock_timestamp()
      WHERE a.manifest=p_manifest AND a.revoked_at IS NULL AND a.sending_at IS NULL
        AND clock_timestamp()>=a.valid_from AND clock_timestamp()<a.expires RETURNING 1)
    SELECT EXISTS(SELECT FROM alive)
$$;

CREATE FUNCTION mb03_a1.host_current(p_attempt uuid,p_manifest text,p_image text,p_generation bigint,
    p_start timestamptz,p_end timestamptz)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS(SELECT FROM mb03_a1.admission a WHERE a.attempt=p_attempt AND a.manifest=p_manifest
      AND a.release_digest=p_image AND a.job_generation=p_generation AND a.valid_from=p_start AND a.expires=p_end
      AND a.revoked_at IS NULL AND clock_timestamp()>=a.valid_from AND clock_timestamp()<a.expires)
$$;

-- Read only the actual response reference on the admitted attempt. No discovery
-- by latest execution and no new reserve/send when an acknowledgement is absent.
CREATE FUNCTION mb03_a1.observation_target(p_attempt uuid,p_manifest text)
RETURNS TABLE(reservation uuid, operation text, bound_name text, bound_uid uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT a.reservation,a.operation,a.execution,a.execution_uid FROM mb03_a1.admission a
      WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.revoked_at IS NULL
        AND clock_timestamp()>=a.valid_from AND clock_timestamp()<a.expires
$$;

-- A committed reservation is spent even on a lost dispatch response. Never
-- return a previous reservation on conflict. The original ledger consumes
-- the approval nonce at worker admission, exactly as before.
CREATE FUNCTION mb03_a1.reserve(p_attempt uuid, p_manifest text, p_image text, p_generation bigint)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    UPDATE mb03_a1.admission a SET reservation=gen_random_uuid(), reserved_at=clock_timestamp()
    WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.release_digest=p_image
      AND a.job_generation=p_generation AND a.reservation IS NULL AND a.revoked_at IS NULL
      AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
      AND a.observer_ready_at > clock_timestamp() - interval '15 seconds'
      AND a.publisher_ready_at > clock_timestamp() - interval '15 seconds'
      AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
    RETURNING a.reservation
$$;

-- Last database check after external authorization and before the single RPC.
CREATE FUNCTION mb03_a1.begin_launch(p_reservation uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH sending AS (UPDATE mb03_a1.admission a SET sending_at=clock_timestamp()
        WHERE a.reservation=p_reservation AND a.sending_at IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp()>=a.reserved_at AND clock_timestamp()<a.expires
          AND a.observer_ready_at > clock_timestamp() - interval '15 seconds'
          AND a.publisher_ready_at > clock_timestamp() - interval '15 seconds'
          AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
        RETURNING 1)
    SELECT EXISTS(SELECT FROM sending)
$$;

-- Attach the single original launch response. Never recover by job recency.
CREATE FUNCTION mb03_a1.attach_operation(p_reservation uuid,p_operation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH attached AS (UPDATE mb03_a1.admission a SET operation=p_operation
      WHERE a.reservation=p_reservation AND a.operation IS NULL AND a.sending_at IS NOT NULL AND p_operation IS NOT NULL
        -- A received reference records an already-spent RPC; revocation or expiry
        -- must block binding but must never erase this forensic link.
      RETURNING 1)
    SELECT EXISTS(SELECT FROM attached)
$$;

-- Only an independent provider observer can bind. Require the full resource
-- path from the original launch operation, never a "latest execution" lookup.
CREATE FUNCTION mb03_a1.bind_execution(p_reservation uuid, p_operation text, p_manifest text, p_resource text,
    p_image text, p_generation bigint, p_uid uuid,p_created timestamptz)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH bound AS (
        UPDATE mb03_a1.admission a SET execution=split_part(p_resource,'/',8),execution_uid=p_uid,
            execution_created_at=p_created,bound_at=clock_timestamp()
        WHERE a.reservation=p_reservation AND a.operation=p_operation AND a.manifest=p_manifest AND a.release_digest=p_image
          AND a.job_generation=p_generation AND a.execution IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
          AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
          AND p_created>=a.sending_at AND p_created<=clock_timestamp() AND p_uid IS NOT NULL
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

-- Resolve numbered secret addresses only after the provider-bound controller has entered.
-- Secret payloads are never sent to Postgres or carried in the release template.
CREATE FUNCTION mb03_a1.runtime_credentials(p_entry uuid,p_manifest text)
RETURNS TABLE(writer_ref text,sandbox_ref text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT a.writer_ref,a.sandbox_ref FROM mb03_a1.admission a WHERE a.entry_id=p_entry AND a.manifest=p_manifest
      AND a.revoked_at IS NULL AND clock_timestamp()>=a.started_at AND clock_timestamp()<a.expires
$$;

CREATE FUNCTION mb03_a1.revoke_attempt(p_attempt uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF p_attempt IS DISTINCT FROM '1de355a4-a25a-44bd-8086-ba546b5613b0'::uuid THEN RETURN false; END IF;
    INSERT INTO mb03_a1.issuance_guard VALUES (p_attempt,true)
      ON CONFLICT (attempt) DO UPDATE SET withdrawn=true;
    UPDATE mb03_a1.admission SET revoked_at=clock_timestamp() WHERE attempt=p_attempt AND revoked_at IS NULL;
    RETURN true;
END $$;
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
    provider_record text CHECK (provider_record IS NULL OR (sending_at IS NOT NULL AND octet_length(provider_record) BETWEEN 1 AND 65536)),
    receipt text CHECK (receipt IS NULL OR (claim IS NOT NULL AND sending_at IS NOT NULL AND octet_length(receipt) BETWEEN 1 AND 4096))
);
REVOKE ALL ON TABLE mb03_a1.evidence FROM PUBLIC;

CREATE FUNCTION mb03_a1.live_worker(p_attempt uuid,p_owner uuid,p_fence bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT FROM pbos_runner.execution_lease l
        WHERE l.resource='pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:' || p_attempt::text
          AND l.owner_id=p_owner AND l.fencing_token=p_fence AND l.expires_at>clock_timestamp())
        AND EXISTS (SELECT FROM pbos_runner.mission_approval_nonce n
            JOIN mb03_a1.admission a ON a.attempt=n.nonce
            WHERE n.nonce=p_attempt AND a.started_at IS NOT NULL
            AND n.mission_id='MB03-MISSION-001' AND n.repository='sgwalton87/playbook-platform'
            AND n.consumed_at>=a.started_at AND n.consumed_at<=clock_timestamp()
            AND n.approval_expires_at>clock_timestamp())
$$;

-- The controller may ask about its own admitted execution without gaining
-- direct read privileges on the nonce payload or the admission tables.
CREATE FUNCTION mb03_a1.worker_current(p_attempt uuid,p_manifest text,p_package text,p_execution text,p_entry uuid,p_owner uuid,p_fence bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT mb03_a1.entry_current(p_attempt,p_manifest,p_package,p_execution,p_entry)
        AND mb03_a1.live_worker(p_attempt,p_owner,p_fence)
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

-- All publisher inputs except the runtime-created execution and candidate come
-- from the reviewed mounted policy/package. No caller may choose an execution.
CREATE FUNCTION mb03_a1.publisher_context(p_manifest text,p_package text,p_policy text)
RETURNS TABLE(execution text,started_ms bigint,cutoff_ms bigint,sent boolean,candidate boolean,claimed boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT a.execution,floor(extract(epoch from a.started_at)*1000)::bigint,
        floor(extract(epoch from a.expires)*1000)::bigint,a.sending_at IS NOT NULL,
        e.attempt IS NOT NULL,e.claim IS NOT NULL
    FROM mb03_a1.admission a LEFT JOIN mb03_a1.evidence e USING (attempt)
    WHERE a.manifest=p_manifest AND a.package_sha=p_package AND a.policy_sha=p_policy
      AND a.revoked_at IS NULL AND clock_timestamp()>=a.valid_from AND clock_timestamp()<a.expires
      AND (e.attempt IS NULL OR mb03_a1.live_worker(e.attempt,e.owner_id,e.fence))
$$;

-- The independent evidence reader obtains this record through separately
-- reviewed read-only access. The host gets only its digest and no replacement API.
CREATE FUNCTION mb03_a1.archive_response(p_ticket uuid,p_digest text,p_record text)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    UPDATE mb03_a1.evidence e SET provider_record=p_record
      WHERE e.claim=p_ticket AND e.digest=p_digest AND e.sending_at IS NOT NULL
        AND e.provider_record IS NULL AND e.receipt IS NULL
        -- A response may arrive after withdrawal. Archive only the first
        -- observation of a previously sent operation. This grants no right
        -- to upload, sign a receipt or perform any new provider action.
        AND p_record IS NOT NULL
      RETURNING encode(sha256(convert_to(e.provider_record,'UTF8')),'hex')
$$;

CREATE FUNCTION mb03_a1.complete_bytes(p_ticket uuid,p_digest text,p_receipt text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH saved AS (UPDATE mb03_a1.evidence e SET receipt=p_receipt
      WHERE e.claim=p_ticket AND e.digest=p_digest AND e.receipt IS NULL AND e.sending_at IS NOT NULL AND p_receipt IS NOT NULL
        AND e.provider_record IS NOT NULL
        AND p_receipt::jsonb->>'reference'=encode(sha256(convert_to(e.provider_record,'UTF8')),'hex')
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

-- Independent retrospective reader only. Read after expiry or withdrawal:
-- this exposes neither the entry capability nor the single-use upload ticket.
CREATE FUNCTION mb03_a1.review_evidence(p_manifest text,p_digest text)
RETURNS TABLE(attempt uuid,operation text,execution text,execution_uid uuid,package_sha text,
    policy_sha text,submitted timestamptz,sending_at timestamptz,revoked_at timestamptz,
    frozen_body text,provider_record text,receipt text,manifest text,digest text,writer_ref text,
    sandbox_ref text,valid_from timestamptz,expires timestamptz,started_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT a.attempt,a.operation,a.execution,a.execution_uid,a.package_sha,a.policy_sha,
        e.submitted,e.sending_at,a.revoked_at,e.body,e.provider_record,e.receipt,
        a.manifest,e.digest,a.writer_ref,a.sandbox_ref,a.valid_from,a.expires,a.started_at
    FROM mb03_a1.admission a JOIN mb03_a1.evidence e USING(attempt)
    WHERE a.manifest=p_manifest AND e.digest=p_digest
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mb03_a1 FROM PUBLIC;
COMMIT;
