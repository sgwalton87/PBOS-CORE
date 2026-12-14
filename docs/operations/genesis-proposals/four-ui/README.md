# Four Playbook features prepared for production

[Release PR 333](https://github.com/sgwalton87/playbook-platform/pull/333) combines the four PBOS drafts listed in [release.json](release.json). The candidate f51237265f54ee5100d01e1ca3cd7c42a2f779f6 starts from the observed production commit cb20dbbf75a875f6fb770d6228d272e75ad43ed0. The integrated review commit 34785f6116a53ac5f77c9146991b6452d6e3c696 also contains changes from main that are outside this release.

## Evidence before merge

[Local build, lint and test summary](checks.txt) · [GitHub validation](https://github.com/sgwalton87/playbook-platform/actions/runs/49199550590) · [Public browser QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49199550483) · [Source comparison and gate decision](gate.txt)

[Browser checks](browser.txt) verified login redirects on a local production build. Isolated route components rendered with fixture data produced the screenshots below. Signed-in production behavior remains unverified.

| Feature | Phone | Desktop |
| --- | --- | --- |
| Accept and undo recommendations | [390](recommendations-390.png) | [1280](recommendations-1280.png) |
| Scholarship safety checklist | [390](scholarships-390.png) | [1280](scholarships-1280.png) |
| Mentor fit checklist | [390](mentor-connect-390.png) | [1280](mentor-connect-1280.png) |
| Scenario Lab estimate explanation | [390](intelligence-platform-390.png) | [1280](intelligence-platform-1280.png) |

## Operator steps for this release only

From a Playbook checkout with the commits in the manifest fetched, set PBOS to the absolute path of this PBOS-CORE checkout. For browser checks, build the candidate and serve it locally on port 4197. Use Chromium with Playwright and esbuild installed.

```sh
node "$PBOS/scripts/genesis-local/release-browser.mjs" http://127.0.0.1:4197 ./local-evidence
git fetch origin main
node "$PBOS/scripts/genesis-local/release-gate.mjs" "$PBOS/docs/operations/genesis-proposals/four-ui/release.json"
```

The gate emits a Vercel deployment request only after approval, successful checks and a matching merge. It makes no deployment calls. Stop on a nonzero exit. Confirm app.playbookseriesinc.org still serves the baseline and record the active rollback deployment. Verify included usage covers the release before submitting the exact request to the existing Vercel project. Stop if extra spending is required or uncertain. Keep automatic deployments disabled.

After deployment verify the alias, deployment state and candidate SHA. Follow the signed-in feature checks in docs/releases/PBOS_FOUR_UI.md in Playbook. If those fail, restore the previous verified deployment and recheck the alias.
