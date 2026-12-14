# Community Partner verification documents

[PR #357](https://github.com/sgwalton87/playbook-platform/pull/357) · [Phone preview](community-390.png) · [Desktop preview](community-1280.png)

These screenshots show the proposed fix with a sample account. They contain no applicant documents. The preview substitutes a local document service. It demonstrates the interaction and does not certify production availability.

## Production release

[Open verification documents](https://app.playbookseriesinc.org/community-partner-os#organization-documents) · [Merge](https://github.com/sgwalton87/playbook-platform/commit/73dcd1a4c2a3d1aa5dacbbdac3893cf79a9cdc79) · [Eight-file release](https://github.com/sgwalton87/playbook-platform/compare/cde6b01...19d03e8)

PlaybookNoReply approved the exact head and the owner authorized the isolated deployment. Vercel served 19d03e8 at dpl_EKMz7tsjupmmmCMQFtgXUAmdtcdZ. Supabase applied 20261214170905. Private bucket settings, anonymous denial and the existing independent approval trigger were checked. No real documents were uploaded by Codex. The prior app rollback target is dpl_36T14sme98oUUz541FYyKsxzqdPS. This release excludes #358 and the 37 unrelated file differences.

## Applicant steps

1. Go to [Community Partner OS](https://app.playbookseriesinc.org/community-partner-os). From [My Profile](https://app.playbookseriesinc.org/profile), save any unsaved edits and choose **Open verification documents**.
2. Under **Upload verification documents**, choose a new document confirming the organization, such as registration evidence or official letterhead. Select one PDF, PNG, JPEG or WebP file at a time, up to 5 MB each. Keep student information out of the file.
3. Wait for the private upload confirmation, then select **Submit for another review**. Refresh and confirm the status says pending.

The submitted organization details stay unchanged. This returns a rejected application to independent review. It grants no student access. The review queue is the source of status. No duplicate email is sent.

## Local evidence

The PBOS component check covered empty, invalid file, successful selection, explicit submission and pending states at 375, 390 and 1280 px. Run from PBOS-CORE with a trusted checkout of the reviewed Playbook branch and Chromium available.

```sh
CHROMIUM_PATH=/usr/bin/chromium node scripts/genesis-local/community-upload-check.mjs ../playbook-platform ./preview
```

## Signed-in verification

[Commit 610db68](https://github.com/sgwalton87/playbook-platform/commit/610db689cbecfbecf9149e87a203b5af1fe9a6a3) passed [six checks](https://github.com/sgwalton87/playbook-platform/pull/357/checks), including [database certification](https://github.com/sgwalton87/playbook-platform/actions/runs/49337491419) and [isolated profile recovery](https://github.com/sgwalton87/playbook-platform/actions/runs/49337490909). Test 15 of 34 in the Chromium role profile suite used the Community Partner role, named “other” internally. All 34 passed.

The [test steps](https://github.com/sgwalton87/playbook-platform/blob/610db68/tests/acceptance/profile-recovery-roundtrip.spec.ts#L239-L270) seeded a rejected request in an isolated database, opened the profile at 390 px, confirmed submission was disabled, selected a sample PDF through the private uploader and submitted the request. After reload, the database showed identity and service scope pending. The disposable file and account were cleaned up. No real account, student access or production state was changed.

The single-PR release candidate built locally from production cde6b01. All eight files matched the reviewed source. The production rollout requires the migration first. Rollback instructions are in [the release notes](https://github.com/sgwalton87/playbook-platform/blob/610db68/docs/COMMUNITY_DOCUMENT_CORRECTIONS.md).
