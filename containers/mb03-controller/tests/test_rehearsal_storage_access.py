import json
import subprocess
import sys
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
