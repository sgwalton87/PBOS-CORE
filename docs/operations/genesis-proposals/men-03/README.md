# Mentor Connect · automatic draft cycle

The [pinned worker](https://github.com/sgwalton87/PBOS-CORE/tree/2d22d9cde80c3e59eded68cd5dff7c1e55ed8fd2/scripts/genesis-local) ran in an existing Linux workspace with local Qwen weights. This was a single initiated draft cycle. It did not use production dispatch or a scheduled publisher.

## What the worker did

1. It rebuilt the planning snapshot, excluded previous work and [evaluated 37 functional requirements](coverage.json). Five matched the available student checklist capability. The worker matched requirement headings and component structure, selected [MEN-03](decision.json) and found [the target file and insertion point](target.json).
2. The [first proposal](proposal-0.json) failed [candidate lint](failure-0.json). The worker fed the error to the model and accepted its [second proposal](proposal-1.json) after validation.
3. The isolated browser used an empty data fixture. It tested labeled checkboxes, keyboard and pointer use, independent changes and collapse/reopen at [390 px](check-1-390.png) and [1100 px](check-1-1100.png). These images show the panel without global styles. The run did not verify live accounts, data persistence or mentor quality.
4. The worker committed the change, ran tests, lint and the production build. It checked for duplicate work before publishing. See the [confirmation](confirmed.json) and [check summary](checks.txt).

## Scope and provenance

I implemented the selector, checks, retry and publication code. A preliminary install timed out, so I added offline cache support. A subsequent preliminary run stopped on full lint. I moved lint into the retry loop before starting this run. I did not choose its mission, write its markup, provide retry feedback or issue a separate PR command for this feature.

The checklist is a local aid. It does not automatically evaluate mentor fit, verify safety or complete MEN-03. The model had a limited set of compatible tasks. Its generated text needs human release judgment.

Run verify.mjs with Node inside a Playbook checkout containing the draft and parent commits. It checks the committed page against the saved model JSX and verifies the deployment exclusion and change list. Separately, I passed the candidate through the hosted data exchange and reconstructed its exact page hash in a fresh local checkout without publishing it. See [reconstruction](reconstruction.txt). The read-only hosted run and scheduled writer are separate from this workspace run.
