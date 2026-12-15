-- Review source. Install after reservation.sql and mutations.sql under their
-- NOLOGIN owner. The independent reader has no operational entry capability.
BEGIN;
CREATE FUNCTION mb03_a1.review_admission(p_manifest text)
RETURNS TABLE(attempt uuid, manifest text, package_sha text, policy_sha text, release_digest text,
    job_generation text, writer_ref text, sandbox_ref text, valid_from timestamptz, expires timestamptz,
    reserved_at timestamptz, sending_at timestamptz, operation text, execution text,
    execution_uid uuid, execution_created_at timestamptz, bound_at timestamptz, started_at timestamptz,
    revoked_at timestamptz, evidence_digest text, consumed_at timestamptz, nonce_matches boolean,
    lease_active boolean, collected_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT a.attempt,a.manifest,a.package_sha,a.policy_sha,a.release_digest,a.job_generation::text,
        a.writer_ref,a.sandbox_ref,a.valid_from,a.expires,a.reserved_at,a.sending_at,a.operation,
        a.execution,a.execution_uid,a.execution_created_at,a.bound_at,a.started_at,a.revoked_at,
        e.digest,n.consumed_at,
        coalesce(n.mission_id='MB03-MISSION-001' AND n.repository='sgwalton87/playbook-platform'
            AND n.consumed_at >= a.started_at AND n.consumed_at < a.expires
            AND n.approval_expires_at > n.consumed_at,false),
        EXISTS (SELECT FROM pbos_runner.execution_lease l WHERE l.resource=
            'pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:'||a.attempt::text
            AND l.expires_at>statement_timestamp()),
        statement_timestamp()
    FROM mb03_a1.admission a
    LEFT JOIN mb03_a1.evidence e USING(attempt)
    LEFT JOIN pbos_runner.mission_approval_nonce n ON n.nonce=a.attempt
    WHERE a.manifest=p_manifest AND a.attempt='1de355a4-a25a-44bd-8086-ba546b5613b0'::uuid
$$;
REVOKE ALL ON FUNCTION mb03_a1.review_admission(text) FROM PUBLIC;
COMMIT;
