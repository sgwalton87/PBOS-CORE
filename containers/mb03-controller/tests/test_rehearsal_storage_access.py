import json
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rehearsal_storage_access as access


ATTEMPT = "d9ca1596-d6ec-4c70-b1be-de6f0861bdd6"
NEIGHBOR = "fe459ed7-a16f-408f-b870-64db012dd8f0"
DATA = "pbos-genesis-staging-mb03-rehearsal"
JOURNAL = "pbos-genesis-staging-mb03-rehearsal-journal"
PROJECT = "pbos-genesis-staging"
PRINCIPAL = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com"
STATE = f"rehearsals/{ATTEMPT}/state/genesis-state.json"
LOCK = STATE + ".lock"
PACKAGE = f"rehearsals/{ATTEMPT}/state/mission.json"
EVIDENCE = f"rehearsals/{ATTEMPT}/evidence/"
RESERVATION = f"pbos-dispatch/rehearsals/{ATTEMPT}"
DIGEST_FIXTURE = "0" * 64
CREATE = "storage.objects.create"
DELETE = "storage.objects.delete"
READ = "storage.objects.get"
BUCKET_READ = "storage.buckets.get"


class RehearsalStorageAccessTest(unittest.TestCase):
    def setUp(self):
        self.plan = access.storage_access_plan(ATTEMPT, NEIGHBOR)

    def read_view(self, *args):
        if args[0] == "storage":
            self.assertIn(args, [("storage", "buckets", "describe", f"gs://{bucket}", "--raw")
                                 for bucket in (DATA, JOURNAL)])
            return {"name": args[3].removeprefix("gs://"), "projectNumber": "211508256780",
                    "iamConfiguration": {"uniformBucketLevelAccess": {"enabled": True}}}

        self.assertEqual(args[:3], ("policy-intelligence", "troubleshoot-policy", "iam"))
        bucket = args[3].removeprefix("//storage.googleapis.com/projects/_/buckets/")
        self.assertIn(bucket, (DATA, JOURNAL))
        options = dict(arg.split("=", 1) for arg in args[4:])
        self.assertEqual(options["--principal-email"], PRINCIPAL)
        context = {"request": {"receiveTime": options["--request-time"].replace("Z", ".000Z")}}
        expected_options = {"--principal-email", "--request-time", "--permission"}
        key = None
        if "--resource-name" in options:
            prefix = f"projects/_/buckets/{bucket}/objects/"
            self.assertTrue(options["--resource-name"].startswith(prefix))
            key = options["--resource-name"].removeprefix(prefix)
            self.assertEqual(options["--resource-type"], "storage.googleapis.com/Object")
            self.assertEqual(options["--resource-service"], "storage.googleapis.com")
            expected_options |= {"--resource-name", "--resource-type", "--resource-service"}
            context["resource"] = {name: options[f"--resource-{name}"] for name in ("name", "type", "service")}
        self.assertEqual(set(options), expected_options)
        permission = options["--permission"]
        case, = [entry for entry in self.plan["checks"] if (entry["bucket"], entry["object"], entry["permission"]) ==
                 (bucket, key, permission)]
        return {"overallAccessState": case["expected"], "accessTuple": {"principal": PRINCIPAL,
                "fullResourceName": args[3], "permission": permission, "conditionContext": context}}

    def test_plans_only_exact_mutable_state_objects_and_create_only_outputs(self):
        self.assertEqual(self.plan["runtimePrincipal"], PRINCIPAL)
        self.assertEqual(self.plan["attemptNonce"], ATTEMPT)
        self.assertEqual(self.plan["neighborAttemptNonce"], NEIGHBOR)
        state_role = f"projects/{PROJECT}/roles/pbosMb03RehearsalStateWriter"
        creator_role = f"projects/{PROJECT}/roles/pbosMb03RehearsalObjectCreator"
        self.assertEqual(self.plan["proposedRolePermissions"], {state_role: [CREATE, DELETE], creator_role: [CREATE]})
        data_objects = f"projects/_/buckets/{DATA}/objects/"
        journal_object = f"projects/_/buckets/{JOURNAL}/objects/{RESERVATION}"
        expected_bindings = [(DATA, state_role,
                              f"resource.name == '{data_objects}{STATE}' || resource.name == '{data_objects}{LOCK}'"),
                             (DATA, creator_role, f"resource.name.startsWith('{data_objects}{EVIDENCE}')"),
                             (JOURNAL, creator_role, f"resource.name == '{journal_object}'")]
        self.assertEqual(len(self.plan["proposedBucketBindings"]), len(expected_bindings))
        for entry, (bucket, role, scope) in zip(self.plan["proposedBucketBindings"], expected_bindings):
            with self.subTest(bucket=bucket, role=role):
                self.assertEqual(entry["bucket"], bucket)
                self.assertEqual(entry["binding"]["role"], role)
                self.assertEqual(entry["binding"]["members"], [f"serviceAccount:{PRINCIPAL}"])
                self.assertEqual(entry["binding"]["condition"]["expression"],
                                 f"resource.type == 'storage.googleapis.com/Object' && ({scope})")
        self.assertFalse(self.plan["rehearsalExecutionAuthorized"])
        self.assertFalse(self.plan["missionExecutionAuthorized"])

    def test_checks_expected_reads_writes_and_neighboring_denials(self):
        checks = [(entry["bucket"], entry["object"], entry["permission"], entry["expected"])
                  for entry in self.plan["checks"]]
        evidence = EVIDENCE + DIGEST_FIXTURE
        allowed = [(DATA, STATE, READ), (DATA, STATE, CREATE), (DATA, STATE, DELETE), (DATA, LOCK, CREATE),
                   (DATA, LOCK, DELETE), (DATA, PACKAGE, READ), (DATA, evidence, READ), (DATA, evidence, CREATE),
                   (JOURNAL, None, BUCKET_READ), (JOURNAL, RESERVATION, CREATE)]
        neighbor_state = f"rehearsals/{NEIGHBOR}/state/genesis-state.json"
        denied = [(DATA, PACKAGE, CREATE), (DATA, PACKAGE, DELETE), (DATA, LOCK + "-other", CREATE),
                  (DATA, EVIDENCE.removesuffix("/") + "-other/" + DIGEST_FIXTURE, CREATE), (DATA, evidence, DELETE),
                  (JOURNAL, RESERVATION, READ), (JOURNAL, RESERVATION, DELETE), (JOURNAL, RESERVATION + "-other", CREATE),
                  (DATA, neighbor_state, CREATE), (DATA, neighbor_state, DELETE),
                  (DATA, neighbor_state + ".lock", CREATE), (DATA, neighbor_state + ".lock", DELETE),
                  (DATA, f"rehearsals/{NEIGHBOR}/evidence/{DIGEST_FIXTURE}", CREATE),
                  (JOURNAL, f"pbos-dispatch/rehearsals/{NEIGHBOR}", CREATE)]
        self.assertCountEqual(checks, [(*case, "CAN_ACCESS") for case in allowed] + [(*case, "CANNOT_ACCESS") for case in denied])

    def test_refuses_invalid_or_reused_attempt_identity(self):
        for attempt, neighbor in (("../synthetic", NEIGHBOR), (ATTEMPT, ATTEMPT), (ATTEMPT, "invalid")):
            with self.subTest(attempt=attempt, neighbor=neighbor), self.assertRaisesRegex(access.HandoffError, "attempt UUID"):
                access.storage_access_plan(attempt, neighbor)

    def test_refuses_bucket_overlap_with_mission_or_between_data_and_journal(self):
        rehearsal = {"bucket": DATA, "journalBucket": JOURNAL}
        mission = {"bucket": "pbos-genesis-staging-mb03-execution-state", "journalBucket": "pbos-genesis-staging-mb03-dispatch-journal"}
        for routes, protected in ((rehearsal, {**mission, "bucket": DATA}),
                                  (rehearsal, {**mission, "journalBucket": JOURNAL}),
                                  ({**rehearsal, "journalBucket": DATA}, mission)):
            with self.subTest(routes=routes, protected=protected), \
                    patch.object(access, "controller_storage_routes", side_effect=[routes, protected]), \
                    self.assertRaisesRegex(access.HandoffError, "separate mission, rehearsal, and journal buckets"):
                access.storage_access_plan(ATTEMPT, NEIGHBOR)

    def policy_snapshot(self, bucket, *, version=1, bindings=()):
        return {"kind": "storage#policy", "resourceId": f"projects/_/buckets/{bucket}",
                "version": version, "etag": f"etag-{bucket}=", "bindings": list(bindings)}

    def test_prepares_both_policies_preserving_existing_bindings_and_etags(self):
        reader = {"role": "roles/storage.objectViewer", "members": [f"serviceAccount:{PRINCIPAL}"]}
        operator = {"role": "roles/storage.objectViewer", "members": ["group:operators@example.invalid"],
                    "condition": {"title": "operator-temporary", "expression": "request.time < timestamp('2030-01-01T00:00:00Z')",
                                  "description": "Preserve the approved condition"}}
        data = self.policy_snapshot(DATA, version=3, bindings=[reader, operator])
        journal = self.policy_snapshot(JOURNAL, bindings=[reader])
        result = access.prepare_bucket_policies(self.plan, data, journal)
        self.assertEqual(result["status"], "REHEARSAL_STORAGE_POLICIES_PREPARED")
        self.assertEqual(result["checks"], self.plan["checks"])
        self.assertFalse(result["rehearsalExecutionAuthorized"])
        self.assertFalse(result["missionExecutionAuthorized"])
        self.assertEqual(data["bindings"], [reader, operator])
        self.assertEqual(journal["bindings"], [reader])
        for proposal, snapshot, bucket in zip(result["proposedPolicies"], (data, journal), (DATA, JOURNAL), strict=True):
            with self.subTest(bucket=bucket):
                additions = [entry["binding"] for entry in self.plan["proposedBucketBindings"] if entry["bucket"] == bucket]
                self.assertEqual(proposal["bucket"], bucket)
                self.assertEqual(proposal["addedBindings"], additions)
                self.assertEqual(proposal["policy"], {**snapshot, "version": 3, "bindings": snapshot["bindings"] + additions})
                self.assertEqual(proposal["baselinePolicySha256"], access.digest(snapshot))
                self.assertEqual(proposal["proposedPolicySha256"], access.digest(proposal["policy"]))

    def test_leaves_matching_policy_unchanged_and_preserves_metadata(self):
        additions = [entry["binding"] for entry in self.plan["proposedBucketBindings"] if entry["bucket"] == DATA]
        first = {**additions[0], "condition": {**additions[0]["condition"], "description": "Reviewed earlier"}}
        snapshot = self.policy_snapshot(DATA, version=3, bindings=[first, additions[1]])
        result = access.prepare_bucket_policy(DATA, snapshot, additions)
        self.assertEqual(result["addedBindings"], [])
        self.assertEqual(result["policy"], snapshot)
        self.assertEqual(result["proposedPolicySha256"], result["baselinePolicySha256"])

    def test_holds_wrong_bucket_incomplete_snapshot_and_hidden_conditions(self):
        addition = self.plan["proposedBucketBindings"][0]["binding"]
        snapshot = self.policy_snapshot(DATA)
        hidden = {"role": "roles/storage.objectViewer_withcond_abc123", "members": [f"serviceAccount:{PRINCIPAL}"]}
        for invalid, detail in ((self.policy_snapshot(JOURNAL), "snapshot"),
                                ({**snapshot, "etag": ""}, "etag"),
                                ({**snapshot, "version": True}, "complete IAM policy"),
                                ({**snapshot, "bindings": [hidden]}, "version-3 policy"),
                                ({**snapshot, "bindings": [addition]}, "conditional IAM binding")):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(access.HandoffError, detail):
                access.prepare_bucket_policy(DATA, invalid, [addition])

    def test_holds_conflicting_title_and_unconditional_rehearsal_grants(self):
        addition = self.plan["proposedBucketBindings"][0]["binding"]
        conflict = {**addition, "condition": {**addition["condition"], "expression": "true"}}
        snapshot = self.policy_snapshot(DATA, version=3, bindings=[conflict])
        with self.assertRaisesRegex(access.HandoffError, "conflicts with an existing binding"):
            access.prepare_bucket_policy(DATA, snapshot, [addition])
        for member in (*addition["members"], "allUsers", "allAuthenticatedUsers"):
            with self.subTest(member=member), self.assertRaisesRegex(access.HandoffError, "unconditional grant"):
                binding = {"role": addition["role"], "members": [member]}
                access.prepare_bucket_policy(DATA, self.policy_snapshot(DATA, bindings=[binding]), [addition])

    def test_command_uses_both_policy_files_without_contacting_gcloud(self):
        args = ["rehearsal_storage_access.py", "--attempt-nonce", ATTEMPT, "--neighbor-attempt-nonce", NEIGHBOR]
        with TemporaryDirectory() as directory:
            data, journal = Path(directory) / "data.json", Path(directory) / "journal.json"
            data.write_text(json.dumps(self.policy_snapshot(DATA)), encoding="utf-8")
            journal.write_text(json.dumps(self.policy_snapshot(JOURNAL)), encoding="utf-8")
            with patch.object(sys, "argv", args + ["--data-policy", str(data), "--journal-policy", str(journal)]), \
                    patch("builtins.print") as print_output, patch.object(access, "inspect_storage_access") as inspect:
                self.assertEqual(access.main(), 0)
                inspect.assert_not_called()
                self.assertEqual(json.loads(print_output.call_args.args[0])["status"], "REHEARSAL_STORAGE_POLICIES_PREPARED")

    def test_completes_matching_object_and_bucket_policy_inspection(self):
        reader = Mock(side_effect=self.read_view)
        result = access.inspect_storage_access(self.plan, reader)
        self.assertEqual(result["status"], "REHEARSAL_STORAGE_IAM_INSPECTED")
        self.assertTrue(result["matchesExpected"])
        self.assertFalse(result["rehearsalExecutionAuthorized"])
        self.assertFalse(result["missionExecutionAuthorized"])
        self.assertEqual(result["checks"], [{**case, "observed": case["expected"], "matches": True}
                                           for case in self.plan["checks"]])
        self.assertEqual(reader.call_count, len(self.plan["checks"]) + 2)
        times = {arg for call in reader.call_args_list for arg in call.args if arg.startswith("--request-time=")}
        self.assertEqual(times, {f"--request-time={result['evaluatedAt']}"})

    def test_holds_denial_broad_access_and_inconclusive_result(self):
        permitted = self.plan["checks"][0]
        denied = next(case for case in self.plan["checks"] if case["expected"] == "CANNOT_ACCESS")
        for case, observed, errors in ((permitted, "CANNOT_ACCESS", []), (denied, "CAN_ACCESS", []),
                                       (permitted, "UNKNOWN_INFO", []), (denied, "UNKNOWN_CONDITIONAL", []),
                                       (permitted, "INVALID", []), (permitted, "CAN_ACCESS", [{"code": 7}])):
            with self.subTest(case=case, observed=observed, errors=errors):
                def read(*args):
                    reply = self.read_view(*args)
                    if args[0] != "storage":
                        reply.update(overallAccessState=observed, errors=errors)
                    return reply

                result = access.inspect_storage_access({**self.plan, "checks": [case]}, read)
                self.assertFalse(result["matchesExpected"])
                self.assertFalse(result["checks"][0]["matches"])
                self.assertEqual(result["checks"][0]["observed"], "UNAVAILABLE" if observed == "INVALID" else observed)

    def test_rejects_wrong_resource_principal_permission_and_evaluation_time(self):
        case = self.plan["checks"][0]
        for change in (lambda view: view.update(principal="another@example.invalid"),
                       lambda view: view.update(fullResourceName=view["fullResourceName"] + "-other"),
                       lambda view: view.update(permission=DELETE),
                       lambda view: view["conditionContext"]["resource"].update(name=STATE + "-other"),
                       lambda view: view["conditionContext"]["request"].update(receiveTime="2025-12-04T12:00:00Z")):
            with self.subTest(change=change):
                def read(*args):
                    reply = self.read_view(*args)
                    if args[0] != "storage":
                        change(reply["accessTuple"])
                    return reply

                with self.assertRaisesRegex(access.HandoffError, "does not match"):
                    access.inspect_storage_access({**self.plan, "checks": [case]}, read)

    def test_wrong_project_or_non_ubla_bucket_stops_before_iam_checks(self):
        for fields in ({"projectNumber": "204920004925"},
                       {"iamConfiguration": {"uniformBucketLevelAccess": {"enabled": False}}}):
            with self.subTest(fields=fields):
                def read(*args):
                    return {**self.read_view(*args), **fields}

                reader = Mock(side_effect=read)
                with self.assertRaisesRegex(access.HandoffError, "uniform bucket-level access"):
                    access.inspect_storage_access(self.plan, reader)
                reader.assert_called_once_with("storage", "buckets", "describe", f"gs://{DATA}", "--raw")

    def test_gcloud_metadata_command_uses_fixed_project_and_machine_output(self):
        command = ("storage", "buckets", "describe", f"gs://{DATA}", "--raw")
        with patch.object(access.subprocess, "check_output", return_value=json.dumps({"name": DATA}).encode()) as run:
            self.assertEqual(access.read_gcloud(*command), {"name": DATA})
        run.assert_called_once_with(["gcloud", *command, "--project", PROJECT, "--format=json"],
                                    timeout=25, stderr=subprocess.DEVNULL)
