-- Permanent single admission, even if another nonce or issuer is presented.
-- None of the three existing executions can bind the new slot.
ALTER TABLE mb03_a1.admission ADD CONSTRAINT forward_fresh_execution CHECK
    (execution NOT IN ('pbos-mb03-playbook-codex-zsbv5','pbos-mb03-playbook-codex-wq4cl','pbos-mb03-playbook-codex-gj87g'));
CREATE UNIQUE INDEX forward_once ON mb03_a1.admission ((true));
CREATE UNIQUE INDEX forward_withdrawal ON mb03_a1.issuance_guard ((true));

-- One local fence, subordinate to the original mission fence. Different
-- databases can issue different tokens. The signed nonce must be consumed
-- in the mission ledger first. No historical row is imported or reset.
ALTER TABLE mb03_a1.admission ADD COLUMN local_owner uuid, ADD COLUMN local_token bigint;
-- Fence function
CREATE FUNCTION mb03_a1.forward_fence(p_entry uuid,p_action text,p_owner uuid,p_token bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
    a mb03_a1.admission%ROWTYPE;
    resource_key CONSTANT text := 'pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001';
    t bigint;
BEGIN
    SELECT * INTO a FROM mb03_a1.admission WHERE entry_id=p_entry FOR UPDATE;
    IF NOT FOUND OR p_owner IS NULL OR a.started_at IS NULL THEN RETURN NULL; END IF;
    IF p_action='release' AND a.local_owner=p_owner AND a.local_token=p_token THEN
        IF pbos_runner.release_execution_lease(resource_key,p_owner,p_token) THEN RETURN p_token; END IF;
        RETURN NULL;
    END IF;
    IF a.revoked_at IS NOT NULL OR clock_timestamp()<a.started_at
        OR clock_timestamp()>=a.expires THEN RETURN NULL; END IF;
    IF p_action='acquire' AND p_token IS NULL AND a.local_owner IS NULL THEN
        SELECT token INTO t FROM pbos_runner.acquire_execution_lease(resource_key,p_owner,25) WHERE acquired;
        IF t IS NULL OR t<1 THEN RETURN NULL; END IF;
        UPDATE mb03_a1.admission SET local_owner=p_owner,local_token=t WHERE entry_id=p_entry;
        RETURN t;
    END IF;
    IF p_owner IS DISTINCT FROM a.local_owner OR p_token IS DISTINCT FROM a.local_token OR p_token IS NULL
       OR NOT EXISTS(SELECT FROM pbos_runner.execution_lease l WHERE l.resource=resource_key AND l.owner_id=p_owner
            AND l.fencing_token=p_token AND l.expires_at>clock_timestamp()) THEN RETURN NULL; END IF;
    IF p_action='renew' THEN
        IF pbos_runner.renew_execution_lease(resource_key,p_owner,p_token,25) THEN RETURN p_token; END IF;
    ELSIF p_action='check' THEN RETURN p_token;
    ELSIF p_action='consume' THEN
        IF pbos_runner.consume_mission_approval_nonce(a.attempt,'MB03-MISSION-001',
            'sgwalton87/playbook-platform',a.expires) THEN RETURN p_token; END IF;
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION mb03_a1.forward_fence(uuid,text,uuid,bigint) FROM PUBLIC;
