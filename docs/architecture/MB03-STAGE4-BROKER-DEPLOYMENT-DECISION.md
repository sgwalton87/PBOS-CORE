# MB-03 Stage 4 broker HTTP review

The routing tests in #156 and lease lifecycle tests in #157 cover separate behaviors on the same HTTP adapter. Both use local synthetic inputs. Neither establishes deployment readiness.

- The administrator and model origins must be distinct. Reject unexpected hosts, paths, methods and oversized bodies before forwarding.
- Verify issuance, authorized model use, revocation and denial after revocation with a fake upstream. Confirm response listeners are removed.
- Keep deployment decisions separate. Verify the reviewed image, origin routing, shared lease state, least privilege, rollback and independent authorization before any rollout. These tests grant no provider access or execution authority.
