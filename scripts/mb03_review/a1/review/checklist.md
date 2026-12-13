# Mission 001 engineering checklist

Session start 2026-12-12 23:30 UTC. Scope is the single approved A1 design for the disposable staging target. Design acceptance is independent; implementation, release, Gate A, signature and dispatch remain distinct.

| Requirement | Status at intake | Dependency | Resolution under test | Verification | Completion condition |
|---|---|---|---|---|---|
| Pin source and preserve engineering evidence | Verified static | #331 and #332 | Work from 817313ec829e on an isolated branch | 11 successful checks and six skipped on #332 | Check exact new head |
| Launcher and independent observer | Fixture callbacks and SQL | Approved pins, independent principals | Authenticated hosts with restart-safe binding | Isolated host and PostgreSQL tests | Deployed role separation and operation evidence |
| Evidence publisher | Isolated adapter | Separate signer, storage policy, private retention | Authenticate publisher, bind exact object, retain provider response | Isolated positive and negative cases | Independent containment verification |
| State, lock and journal changes | Direct controller GCS credential | Admission, current worker lease, consumed nonce | Independently enforced per-operation route and generation | CAS, loss and revocation checks | Controller denied direct writes; relay boundary independently verified |
| Receipt consumption | Audit in progress | Frozen evidence and signed receipt | Pin readback to acknowledged generation | Changed-generation regression and same-generation control | Signed generation consumed at publication |
| Authorization matrix | 24 planned cases | Effective principals and exact routes | Map each case and its evidence limits | Source, read-only provider metadata and existing receipts | Reviewer accepts containment |
| Integrated release | Blocked | Final source and review | Build, test, publish engineering checkpoint only | Exact-head CI and private staging configuration readback | Separately authorized inert rollout |
| Mission execution | Held | Revised Gate A, custodian and executive | No execution in this session | Live and post-run evidence unavailable | Verified draft, exact-head CI, cleanup and independent reconciliation |
