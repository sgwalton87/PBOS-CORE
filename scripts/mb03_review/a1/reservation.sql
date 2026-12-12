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
    release_digest text NOT NULL CHECK (release_digest ~ '^sha256:[a-f0-9]{64}$'
        AND release_digest <> 'sha256:' || repeat('0',64)),
    job_generation bigint NOT NULL CHECK (job_generation > 0),
    valid_from timestamptz NOT NULL CHECK (isfinite(valid_from)),
    expires timestamptz NOT NULL CHECK (expires > valid_from AND expires <= valid_from + interval '900 seconds'),
    reservation uuid UNIQUE,
    reserved_at timestamptz,
    execution text UNIQUE CHECK (execution ~ '^pbos-mb03-playbook-rehearsal-[a-z0-9]{5}$'),
    bound_at timestamptz,
    started_at timestamptz,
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

-- Only an independent provider observer can bind. Require the full resource
-- path from the original launch operation, never a "latest execution" lookup.
CREATE FUNCTION mb03_a1.bind_execution(p_reservation uuid, p_manifest text, p_resource text,
    p_image text, p_generation bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH bound AS (
        UPDATE mb03_a1.admission a SET execution=split_part(p_resource,'/',8),bound_at=clock_timestamp()
        WHERE a.reservation=p_reservation AND a.manifest=p_manifest AND a.release_digest=p_image
          AND a.job_generation=p_generation AND a.execution IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
          AND p_resource ~ '^projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-[a-z0-9]{5}$'
        RETURNING 1
    ) SELECT EXISTS(SELECT FROM bound)
$$;

-- One controller entry only. A true result still requires the normal signed
-- approval, nonce, journal and lease controls before any worker action.
CREATE FUNCTION mb03_a1.enter_once(p_attempt uuid, p_manifest text, p_execution text,
    p_image text, p_generation bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH entered AS (
        UPDATE mb03_a1.admission a SET started_at=clock_timestamp()
        WHERE a.attempt=p_attempt AND a.manifest=p_manifest AND a.execution=p_execution
          AND a.release_digest=p_image AND a.job_generation=p_generation
          AND a.started_at IS NULL AND a.revoked_at IS NULL
          AND clock_timestamp() >= a.valid_from AND clock_timestamp() < a.expires
          AND NOT EXISTS (SELECT 1 FROM pbos_runner.mission_approval_nonce n WHERE n.nonce=a.attempt)
        RETURNING 1
    ) SELECT EXISTS(SELECT FROM entered)
$$;

CREATE FUNCTION mb03_a1.revoke_attempt(p_attempt uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH stopped AS (
        UPDATE mb03_a1.admission SET revoked_at=clock_timestamp()
        WHERE attempt=p_attempt AND revoked_at IS NULL RETURNING 1
    ) SELECT EXISTS(SELECT FROM stopped)
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mb03_a1 FROM PUBLIC;
COMMIT;
