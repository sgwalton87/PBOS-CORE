# Playbook mission coverage

2026-12-14T20:12:21.410Z · [Detailed evidence for missions 1–9](mission-plan/first-nine.md) · [Release tracker](README.md)

**19 live changes for missions 1–9 · 10 for the rest of the plan · 9 elsewhere**

The counts above are changes. 15 of 43 planned missions have at least one primary live change. Additional contributions are listed under [missions 1–9](mission-plan/first-nine.md).

Each change counts once under its primary mission. Shared links show where the same work also helps another mission. One PR can ship several changes. Shared benefits also appear in the detailed evidence. A missing release link means this tracker has no matching release evidence. The final column lists the acceptance requirement where individual checks have yet to be recorded.

## Current plan · 43 missions

| Mission | Live changes | Open work | What still needs proof |
|---|---|---|---|
| 1 · Sign-in and recovery | [Private session guard #363](https://github.com/sgwalton87/playbook-platform/pull/363)<br>[Account recovery and expired links #359](https://github.com/sgwalton87/playbook-platform/pull/359)<br>Shared work [#374](https://github.com/sgwalton87/playbook-platform/pull/374) | — | Confirm production recovery mail and complete the identity checklist. Supabase leaked-password screening is disabled. The hosted option requires Pro. No upgrade was made. |
| 2 · Permissions | Shared work [#360](https://github.com/sgwalton87/playbook-platform/pull/360), [#365](https://github.com/sgwalton87/playbook-platform/pull/365), [#367](https://github.com/sgwalton87/playbook-platform/pull/367), [#370](https://github.com/sgwalton87/playbook-platform/pull/370), [#372](https://github.com/sgwalton87/playbook-platform/pull/372), [#373](https://github.com/sgwalton87/playbook-platform/pull/373) | [Limit learner forms to eligible accounts #377](https://github.com/sgwalton87/playbook-platform/pull/377) (In progress) | Compare API and database permissions for the remaining resource and role combinations. |
| 3 · Sharing | Shared work [#361](https://github.com/sgwalton87/playbook-platform/pull/361), [#366](https://github.com/sgwalton87/playbook-platform/pull/366), [#368](https://github.com/sgwalton87/playbook-platform/pull/368), [#370](https://github.com/sgwalton87/playbook-platform/pull/370) | [Honor withdrawn support access #376](https://github.com/sgwalton87/playbook-platform/pull/376) (In progress) | Demonstrate that removing a relationship cuts off access on the next request through each connected engine. |
| 4 · Academic record | [Preserve unknown credits and A–G totals #371](https://github.com/sgwalton87/playbook-platform/pull/371)<br>[Record sources and portfolio projections #366](https://github.com/sgwalton87/playbook-platform/pull/366)<br>[Learning download and trust limits #361](https://github.com/sgwalton87/playbook-platform/pull/361) | [Align Transcript with Playbook dashboards #379](https://github.com/sgwalton87/playbook-platform/pull/379) (In progress)<br>[Exclude unearned course credit #375](https://github.com/sgwalton87/playbook-platform/pull/375) (In progress) | Check empty, partial and full records across all consumers for consistent versions, source IDs and missing values. |
| 5 · Recommendations | [Authorized network suggestions #370](https://github.com/sgwalton87/playbook-platform/pull/370)<br>[Achievement summary suggestions #364](https://github.com/sgwalton87/playbook-platform/pull/364)<br>[Editable role and network recommendations #369](https://github.com/sgwalton87/playbook-platform/pull/369) | [Correct network helper counts and task permissions #378](https://github.com/sgwalton87/playbook-platform/pull/378) (In progress) | Release #378 with #376 and confirm live counts load after refresh. Verify recommendation choices with authorized accounts across devices and confirm records and badges stay unchanged. |
| 6 · Safe edits | [Confirmed profile edits #372](https://github.com/sgwalton87/playbook-platform/pull/372)<br>[Achievement revisions and removal #367](https://github.com/sgwalton87/playbook-platform/pull/367)<br>[Scholar Record corrections and claim history (Codex) #355](https://github.com/sgwalton87/playbook-platform/pull/355) | — | Confirm the complete save and reload flow in both editors, including competing signed-in sessions. |
| 7 · Consent and retries | [Reviewed achievement saves #360](https://github.com/sgwalton87/playbook-platform/pull/360)<br>Shared work [#367](https://github.com/sgwalton87/playbook-platform/pull/367), [#372](https://github.com/sgwalton87/playbook-platform/pull/372) | — | Verify recovery from an interrupted save across every command entry point with the same consent and receipt guarantees. |
| 8 · Verification | [Assigned issuer decisions #373](https://github.com/sgwalton87/playbook-platform/pull/373)<br>[Current issuer evidence #365](https://github.com/sgwalton87/playbook-platform/pull/365)<br>[Evidence issuer authority #362](https://github.com/sgwalton87/playbook-platform/pull/362) | — | An independently assigned issuer must verify and withdraw evidence. Check every badge and audit entry afterwards. |
| 9 · Export and deletion | [Expiring portfolio links #374](https://github.com/sgwalton87/playbook-platform/pull/374)<br>[Saved achievement search and download #358](https://github.com/sgwalton87/playbook-platform/pull/358)<br>[Record history privacy and authenticated verification (Codex) #356](https://github.com/sgwalton87/playbook-platform/pull/356)<br>[Six-section Record download #368](https://github.com/sgwalton87/playbook-platform/pull/368) | — | Confirm a real share stops working after withdrawal and exports contain only the owner’s data. The privacy owner must approve retention and erasure rules before permanent deletion. |
| 10 · Complete ARCH-07: Outputs carry source, generation time and engine version | No tracked release | — | A displayed result traces to its inputs. Older outputs keep their original version and missing sources are disclosed. |
| 11 · Complete ARCH-08: Human agency: accept, dismiss, defer, edit, ask network | [Role recommendation choices #350](https://github.com/sgwalton87/playbook-platform/pull/350)<br>[Network recommendation choices #349](https://github.com/sgwalton87/playbook-platform/pull/349)<br>[Recommendation acceptance and undo #333](https://github.com/sgwalton87/playbook-platform/pull/333) | — | Choices survive login, undo restores the prior state, and asking the network shares only the reviewed fields once. |
| 12 · Complete SCH-02: Read academic/leadership/service/certificate/badge signals | No tracked release | — | A missing grade is unknown, duplicate credentials count once and private signals never appear in another account. |
| 13 · Complete SCH-04: Typed eligibility, sponsor/source/freshness/deadline/award/renewal | No tracked release | — | Deadline boundaries work across zones. Stale and incomplete offers are flagged and never treated as current. |
| 14 · Complete FIN-03: Keep real financial data distinct from coins/rewards | No tracked release | — | Changing points never changes a dollar balance. Mixed arithmetic is rejected and both units are announced. |
| 15 · Complete FIN-05: Sensitive values private; support sharing is explicit | No tracked release | — | Family and mentor sessions see no amounts by default. Scope and expiration are enforced on the server. |
| 16 · Complete RES-03: Preserve IDs, verification, dates, issuer, outcomes | No tracked release | — | A revoked certificate loses its verified label everywhere. Distinct achievements with the same title remain separate. |
| 17 · Complete REC-02: Consented evidence preview/reference; no copied truth | No tracked release | — | A removed reference disappears from the preview. Revocation prevents later reads through the request. |
| 18 · Complete CMP-04: Consume authorized full Record projection | No tracked release | — | Compass reflects a permitted Record change after refresh. Withheld data is neither exposed nor treated as failure. |
| 19 · Complete CMP-05: Include evidence links, missing-data disclosure, time/version/confidence | No tracked release | — | An incomplete profile produces qualified guidance. Every evidence link checks current permission before opening. |
| 20 · Complete CMP-06: Scholar controls lifecycle and network escalation | No tracked release | — | A deferred item returns when due. Cancelling sends nothing and a repeated submission sends only one request. |
| 21 · Complete RES-04: Scholar selection/order/edit and explained tailoring | [Résumé editor and text download #351](https://github.com/sgwalton87/playbook-platform/pull/351) | — | Reload restores the draft and order. Hidden items stay out of exports and source records remain unchanged. |
| 22 · Complete RES-06: Generated language is draft; no fabricated metrics | [Résumé number reminder #354](https://github.com/sgwalton87/playbook-platform/pull/354) | — | Unverified numbers are excluded. The Scholar can reject wording and no suggestion publishes itself. |
| 23 · Complete RES-05: Accessible structured/PDF snapshot and expiry enforcement | No tracked release | — | The snapshot stays fixed after edits, the PDF reads in order, and expired or revoked links deny access. |
| 24 · Complete SCH-05: Distinguish hard eligibility, inferred fit, missing data, optional actions | No tracked release | — | Known disqualification overrides high fit. Unknown inputs prompt clarification without promising eligibility. |
| 25 · Complete SCH-06: Scam/safety review and outcome tracking | [Scholarship safety checklist #333](https://github.com/sgwalton87/playbook-platform/pull/333) | — | A repeated report stays single, other Scholars cannot see it, and submitted, awarded and declined states persist. |
| 26 · Complete MEN-02: Role-aware least-privilege permissions | No tracked release | — | Unrelated mentors receive no Record. Ended relationships lose access immediately, including through direct links. |
| 27 · Complete MEN-05: Easy block/report and safeguarding | No tracked release | — | Blocking prevents contact and matching. A report reaches authorized moderators without disclosing its author to the subject. |
| 28 · Complete MEN-03: Explain fit from goals, expertise, availability, modality, capacity, safety | [Mentor fit checklist #333](https://github.com/sgwalton87/playbook-platform/pull/333) | — | Blocked and full mentors are excluded. Missing availability is visible and explanations match the selected criteria. |
| 29 · Complete MEN-04: Scholar invitation/accept/decline/end controls | No tracked release | — | Only the intended recipient can accept. Duplicate acceptance creates one relationship and ending it removes access. |
| 30 · Complete MEN-06: Prefer/strengthen existing trusted relationships | No tracked release | — | A qualified trusted contact ranks first. Blocked or expired contacts never return and empty networks have a safe next step. |
| 31 · Complete REC-03: Recommender identity and independent letter control | No tracked release | — | Forwarded, expired and reused invitations fail. The requesting Scholar cannot read or edit a private letter. |
| 32 · Complete REC-04: Accept/decline/reminder preference/draft/upload/submit lifecycle | No tracked release | — | Opt-out suppresses reminders. Invalid uploads fail and retrying submit produces a single submission. |
| 33 · Complete REC-05: Immutable snapshot, withdrawal/expiry, audit/retention | No tracked release | — | Later edits cannot mutate the submitted snapshot. Expired access fails and authorized audit history remains available. |
| 34 · Complete REC-06: Assisted drafting cites evidence, discloses help, never auto-submits | No tracked release | — | Uncited claims are rejected, revoked evidence is removed, and only the recommender can submit. Keep generation off pending policy approval. |
| 35 · Complete CAR-03: Versioned career/pathway concepts with evidence requirements | No tracked release | — | An older plan retains its original requirements. A custom path never inherits unsupported credentials. |
| 36 · Complete CAR-05: Separate aspiration from verified competency | [Career aspiration and evidence labels #353](https://github.com/sgwalton87/playbook-platform/pull/353) | — | Typing a career never verifies a skill. An active credential links to evidence and revocation removes its verified status. |
| 37 · Complete CAR-04: Multiple alternatives and reversible goal revision/history | [Career comparison and goal history #352](https://github.com/sgwalton87/playbook-platform/pull/352) | — | Switch, undo and restore work after login. Unsaved edits stay local and a second Scholar cannot read the history. |
| 38 · Complete CAR-06: External labor data is sourced and dated | No tracked release | — | Missing or stale figures are clearly withheld or dated. No live feed starts without approved provenance and cost. |
| 39 · Complete FIN-02: General versioned competency/curriculum/milestone graph | No tracked release | — | Cycles are rejected, prerequisites work and a curriculum update preserves prior completions. |
| 40 · Complete FIN-04: Record completion as existing achievement/evidence | No tracked release | — | Retrying completion creates one achievement. A revoked result is reflected in the Record without changing rewards. |
| 41 · Complete FIN-06: Education-not-advice scenarios with expert/safety review | [Scenario Lab estimate explanation #333](https://github.com/sgwalton87/playbook-platform/pull/333) | — | Changing an input updates the example without storing private values. Unreviewed advice stays unpublished. |
| 42 · Complete Founder OS | No tracked release | — | Authorized founders can recover from an error. Other roles cannot access founder data through the UI or API. |
| 43 · Complete Platform Administration OS | No tracked release | — | Unauthorized requests fail. An authorized action survives refresh and a retry leaves one attributable audit event. |

## Other work · 57 missions

| Mission | Live changes | Open work | What still needs proof |
|---|---|---|---|
| Converge Playbook canonical authority | No tracked release | — | Every canonical authority source is present, nonempty, and digest-bound. |
| Compile complete Playbook role and user journeys | No tracked release | — | Every required role and OS has an ordered canonical journey contract with gaps represented explicitly. |
| Bind every visible Playbook route to approved design canon | No tracked release | — | Every human-facing route and state is mapped to an approved responsive design target without inferring implementation. |
| Advance Onboarding & Verification from Playbook canon | No tracked release | — | Waiting for 048-phase-01 |
| Advance Public Profile from Playbook canon | No tracked release | — | Waiting for 048-phase-02 |
| Advance Operating Systems from Playbook canon | No tracked release | — | Waiting for 048-phase-02, 048-phase-03 |
| Advance Network & Feed from Playbook canon | [Photo album search #346](https://github.com/sgwalton87/playbook-platform/pull/346) | — | Waiting for 048-phase-03, 048-phase-04 |
| Advance Messaging from Playbook canon | No tracked release | — | Waiting for 048-phase-03, 048-phase-05 |
| Advance Learning / Credentials / Rewards / Store from Playbook canon | [Badge search #336](https://github.com/sgwalton87/playbook-platform/pull/336)<br>[Certificate search #337](https://github.com/sgwalton87/playbook-platform/pull/337)<br>[Affordable in-stock rewards #340](https://github.com/sgwalton87/playbook-platform/pull/340) | — | Waiting for 048-phase-05 |
| Advance Academic from Playbook canon | No tracked release | — | Waiting for 048-phase-04 |
| Advance Opportunity / Applications from Playbook canon | No tracked release | — | Waiting for 048-phase-02, 048-phase-08 |
| Advance Recruiting from Playbook canon | [Recruiting target search #347](https://github.com/sgwalton87/playbook-platform/pull/347) | — | Waiting for 048-phase-03, 048-phase-05, 048-phase-09 |
| Advance Events / Mentorship from Playbook canon | [Community event search #338](https://github.com/sgwalton87/playbook-platform/pull/338)<br>[Mentorship open seats #341](https://github.com/sgwalton87/playbook-platform/pull/341)<br>[Events with spare capacity #342](https://github.com/sgwalton87/playbook-platform/pull/342) | — | Waiting for 048-phase-05 |
| Advance Partner / Institution Authority from Playbook canon | No tracked release | — | Waiting for 048-phase-05, 048-phase-09 |
| Advance Notifications / Attention from Playbook canon | No tracked release | — | Waiting for 048-phase-04, 048-phase-05, 048-phase-10 |
| Advance Founder / Admin from Playbook canon | No tracked release | — | Waiting for 048-phase-01, 048-phase-04 |
| Advance Platform QA / Release from Playbook canon | No tracked release | — | Waiting for 048-phase-01, 048-phase-02, 048-phase-03, 048-phase-04, 048-phase-05, 048-phase-06, 048-phase-07, 048-phase-08, 048-phase-09, 048-phase-10, 048-phase-11, 048-phase-12, 048-phase-13, 048-phase-14 |
| Compile all Playbook intelligence and human-agency requirements | No tracked release | — | Every traced requirement has a stable ID, status, source, and explicit implementation mission when unresolved. |
| Complete Scholar onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Scholar-Athlete onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Parent / Guardian onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Teacher / Educator onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete High School Counselor onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Mentor onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete High School Coach onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete College Coach / Recruiter onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete College Admissions onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Brand Partner onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Employer / Workforce Partner onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Transition-Aged Youth onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Athlete Abroad enrollment | No tracked release | — | Waiting for 048-phase-01 |
| Complete District / School Administrator onboarding | No tracked release | — | Waiting for 048-phase-01 |
| Complete Community Partner onboarding | [Community Partner document resubmission #357](https://github.com/sgwalton87/playbook-platform/pull/357) | — | Waiting for 048-phase-01 |
| Complete Scholar OS | No tracked release | — | Waiting for 048-onboarding-scholar |
| Complete Scholar-Athlete OS | No tracked release | — | Waiting for 048-onboarding-scholar-athlete |
| Complete Parent Guardian OS | No tracked release | — | Waiting for 048-onboarding-parent-guardian |
| Complete Teacher Educator OS | No tracked release | — | Waiting for 048-onboarding-teacher-educator |
| Complete High School Counselor OS | No tracked release | — | Waiting for 048-onboarding-high-school-counselor |
| Complete Mentor OS | No tracked release | — | Waiting for 048-onboarding-mentor |
| Complete High School Coach OS | No tracked release | — | Waiting for 048-onboarding-high-school-coach |
| Complete College Coach Recruiter OS | No tracked release | — | Waiting for 048-onboarding-college-coach-recruiter |
| Complete College Admissions OS | No tracked release | — | Waiting for 048-onboarding-college-admissions |
| Complete Brand Partner OS | No tracked release | — | Waiting for 048-onboarding-brand-partner |
| Complete Employer OS | No tracked release | — | Waiting for 048-onboarding-employer |
| Complete Athletes Abroad Hub | No tracked release | — | Waiting for 048-onboarding-athletes-abroad |
| Complete Transition-Aged Youth OS | No tracked release | — | Waiting for 048-onboarding-transition-aged-youth |
| Complete District / School Administrator OS | No tracked release | — | Waiting for 048-onboarding-district-school-admin |
| Complete Community Partner OS | No tracked release | — | Waiting for 048-onboarding-community-partner |
| Certify complete canon-converged Playbook product | No tracked release | — | Waiting for 048-phase-01, 048-phase-02, 048-phase-03, 048-phase-04, 048-phase-05, 048-phase-06, 048-phase-07, 048-phase-08, 048-phase-09, 048-phase-10, 048-phase-11, 048-phase-12, 048-phase-13, 048-phase-14, 048-phase-15, 048-requirement-arch-02, 048-requirement-arch-03, 048-requirement-arch-05, 048-requirement-arch-07, 048-requirement-arch-08, 048-requirement-arch-09, 048-requirement-arch-10, 048-requirement-csr-04, 048-requirement-csr-05, 048-requirement-csr-06, 048-requirement-cmp-04, 048-requirement-cmp-05, 048-requirement-cmp-06, 048-requirement-res-03, 048-requirement-res-04, 048-requirement-res-05, 048-requirement-res-06, 048-requirement-sch-02, 048-requirement-sch-04, 048-requirement-sch-05, 048-requirement-sch-06, 048-requirement-fin-02, 048-requirement-fin-03, 048-requirement-fin-04, 048-requirement-fin-05, 048-requirement-fin-06, 048-requirement-men-02, 048-requirement-men-03, 048-requirement-men-04, 048-requirement-men-05, 048-requirement-men-06, 048-requirement-car-03, 048-requirement-car-04, 048-requirement-car-05, 048-requirement-car-06, 048-requirement-rec-02, 048-requirement-rec-03, 048-requirement-rec-04, 048-requirement-rec-05, 048-requirement-rec-06, 048-onboarding-scholar, 048-onboarding-scholar-athlete, 048-onboarding-parent-guardian, 048-onboarding-teacher-educator, 048-onboarding-high-school-counselor, 048-onboarding-mentor, 048-onboarding-high-school-coach, 048-onboarding-college-coach-recruiter, 048-onboarding-college-admissions, 048-onboarding-brand-partner, 048-onboarding-employer, 048-onboarding-transition-aged-youth, 048-onboarding-athletes-abroad, 048-onboarding-district-school-admin, 048-onboarding-community-partner, 048-os-scholar, 048-os-scholar-athlete, 048-os-parent-guardian, 048-os-teacher-educator, 048-os-high-school-counselor, 048-os-mentor, 048-os-high-school-coach, 048-os-college-coach-recruiter, 048-os-college-admissions, 048-os-brand-partner, 048-os-employer, 048-os-founder, 048-os-athletes-abroad, 048-os-transition-aged-youth, 048-os-district-school-admin, 048-os-community-partner, 048-os-platform-admin |
| 048-web-staging | No tracked release | — | Waiting for 048-product-journeys |
| 049-mobile-foundation | No tracked release | — | Waiting for 048-product-journeys |
| 049-mobile-journeys | No tracked release | — | Waiting for 049-mobile-foundation |
| 049-store-readiness | No tracked release | — | Waiting for 049-mobile-journeys |
| 049-certification | No tracked release | — | Waiting for 049-store-readiness, 048-web-staging |
| 050-platform-evidence | No tracked release | — | Waiting for 049-certification |
| 050-isolation | No tracked release | — | Waiting for 050-platform-evidence |
| 050-certification | No tracked release | — | Waiting for 050-isolation |
