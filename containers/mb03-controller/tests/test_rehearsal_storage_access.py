import json
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from pathlib import Path
from urllib.parse import quote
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
REVIEWED_GENERATION = "1733340004123456"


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

    def test_policy_plan_holds_while_another_attempt_still_has_runtime_writes(self):
        previous = access.storage_access_plan(NEIGHBOR)["proposedBucketBindings"]
        for entry in previous:
            for member in (f"serviceAccount:{PRINCIPAL}", "allAuthenticatedUsers", "allUsers"):
                with self.subTest(bucket=entry["bucket"], member=member, role=entry["binding"]["role"]):
                    grant = {**entry["binding"], "members": [member]}
                    policies = [self.policy_snapshot(bucket, version=3,
                                bindings=[grant] if bucket == entry["bucket"] else []) for bucket in (DATA, JOURNAL)]
                    with self.assertRaisesRegex(access.HandoffError, "another rehearsal attempt"):
                        access.prepare_bucket_policies(access.storage_access_plan(ATTEMPT), *policies)

    def test_renamed_neighbor_grant_is_detected_and_unrelated_principal_is_preserved(self):
        entry = access.storage_access_plan(NEIGHBOR)["proposedBucketBindings"][0]["binding"]
        renamed = {**entry, "condition": {**entry["condition"], "title": "custom-title"}}
        data = self.policy_snapshot(DATA, version=3, bindings=[renamed])
        journal = self.policy_snapshot(JOURNAL)
        with self.assertRaisesRegex(access.HandoffError, "another rehearsal attempt"):
            access.prepare_bucket_policies(self.plan, data, journal)
        other = {**entry, "members": ["group:other@example.invalid"]}
        data = self.policy_snapshot(DATA, version=3, bindings=[other])
        result = access.prepare_bucket_policies(self.plan, data, journal)
        self.assertEqual(result["proposedPolicies"][0]["policy"]["bindings"][0], other)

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
        self.assertEqual(result["inspectionScope"], "BUCKET_CONTEXT_POLICY_TROUBLESHOOTER")
        self.assertFalse(result["effectiveObjectWriteVerified"])
        self.assertEqual(result["effectiveObjectWriteProofRequired"], "PROVIDER_NATIVE_RUNTIME_PRINCIPAL_RECEIPT")
        self.assertEqual(result["executionGate"], "BLOCKED_PENDING_EFFECTIVE_OBJECT_WRITE_PROOF")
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


