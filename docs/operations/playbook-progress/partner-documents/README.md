# Community Partner verification documents

[PR #357](https://github.com/sgwalton87/playbook-platform/pull/357) · [Phone preview](community-390.png) · [Desktop preview](community-1280.png)

These screenshots show the proposed fix with a sample account. They contain no applicant documents. The preview substitutes a local document service. It demonstrates the interaction and does not certify production availability.

## Applicant steps after release

1. Go to [Community Partner OS](https://app.playbookseriesinc.org/community-partner-os). From [My Profile](https://app.playbookseriesinc.org/profile), save any unsaved edits and choose **Open verification documents**.
2. Under **Upload verification documents**, choose a new document confirming the organization, such as registration evidence or official letterhead. Select one PDF, PNG, JPEG or WebP file at a time, up to 5 MB each. Keep student information out of the file.
3. Wait for the private upload confirmation, then select **Submit for another review**. Refresh and confirm the status says pending.

The submitted organization details stay unchanged. This returns a rejected application to independent review. It grants no student access. The review queue is the source of status. No duplicate email is sent.

## Local evidence

The PBOS component check covered empty, invalid file, successful selection, explicit submission and pending states at 375, 390 and 1280 px. Run from PBOS-CORE with a trusted checkout of the reviewed Playbook branch and Chromium available.

```sh
CHROMIUM_PATH=/usr/bin/chromium node scripts/genesis-local/community-upload-check.mjs ../playbook-platform ./preview
```
