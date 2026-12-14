# Scholarship Finder safety checklist

[Model choice](decision.json) · [Model JSX](proposal-0.json) · [Browser result](verified.json) · [390 px](check-0-390.png) · [1100 px](check-0-1100.png)

The original PBOS queue supplied 40 eligible functional requirements from a fresh planning snapshot. The [inbox](inbox.json) omits the two prior tasks. I set two testable profiles, SCH-06 and FIN-06, with a target file, insertion point, checklist format and required safety topics. The local Qwen model selected SCH-06 and authored the literal JSX. It received the feature constraints and insertion line. No scholarship template or previous patch was provided.

The [first run](first-run/) exhausted its attempts. The isolated browser lacked process.env needed by a Next dependency. Its initial proposal also omitted checkboxes. I fixed the harness and clarified input requirements before restarting. The [second worker version](https://github.com/sgwalton87/PBOS-CORE/tree/8a17d1e/scripts/genesis-local) completed from selection through validation and local commit without manual feedback. I initiated both runs and handled publication separately.

The Chromium check rendered the selected page with an empty catalog fixture and blocked network access. At each width it expanded the checklist by keyboard, checked two independent labeled controls, unchecked one, collapsed and reopened the panel and verified the second selection remained. Screenshots show the isolated panel without the global stylesheet. There was no authenticated or production traffic.

This is one preventive feature. It does not verify listings, persist selections, track outcomes or complete the wider SCH-06 requirement. The planning snapshot did not dispatch a production mission. The GitHub gateway added behavior documentation and a branch-specific preview exclusion.

Run verify.mjs with Node from a Playbook checkout containing both Git objects to compare the saved JSX to the commit, check the parent, changed paths and preview exclusion. The records are worker logs and operator-collected observations, not an independent attestation.
