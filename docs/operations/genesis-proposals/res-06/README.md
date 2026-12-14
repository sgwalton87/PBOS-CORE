# RES-06 · Checking numbers before résumé export

[Review draft #354](https://github.com/sgwalton87/playbook-platform/pull/354/files) · [Phone](review-390.png) · [Desktop](review-1100.png)

In the résumé editor, enter “Led 12 volunteers” in Leadership. A reminder appears above Download text draft. Hide Leadership or remove the digits and the generic draft message returns, provided other included sections contain no digits. The download contains only the résumé. The rule flags dates and other digits too. It cannot determine accuracy, connect a claim to its source or reject unsupported metrics. RES-06 remains partial.

## What the worker did

The operator launched the worker on Playbook 5e29c88. The local model selected option 6 from [seven candidates](selection-context.json). Its [selection](selection.json) describes a broader aim than the delivered change. A missing insertion point, a static response and a truncated answer were rejected. The operator specified a numeric check, guided the retries, inspected the result and supplied the interaction test. The model authored the [entire inserted JSX line](feature.json). The [publisher receipt](receipt.json) records the file digest, checks and commit. Repeating discovery excluded the claimed résumé editor.

The [worker](../../../../scripts/genesis-local/README.md) supports bounded read-only feedback in local editors. New types of behavior need test coverage. The first successful run required operator feedback. The schedule was off, and no deployment took place.

## Verification

The browser test covered hidden sections, headline exclusion, toggling the reminder, reordering and file contents at 390 and 1100 pixels. Playbook passed 1,203 tests in 280 files and generated 218 pages. Lint reported six warnings and zero errors. PBOS passed 30 tests. Signed-in production behavior remains unverified.

To reproduce the published file hash from a Playbook checkout containing the PR commit, run the following.

```sh
git show 0ac7e1b35788176d9e1aa44bed38d5b31d917a31:components/opportunity-toolkit/OpportunityToolkitDashboard.tsx | sha256sum
```
