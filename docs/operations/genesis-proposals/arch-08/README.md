# Playbook ARCH-08 draft evidence

The [initial worker](https://github.com/sgwalton87/PBOS-CORE/commit/9b596cd2b08056daa3ccdf9485afd8cb5896c959) used Qwen2.5-Coder-7B-Instruct Q4_K_M on CPU with an empty environment except PATH and a temporary HOME. No prior scholarship patch or feature generator was in the model context. The initial selection came from 39 eligible functional requirements exported by the original Genesis queue after excluding the prior scholarship task. See [input](inbox.json) and [first model choice](first-selection.json).

## Interventions

1. I rejected [empty handlers](rejected.json) on a meeting link page. I supplied [the normalized ARCH-08 row](context.json) from the [Playbook traceability matrix](https://github.com/sgwalton87/playbook-platform/blob/1c313d5f1ce98569a2db940ee7a64e311459c1bf/docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md) for a [file reselection](https://github.com/sgwalton87/PBOS-CORE/commit/0b8fd41).
2. The [second selection](second-selection.json) confused adjacent functionality with the actual gap. Its [inbox button](second-rejected.json) lacked a handler. I narrowed retrieval to filenames matching words in the missing capability column. Only [RecommendationCenter](selection.json) matched. The mission stayed fixed. [Worker source at this step](https://github.com/sgwalton87/PBOS-CORE/blob/d774141/scripts/genesis-local/propose.mjs).

The records contain parsed responses, model digests, prompt hashes and seeds. The response hash covers raw model text before parsing. These are operator-collected logs. They do not independently attest model execution. The verifier compares the saved edits with both Git objects byte for byte and checks the branch-specific Vercel exclusion. Run from a Playbook checkout with both commits fetched using the absolute path to this folder's verify.mjs.

3. [Attempt 0](change-0.json) called an undefined handler. [Attempt 1](change-1.json) had invalid syntax and references outside the component. I supplied [diagnostics](feedback-1.json) and [acceptance criteria](feedback-2.json), and switched from fragment edits to [complete component output](https://github.com/sgwalton87/PBOS-CORE/commit/67a2b17). This worker preserves the helpers below the component. The verifier checks the replacement against the model's source field.
4. Attempt 2 generated per-item behavior but repeated the helpers, broke the directive and dropped the action text. I [restricted the source span](https://github.com/sgwalton87/PBOS-CORE/commit/e36d035) to imports and the exported component. Attempt 3 used shared state and missed the React import. Feedback 4 includes the model's earlier attempt 2 from its imports through the component, with instructions to repair it. Attempt 4 still dropped the action text and referenced an undefined style. Feedback 5 includes that full model response's source field for repair. Each numbered feedback file was supplied by the operator. The original mission and the base commit remained the same.
5. Attempt 5 omitted both texts. I switched to [model-authored repairs](https://github.com/sgwalton87/PBOS-CORE/commit/be1d06f) against [the model's attempt 4](source-4.json). Attempt 6 failed literal matching. [Feedback 7](feedback-7.json) gave precise edit locations. The model wrote [both replacements](repair-7.json). The worker applied these to attempt 4 and the GitHub gateway committed the [result](change-7.json). I initiated retries, validation and publication. This is a supervised draft pipeline without production dispatch.

## Behavior and limits

The Recommendation Center on /intelligence-platform already used fixed inputs for its recommendation engine. It now supports Accept and Undo Accept for individual items until reload. It neither persists decisions nor performs the suggested action. The broader ARCH-08 workflow remains open.

The isolated Chromium check bundles the actual component and recommendation engine with esbuild, blocks network requests and uses no accounts. From the Playbook checkout at the draft commit with npm dependencies and Chromium installed, run the following with EVIDENCE set to this folder's absolute path.

```sh
node "$EVIDENCE/verify.mjs"
node "$EVIDENCE/check.cjs"
npm test -- tests/unit/intelligence-platform tests/unit/intelligence-platform-ui
npm run lint
npm run build
```

[Phone before](before-390.png) · [Phone after](after-390.png) · [Wide before](before-800.png) · [Wide after](after-800.png)

The check verified that all three original action texts remain visible, the reload notice appears, Enter accepts the first, clicking accepts the second independently, Space undoes the first, and reload resets all choices. No authenticated session or deployed backend was exercised.
