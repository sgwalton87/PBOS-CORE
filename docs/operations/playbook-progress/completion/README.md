# Playbook · How to close each mission

December 14, 2026 · [Start with sign-in](identity.md) · [Live tracker](../README.md) · [Launch decisions](../launch-readiness.md) · [All entries as data](entries.json)

**Start here.** Reconcile identity first while permissions and recommendation work proceeds independently. Mission 1 is a direct prerequisite for 19 entries, including 15 onboarding paths. It is the sole remaining planner prerequisite for 16 of those entries. Three have other prerequisites too.

**What to fix in PBOS first.** The current phase table has summaries only. The reader returns no items and no calculated percentage for any of the 15 phases. The planner requires 100% and no unfinished items. Shipping more PRs alone cannot close those phase rows. The following three proposed engineering changes address that gap.

1. Restore a versioned list of current outcomes per phase. Map the older list to today’s roles and features, settle additions and retire obsolete items explicitly. Keep stable mission IDs.
2. Link each outcome to the release, role, device, expected result, observed result, evidence and reviewer. Distinguish absent evidence from a reproduced defect. Make a failing test or a changed implementation reopen the affected outcome.
3. Recalculate readiness from approved results. Test empty checklists, missing evidence, failed checks and complete outcomes. Check that the dependent entries move only when every prerequisite passes.

## How to read the count

The planner has **100 entries**. Four completed entries verify source definitions. The remaining 96 have **258 proposed action groups**, including 28 for the first nine. The 43 planned entries have 100 action groups within that 258. These are a review breakdown. They include work that may already function, decisions and tests. They are neither a PR quota nor a count of defects. For each action, record one of four results.

| Result | Next step |
|---|---|
| Already works | Attach evidence. Zero implementation changes for this result. |
| Missing or failed | Describe the difference, assign a fix and retest. Group shared causes across missions. |
| Needs evidence | Run the specified scenario before assigning a code change. |
| Needs a decision or access | Record the owner and decision needed. Do not close the action by shipping unrelated code. |

The compiler reports **85 findings** at this revision. There are 24 partial requirements, 16 missing requirements, 15 phase evidence gaps, 15 incomplete onboarding journeys and 15 incomplete role journeys. These overlap the entries below. Do not add them to the action count. The historical list contained 207 phase items plus 14 release checks. Old Marketplace items are shown alongside Opportunities and Athletes Abroad items with that role. Older phases 5 and 6 are grouped under Network and Feed. These mappings are proposals. The present engineering checklist governs.

## What counts as proof

For 73 functional entries the planner specifies nine evidence dimensions. Show the route, usable interface, saved data after reload, permitted and denied actions, PBOS integration, passing user scenario, accessibility, security and independent validation. Record desktop and mobile results against the same version. The other 19 source or phase entries use document or checklist rules. The last eight entries lack detailed policy in this planner output. Their actions are proposed handoff checks and require the corresponding release procedures.

## Find an entry

Entries 1–43 retain the delivery plan order. Numbers 44–100 are navigation aids assigned to the remaining entries in compiler order. The original PBOS ID appears on every detail page. Eligible means dependencies permit work. Blocked means a prerequisite is outstanding. See each detail page for actual delivery evidence. This snapshot does not change scheduler status.

