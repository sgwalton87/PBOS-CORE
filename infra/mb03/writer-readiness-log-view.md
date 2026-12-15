# Staging writer receipt access

The protected GitHub workflow reads Cloud Logging through the staging deployer.
Use the existing global `_Default` bucket in `pbos-genesis-staging`. The reviewed
view name is `mb03-writer-readiness-stdout`. Use this complete filter:

```text
source("projects/pbos-genesis-staging") AND resource.type="cloud_run_job" AND resource.labels.job_name="pbos-mb03-playbook-readiness" AND resource.labels.location="us-west1" AND log_id("run.googleapis.com/stdout")
```

Provisioning requires separate staging IAM authorization. Read back the view
filter before binding `roles/logging.viewAccessor` on this view to
`serviceAccount:pbos-github-deployer@pbos-genesis-staging.iam.gserviceaccount.com`.
This makes the readiness job's stdout visible to that identity. Reject a
different filter or principal. The controller and its secret bindings need no
update. [Google Cloud log view configuration](https://docs.cloud.google.com/logging/docs/logs-views)

After integration and protected approval, select `inspect-completed` in
`mb03-playbook-controller-image.yml`, supply writer manifest SHA-256
`4193f009fe11cd68e1f6742ac510546a50e28872bdb1d7737ecec6d831125de8`, and
leave the other inputs empty. This mode checks the original execution
`pbos-mb03-playbook-readiness-7n7kz`, its version 5 secret reference, the job
history and its provider receipt. It only reads metadata and logs. It requires
no active writer token. Acceptance is a receipt for that exact execution
with status `RECOVERY_WRITER_GRANT_VERIFIED` and `missionExecutionAuthorized=false`.
