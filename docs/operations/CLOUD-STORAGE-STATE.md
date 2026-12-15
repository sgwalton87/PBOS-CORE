# Cloud Run integration state

Cloud Storage is opt-in through PBOS_INTEGRATION_STATE_PATH using a path such as `gs://example-private-bucket/integration.json`. Local file paths retain their existing behavior.

Before activation, prepare an authorized private snapshot for exactly one organization using the current integration schema. Preserve all collections including replay nonces, revocations and idempotency records. Never seed an empty replacement for existing state. Startup checks the snapshot before listening. Connector certification, secret provision and signed identity verification remain separate prerequisites.

Use a dedicated runtime identity with read and replacement rights restricted to the state object. Begin with concurrency one. Each changed snapshot is written conditionally against its original generation before returning success. On a conflict or unavailable storage, reconcile the latest state before retrying. For rollback, revert the service revision while preserving the latest compatible state. Never blindly restore an earlier nonce or revocation history.

Storage operations, retained versions and builds may incur charges. Check retention and costs before enabling. Local tests use mocked Google endpoints and do not certify production access.
