# Automatic correction replay

The starting point was the saved failed component in [attempt 4](../source-4.json). The isolated input directory contained only that attempt's source and change, inbox and selection, plus the clean original Playbook checkout with dependencies. The earlier successful edit and feedback were excluded.

[The first runner](https://github.com/sgwalton87/PBOS-CORE/commit/9cb4049094e2f0c0f78d065c6ed83733d228b0bd) detected two issues but [exhausted three retries](retry-10.json). I changed the runner to locate the opening tag around an undefined style and identify unique native controls for restoring missing text. This heuristic assumes the control belongs near the missing field. It needs independent behavior validation.

In the second run the runner produced [feedback](feedback-20.json) from the syntax tree and TypeScript diagnostics. The local model generated [the edits](repair-20.json). The runner [validated the result](retry-20.json) in memory without manual feedback during that run. The resulting file SHA-256 matches [the prior draft](../run.json). This is a regression exercise on a known failure. It does not demonstrate independent work on a new mission.

From PBOS-CORE use the private plan described above and the original local model.

```sh
env -i PATH="$PATH" HOME="$MODEL_HOME" node scripts/genesis-local/retry.mjs "$PLAN" "$WEIGHTS" 4 20
```

I separately ran the bundled component check from the pinned Playbook checkout with the candidate overlaid in memory. The script takes this evidence directory as its argument. [Chromium results](browser.txt) cover two viewport widths. No app checkout edits or publication occurred.