class RehearsalObjectStateTest(unittest.TestCase):
    def setUp(self):
        self.plan = access.storage_access_plan(ATTEMPT, NEIGHBOR)
        self.buckets = {bucket: {
            "kind": "storage#bucket", "name": bucket, "projectNumber": "211508256780",
            "iamConfiguration": {"publicAccessPrevention": "enforced", "uniformBucketLevelAccess": {"enabled": True}},
            "softDeletePolicy": {"retentionDurationSeconds": "604800"},
        } for bucket in (DATA, JOURNAL)}
        self.buckets[JOURNAL]["retentionPolicy"] = {"isLocked": True, "retentionPeriod": "31536000"}
        self.seed = self.object_metadata(DATA, STATE)
        self.objects = {(DATA, STATE): self.seed, (DATA, LOCK): None, (JOURNAL, RESERVATION): None}
        self.bucket_reader = Mock(side_effect=self.read_bucket)
        self.object_reader = Mock(side_effect=self.read_object)

    def object_metadata(self, bucket, key):
        return {"kind": "storage#object", "bucket": bucket, "name": key, "generation": REVIEWED_GENERATION}

    def read_bucket(self, *args):
        command, resource, flags = args[:3], args[3], args[4:]
        self.assertEqual(command, ("storage", "buckets", "describe"))
        self.assertIn(resource, (f"gs://{DATA}", f"gs://{JOURNAL}"))
        self.assertEqual(flags, ("--raw",))
        return self.buckets[resource.removeprefix("gs://")]

    def read_object(self, bucket, key):
        record = self.objects[(bucket, key)]
        if isinstance(record, access.HandoffError):
            raise record
        return record

    def inspect(self):
        return access.inspect_object_state(self.plan, REVIEWED_GENERATION,
                                           read=self.bucket_reader, read_object=self.object_reader)

    def assertBlocked(self, result, reason):
        self.assertFalse(result["objectsMatchReview"])
        self.assertTrue(any(reason in blocker.lower() for blocker in result["blockers"]), result["blockers"])
        self.assertFalse(result["rehearsalExecutionAuthorized"])
        self.assertFalse(result["missionExecutionAuthorized"])

    def test_reads_only_both_bucket_metadata_and_three_exact_live_object_names(self):
        result = self.inspect()
        self.assertEqual(result["status"], "REHEARSAL_STORAGE_OBJECTS_INSPECTED")
        self.assertTrue(result["objectsMatchReview"])
        self.assertEqual(result["blockers"], [])
        self.assertEqual(result["stateGeneration"], REVIEWED_GENERATION)
        self.assertFalse(result["lockPresent"])
        self.assertFalse(result["journalReservationPresent"])
        self.assertFalse(result["rehearsalExecutionAuthorized"])
        self.assertFalse(result["missionExecutionAuthorized"])
        self.assertCountEqual([call.args for call in self.bucket_reader.call_args_list], [
            ("storage", "buckets", "describe", f"gs://{DATA}", "--raw"),
            ("storage", "buckets", "describe", f"gs://{JOURNAL}", "--raw"),
        ])
        self.assertCountEqual([call.args for call in self.object_reader.call_args_list], [
            (DATA, STATE), (DATA, LOCK), (JOURNAL, RESERVATION),
        ])

    def test_rejects_bucket_metadata_for_foreign_project_bucket_and_access_mode(self):
        for bucket in (DATA, JOURNAL):
            for fields in ({"name": bucket + "-other"}, {"projectNumber": "204920004925"},
                           {"iamConfiguration": {"uniformBucketLevelAccess": {"enabled": False}}}):
                with self.subTest(bucket=bucket, fields=fields), \
                        patch.dict(self.buckets, {bucket: {**self.buckets[bucket], **fields}}), \
                        self.assertRaises(access.HandoffError):
                    self.inspect()

    def test_holds_for_missing_or_different_reviewed_seed_generation(self):
        with patch.dict(self.objects, {(DATA, STATE): None}):
            missing = self.inspect()
        self.assertBlocked(missing, "state")
        self.assertIsNone(missing["stateGeneration"])

        different = "1733340004123457"
        with patch.dict(self.objects, {(DATA, STATE): {**self.seed, "generation": different}}):
            mismatch = self.inspect()
        self.assertBlocked(mismatch, "generation")
        self.assertEqual(mismatch["stateGeneration"], different)

    def test_holds_when_a_live_lock_or_journal_reservation_already_exists(self):
        for slot, bucket, key, reason in (("lockPresent", DATA, LOCK, "lock"),
                                          ("journalReservationPresent", JOURNAL, RESERVATION, "reservation")):
            with self.subTest(key=key), patch.dict(self.objects, {(bucket, key): self.object_metadata(bucket, key)}):
                result = self.inspect()
                self.assertBlocked(result, reason)
                self.assertTrue(result[slot])
                self.assertEqual(result["stateGeneration"], REVIEWED_GENERATION)

    def test_keeps_provider_denials_inconclusive_for_all_three_exact_objects(self):
        denial = access.HandoffError("Cannot verify exact object (HTTP 403)")
        for object_id in tuple(self.objects):
            with self.subTest(object_id=object_id), patch.dict(self.objects, {object_id: denial}), \
                    self.assertRaisesRegex(access.HandoffError, "HTTP 403"):
                self.inspect()

    def test_holds_for_data_bucket_default_event_hold_even_with_versioning(self):
        settings = {**self.buckets[DATA], "versioning": {"enabled": True}, "defaultEventBasedHold": True}
        with patch.dict(self.buckets, {DATA: settings}):
            self.assertBlocked(self.inspect(), "hold")

    def test_holds_for_retention_on_new_state_and_locks_without_object_versioning(self):
        settings = {**self.buckets[DATA], "retentionPolicy": {"retentionPeriod": "3600"}}
        with patch.dict(self.buckets, {DATA: settings}):
            self.assertBlocked(self.inspect(), "retention")

    def test_holds_for_requester_pays_on_either_bucket(self):
        for bucket in (DATA, JOURNAL):
            settings = {**self.buckets[bucket], "billing": {"requesterPays": True}}
            with self.subTest(bucket=bucket), patch.dict(self.buckets, {bucket: settings}), \
                    self.assertRaisesRegex(access.HandoffError, "Requester Pays.*billing access"):
                self.inspect()
        self.object_reader.assert_not_called()

    def test_holds_for_existing_seed_holds_even_with_versioning(self):
        settings = {**self.buckets[DATA], "versioning": {"enabled": True}}
        for field in ("eventBasedHold", "temporaryHold"):
            with self.subTest(field=field), patch.dict(self.buckets, {DATA: settings}), \
                    patch.dict(self.objects, {(DATA, STATE): {**self.seed, field: True}}):
                self.assertBlocked(self.inspect(), "hold")

    def test_checks_both_seed_retention_timestamps_and_accounts_for_object_versioning(self):
        future = "2099-01-01T00:00:00.000Z"
        past = "2000-01-01T00:00:00Z"
        for fields in ({"retentionExpirationTime": future},
                       {"retention": {"mode": "Locked", "retainUntilTime": future}}):
            with self.subTest(fields=fields), patch.dict(self.objects, {(DATA, STATE): {**self.seed, **fields}}):
                self.assertBlocked(self.inspect(), "retention")
                settings = {**self.buckets[DATA], "versioning": {"enabled": True},
                            "retentionPolicy": {"retentionPeriod": "3600"}}
                with patch.dict(self.buckets, {DATA: settings}):
                    self.assertTrue(self.inspect()["objectsMatchReview"])

        with patch.dict(self.objects, {(DATA, STATE): {**self.seed, "retentionExpirationTime": past,
                                                       "retention": {"mode": "Locked", "retainUntilTime": past}}}):
            self.assertTrue(self.inspect()["objectsMatchReview"])

    def test_cli_object_inspection_uses_local_identity_and_propagates_failed_readiness(self):
        args = ["rehearsal_storage_access.py", "--attempt-nonce", ATTEMPT, "--inspect-objects", REVIEWED_GENERATION]
        with patch.object(sys, "argv", args), patch("builtins.print") as display, \
                patch.object(access, "preflight_access_token", return_value="test-token") as token, \
                patch.object(access, "inspect_object_state", return_value={"objectsMatchReview": False}) as inspect:
            self.assertEqual(access.main(), 1)
        token.assert_called_once_with()
        self.assertEqual(inspect.call_args.args, (access.storage_access_plan(ATTEMPT), REVIEWED_GENERATION))
        self.assertEqual(inspect.call_args.kwargs["read_object"].keywords, {"token": "test-token"})
        self.assertEqual(json.loads(display.call_args.args[0]), {"objectsMatchReview": False})

    def test_before_signing_requires_an_empty_package_destination(self):
        def inspect():
            return access.inspect_object_state(self.plan, REVIEWED_GENERATION, before_signing=True,
                                               read=self.bucket_reader, read_object=self.object_reader)
        for package in (None, self.object_metadata(DATA, PACKAGE)):
            with self.subTest(package=package), patch.dict(self.objects, {(DATA, PACKAGE): package}):
                result = inspect()
                self.assertEqual(result["packagePresent"], package is not None)
                self.assertEqual(result["packageGeneration"], REVIEWED_GENERATION if package else None)
                if package:
                    self.assertBlocked(result, "package already exists")
                else:
                    self.assertTrue(result["objectsMatchReview"])
                self.assertFalse(result["missionExecutionAuthorized"])
                self.assertFalse(result["rehearsalExecutionAuthorized"])
        with patch.dict(self.objects, {(DATA, PACKAGE): access.HandoffError("HTTP 403")}), self.assertRaisesRegex(access.HandoffError, "HTTP 403"):
            inspect()

    def test_pre_sign_inspection_applies_live_journal_protection_requirements(self):
        def check(bucket, changed):
            with patch.dict(self.buckets, {bucket: {**self.buckets[bucket], **changed}}):
                return access.inspect_object_state(self.plan, REVIEWED_GENERATION, before_signing=True,
                                                   read=self.bucket_reader, read_object=self.object_reader)

        with patch.dict(self.objects, {(DATA, PACKAGE): None}):
            for bucket in (DATA, JOURNAL):
                policy = {**self.buckets[bucket]["iamConfiguration"], "publicAccessPrevention": "inherited"}
                self.assertBlocked(check(bucket, {"iamConfiguration": policy}), "public access prevention")
            for retention in (None, {}, {"isLocked": False, "retentionPeriod": "31536000"},
                              {"isLocked": True, "retentionPeriod": "31535999"},
                              {"isLocked": True, "retentionPeriod": "Infinity"}):
                with self.subTest(retention=retention):
                    self.assertBlocked(check(JOURNAL, {"retentionPolicy": retention}), "locked retention")
            for lifecycle in (None, {"rule": None}, {"rule": [{"action": {"type": "Delete"}}]}):
                with self.subTest(lifecycle=lifecycle):
                    self.assertBlocked(check(JOURNAL, {"lifecycle": lifecycle}), "lifecycle")
            for lifecycle in ({}, {"rule": []}):
                result = check(JOURNAL, {"lifecycle": lifecycle,
                    "retentionPolicy": {"isLocked": True, "retentionPeriod": "31536001"}})
                self.assertTrue(result["objectsMatchReview"])
                self.assertFalse(result["rehearsalExecutionAuthorized"])

    def test_cli_before_signing_checks_package_and_exits_nonzero_if_occupied(self):
        args = ["tool", "--attempt-nonce", ATTEMPT, "--inspect-before-signing", REVIEWED_GENERATION]
        with patch.object(sys, "argv", args), patch("builtins.print"), patch.object(access, "preflight_access_token", return_value="fixture"), \
                patch.object(access, "inspect_object_state", return_value={"objectsMatchReview": False}) as inspect:
            self.assertEqual(access.main(), 1)
        self.assertTrue(inspect.call_args.kwargs["before_signing"])

    def test_successful_http_response_requires_a_metadata_object(self):
        for body in (b"null", b"[]", b"false"):
            with self.subTest(body=body), patch.object(access.http.client, "HTTPSConnection") as connect, \
                    self.assertRaisesRegex(access.HandoffError, "Expected Cloud Storage metadata object"):
                response = connect.return_value.getresponse.return_value
                response.status = 200
                response.read.return_value = body
                access.read_object_metadata(DATA, LOCK, token="fixture-token")

    def test_http_reads_only_exact_object_metadata_and_confirms_specific_absence(self):
        not_found = {"error": {"code": 404, "message": f"No such object: {DATA}/{LOCK}"}}
        for key, code, body, expected in ((STATE, 200, self.seed, self.seed), (LOCK, 404, not_found, None)):
            with self.subTest(key=key), patch.object(access.http.client, "HTTPSConnection") as connect:
                connection = connect.return_value
                response = connection.getresponse.return_value
                response.status = code
                response.read.return_value = json.dumps(body).encode()
                self.assertEqual(access.read_object_metadata(DATA, key, token="fixture-token"), expected)
                connect.assert_called_once_with("storage.googleapis.com", timeout=20)
                connection.request.assert_called_once_with("GET",
                    f"/storage/v1/b/{DATA}/o/{quote(key, safe='')}?fields=bucket,name,generation,eventBasedHold,"
                    "temporaryHold,retentionExpirationTime,retention", headers={"Authorization": "Bearer fixture-token"})
                connection.close.assert_called_once_with()

    def test_http_denial_redirect_or_unrelated_not_found_never_establishes_absence(self):
        not_found = json.dumps({"error": {"code": 404, "message": f"No such object: {DATA}/{LOCK}-other"}}).encode()
        for code, body, message in ((403, b"denied", "HTTP 403"), (302, b"redirect", "HTTP 302"),
                                    (404, not_found, "did not confirm absence")):
            with self.subTest(code=code), patch.object(access.http.client, "HTTPSConnection") as connect, \
                    self.assertRaisesRegex(access.HandoffError, message):
                response = connect.return_value.getresponse.return_value
                response.status = code
                response.read.return_value = body
                access.read_object_metadata(DATA, LOCK, token="fixture-token")