### [Entries 1–10](001-010.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [1](001-010.md#entry-1) | Sign-in and recovery | 3 | Eligible |
| [2](001-010.md#entry-2) | Permissions | 3 | Eligible |
| [3](001-010.md#entry-3) | Sharing | 3 | Eligible |
| [4](001-010.md#entry-4) | Academic record | 3 | Eligible |
| [5](001-010.md#entry-5) | Recommendations | 3 | Eligible |
| [6](001-010.md#entry-6) | Safe edits | 3 | Eligible |
| [7](001-010.md#entry-7) | Consent and retries | 3 | Eligible |
| [8](001-010.md#entry-8) | Verification | 3 | Eligible |
| [9](001-010.md#entry-9) | Export and deletion | 4 | Eligible |
| [10](001-010.md#entry-10) | Outputs carry source, generation time and engine version | 2 | Eligible |

### [Entries 11–20](011-020.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [11](011-020.md#entry-11) | Human agency: accept, dismiss, defer, edit, ask network | 3 | Eligible |
| [12](011-020.md#entry-12) | Read academic/leadership/service/certificate/badge signals | 2 | Eligible |
| [13](011-020.md#entry-13) | Typed eligibility, sponsor/source/freshness/deadline/award/renewal | 2 | Eligible |
| [14](011-020.md#entry-14) | Keep real financial data distinct from coins/rewards | 2 | Eligible |
| [15](011-020.md#entry-15) | Sensitive values private; support sharing is explicit | 3 | Eligible |
| [16](011-020.md#entry-16) | Preserve IDs, verification, dates, issuer, outcomes | 2 | Eligible |
| [17](011-020.md#entry-17) | Consented evidence preview/reference; no copied truth | 3 | Eligible |
| [18](011-020.md#entry-18) | Consume authorized full Record projection | 2 | Eligible |
| [19](011-020.md#entry-19) | Include evidence links, missing-data disclosure, time/version/confidence | 2 | Eligible |
| [20](011-020.md#entry-20) | Scholar controls lifecycle and network escalation | 2 | Eligible |

### [Entries 21–30](021-030.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [21](021-030.md#entry-21) | Scholar selection/order/edit and explained tailoring | 2 | Eligible |
| [22](021-030.md#entry-22) | Generated language is draft; no fabricated metrics | 2 | Eligible |
| [23](021-030.md#entry-23) | Accessible structured/PDF snapshot and expiry enforcement | 2 | Eligible |
| [24](021-030.md#entry-24) | Distinguish hard eligibility, inferred fit, missing data, optional actions | 2 | Eligible |
| [25](021-030.md#entry-25) | Scam/safety review and outcome tracking | 2 | Eligible |
| [26](021-030.md#entry-26) | Role-aware least-privilege permissions | 2 | Eligible |
| [27](021-030.md#entry-27) | Easy block/report and safeguarding | 2 | Eligible |
| [28](021-030.md#entry-28) | Explain fit from goals, expertise, availability, modality, capacity, safety | 2 | Eligible |
| [29](021-030.md#entry-29) | Scholar invitation/accept/decline/end controls | 2 | Eligible |
| [30](021-030.md#entry-30) | Prefer/strengthen existing trusted relationships | 2 | Eligible |

### [Entries 31–40](031-040.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [31](031-040.md#entry-31) | Recommender identity and independent letter control | 2 | Eligible |
| [32](031-040.md#entry-32) | Accept/decline/reminder preference/draft/upload/submit lifecycle | 2 | Eligible |
| [33](031-040.md#entry-33) | Immutable snapshot, withdrawal/expiry, audit/retention | 2 | Eligible |
| [34](031-040.md#entry-34) | Assisted drafting cites evidence, discloses help, never auto-submits | 2 | Eligible |
| [35](031-040.md#entry-35) | Versioned career/pathway concepts with evidence requirements | 2 | Eligible |
| [36](031-040.md#entry-36) | Separate aspiration from verified competency | 2 | Eligible |
| [37](031-040.md#entry-37) | Multiple alternatives and reversible goal revision/history | 3 | Eligible |
| [38](031-040.md#entry-38) | External labor data is sourced and dated | 2 | Eligible |
| [39](031-040.md#entry-39) | General versioned competency/curriculum/milestone graph | 2 | Eligible |
| [40](031-040.md#entry-40) | Record completion as existing achievement/evidence | 2 | Eligible |

### [Entries 41–50](041-050.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [41](041-050.md#entry-41) | Education-not-advice scenarios with expert/safety review | 2 | Eligible |
| [42](041-050.md#entry-42) | Founder OS | 2 | Eligible |
| [43](041-050.md#entry-43) | Platform Administration OS | 2 | Eligible |
| [44](041-050.md#entry-44) | Converge Playbook canonical authority | 0 | Complete |
| [45](041-050.md#entry-45) | Compile complete Playbook role and user journeys | 0 | Complete |
| [46](041-050.md#entry-46) | Bind every visible Playbook route to approved design canon | 0 | Complete |
| [47](041-050.md#entry-47) | Onboarding & Verification | 3 | Blocked |
| [48](041-050.md#entry-48) | Public Profile | 3 | Blocked |
| [49](041-050.md#entry-49) | Operating Systems | 3 | Blocked |
| [50](041-050.md#entry-50) | Network & Feed | 3 | Blocked |

### [Entries 51–60](051-060.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [51](051-060.md#entry-51) | Messaging | 3 | Blocked |
| [52](051-060.md#entry-52) | Learning / Credentials / Rewards / Store | 3 | Blocked |
| [53](051-060.md#entry-53) | Academic | 3 | Blocked |
| [54](051-060.md#entry-54) | Opportunity / Applications | 3 | Blocked |
| [55](051-060.md#entry-55) | Recruiting | 3 | Blocked |
| [56](051-060.md#entry-56) | Events / Mentorship | 3 | Blocked |
| [57](051-060.md#entry-57) | Partner / Institution Authority | 3 | Blocked |
| [58](051-060.md#entry-58) | Notifications / Attention | 3 | Blocked |
| [59](051-060.md#entry-59) | Founder / Admin | 3 | Blocked |
| [60](051-060.md#entry-60) | Platform QA / Release | 3 | Blocked |

### [Entries 61–70](061-070.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [61](061-070.md#entry-61) | Compile all Playbook intelligence and human-agency requirements | 0 | Complete |
| [62](061-070.md#entry-62) | Scholar OS · onboarding | 3 | Blocked |
| [63](061-070.md#entry-63) | Scholar-Athlete OS · onboarding | 3 | Blocked |
| [64](061-070.md#entry-64) | Parent Guardian OS · onboarding | 3 | Blocked |
| [65](061-070.md#entry-65) | Teacher Educator OS · onboarding | 3 | Blocked |
| [66](061-070.md#entry-66) | High School Counselor OS · onboarding | 3 | Blocked |
| [67](061-070.md#entry-67) | Mentor OS · onboarding | 3 | Blocked |
| [68](061-070.md#entry-68) | High School Coach OS · onboarding | 3 | Blocked |
| [69](061-070.md#entry-69) | College Coach Recruiter OS · onboarding | 3 | Blocked |
| [70](061-070.md#entry-70) | College Admissions OS · onboarding | 3 | Blocked |

### [Entries 71–80](071-080.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [71](071-080.md#entry-71) | Brand Partner OS · onboarding | 3 | Blocked |
| [72](071-080.md#entry-72) | Employer OS · onboarding | 3 | Blocked |
| [73](071-080.md#entry-73) | Transition-Aged Youth OS · onboarding | 3 | Blocked |
| [74](071-080.md#entry-74) | Athletes Abroad Hub · onboarding | 3 | Blocked |
| [75](071-080.md#entry-75) | District / School Administrator OS · onboarding | 3 | Blocked |
| [76](071-080.md#entry-76) | Community Partner OS · onboarding | 3 | Blocked |
| [77](071-080.md#entry-77) | Scholar OS | 3 | Blocked |
| [78](071-080.md#entry-78) | Scholar-Athlete OS | 3 | Blocked |
| [79](071-080.md#entry-79) | Parent Guardian OS | 3 | Blocked |
| [80](071-080.md#entry-80) | Teacher Educator OS | 3 | Blocked |

### [Entries 81–90](081-090.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [81](081-090.md#entry-81) | High School Counselor OS | 3 | Blocked |
| [82](081-090.md#entry-82) | Mentor OS | 3 | Blocked |
| [83](081-090.md#entry-83) | High School Coach OS | 3 | Blocked |
| [84](081-090.md#entry-84) | College Coach Recruiter OS | 3 | Blocked |
| [85](081-090.md#entry-85) | College Admissions OS | 3 | Blocked |
| [86](081-090.md#entry-86) | Brand Partner OS | 3 | Blocked |
| [87](081-090.md#entry-87) | Employer OS | 3 | Blocked |
| [88](081-090.md#entry-88) | Athletes Abroad Hub | 3 | Blocked |
| [89](081-090.md#entry-89) | Transition-Aged Youth OS | 3 | Blocked |
| [90](081-090.md#entry-90) | District / School Administrator OS | 3 | Blocked |

### [Entries 91–100](091-100.md)

| Entry | Outcome | Actions | Planner |
|---|---|---:|---|
| [91](091-100.md#entry-91) | Community Partner OS | 3 | Blocked |
| [92](091-100.md#entry-92) | Product acceptance | 3 | Blocked |
| [93](091-100.md#entry-93) | Web staging | 3 | Blocked |
| [94](091-100.md#entry-94) | Mobile foundation | 3 | Blocked |
| [95](091-100.md#entry-95) | Mobile journeys | 3 | Blocked |
| [96](091-100.md#entry-96) | Store readiness | 3 | Blocked |
| [97](091-100.md#entry-97) | Mobile certification | 3 | Blocked |
| [98](091-100.md#entry-98) | Platform evidence | 3 | Blocked |
| [99](091-100.md#entry-99) | System isolation | 3 | Blocked |
| [100](091-100.md#entry-100) | Ecosystem certification | 2 | Blocked |

## Sources

[Current phase table](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/docs/MASTER_CHECKLIST.md#phase-status) · [Requirement matrix](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md) · [Archived item list](https://github.com/sgwalton87/playbook-platform/blob/2f8b1787a97f12ee4b94bf0096a63d60cc1b315d/docs/MASTER_CHECKLIST.md) · [Plan](../mission-plan/plan.json) · [Phase reader](../../../../pbos/application-readiness/playbook-canon-product-graph.ts#L138-L157) · [Completion rule](../../../../pbos/application-readiness/playbook-canon-mission-planner.ts#L196-L230)

The compiler used Playbook main c6e88915. The production release was ecb8dd00. A file on main alone is not production evidence.
