import base64
import copy
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

CONTROLLER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROLLER))
import rehearsal_controller_rollout as protected_rollout
import rehearsal_execution_manifest as execution_manifest
import rehearsal_execution_preflight as execution_preflight
from rehearsal_gate import execution_credential_versions
import rehearsal_manifest as manifest
import successor_handoff as transition
import test_rehearsal_readiness as readiness_fixture
from test_continuation_review import failed_execution

ATTEMPT = "d4a53f92-b93d-49d9-85db-adfc9b0c5870"
# Public test vector 1 from RFC 8032.
OPERATOR_DER = bytes.fromhex("302a300506032b6570032100" + "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
OPERATOR_FINGERPRINT = hashlib.sha256(OPERATOR_DER).hexdigest()


def public_pem(der):
    return b"-----BEGIN PUBLIC KEY-----\n" + base64.b64encode(der) + b"\n-----END PUBLIC KEY-----\n"


def task(job):
    return job["spec"]["template"]["spec"]["template"]["spec"]


def set_env(container, name, value):
    entry = {"name": name, "value": value}
    for index, current in enumerate(container["env"]):
        if current["name"] == name:
            container["env"][index] = entry
            return
    container["env"].append(entry)


class RehearsalManifestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = CONTROLLER.parents[1] / "infra/mb03/job.signed-mission.review-only.yaml"
        cls.baseline = json.loads(subprocess.check_output(["ruby", "-ryaml", "-rjson", "-e",
            "puts JSON.generate(YAML.safe_load(File.read(ARGV[0])))", str(path)], timeout=10))

        with tempfile.TemporaryDirectory() as directory:
            seed = Path(directory).resolve() / "genesis-state.json"
            output = subprocess.check_output(["node", "--import", "tsx", "pbos/tools/mb03-rehearsal-state.ts",
                                              ATTEMPT, str(seed)], cwd=CONTROLLER.parents[1], timeout=30)
            cls.authority = json.loads(output)["authorityId"]
            cls.seed_bytes = seed.read_bytes()

    def test_inspect_public_key_algorithm_and_separation(self):
        candidate = public_pem(OPERATOR_DER)
        fingerprint = OPERATOR_FINGERPRINT
        report = manifest.inspect_operator_key(self.signed, candidate)
        self.assertEqual(report, {"status": "REHEARSAL_OPERATOR_PUBLIC_KEY_INSPECTED", "operatorPublicKeySha256": fingerprint,
                                  "independentReviewRequired": True, "missionExecutionAuthorized": False})
        for name in ("PBOS_APPROVAL_PUBLIC_KEY_SHA256", "PBOS_PROVIDER_PUBLIC_KEY_SHA256"):
            signed = copy.deepcopy(self.signed)
            set_env(task(signed)["containers"][0], name, fingerprint)
            with self.assertRaisesRegex(manifest.HandoffError, "separately reviewed"):
                manifest.inspect_operator_key(signed, candidate)
        for raw in (OPERATOR_DER.replace(bytes.fromhex("2b6570"), bytes.fromhex("2b656e")),
                    OPERATOR_DER[:-1], OPERATOR_DER + b"x"):
            with self.assertRaisesRegex(manifest.HandoffError, "Ed25519"):
                manifest.inspect_operator_key(self.signed, public_pem(raw))
        historic = (CONTROLLER.parents[1] / "docs/reviews/mb03-staging-signer-rotation-20261130/public.pem").read_bytes()
        with self.assertRaisesRegex(manifest.HandoffError, "separately reviewed"):
            manifest.inspect_operator_key(self.signed, historic)

    def execution_inputs(self):
        return {"writerBotId": 365019426, "writerSecret": {"name": "fixture-rehearsal-writer", "version": "4"},
                "vercelSecret": {"name": "fixture-rehearsal-vercel", "version": "5"}}

    def execution_preflight_fixture(self, *, ack_drill=False):
        readiness = self.render()
        report = readiness["verification"]
        output = execution_manifest.prepare_execution_manifest(readiness["manifest"], report["manifestSha256"],
            self.signed, self.execution_inputs(), reviewed_signed_sha=report["signedConfigSha256"], ack_drill=ack_drill)
        fixture = readiness_fixture.RehearsalReadinessTest()
        fixture.setUp()
        _, _, _, job = fixture.readiness_update_fixture()
        job["spec"] = copy.deepcopy(output["manifest"]["spec"])
        records = [{"name": name, "state": "ENABLED"} for name in output["verification"]["credentialVersions"].values()]
        return output, job, records

    def execution_replacement_fixture(self):
        fixture = readiness_fixture.RehearsalReadinessTest()
        fixture.setUp()
        fixture_image = task(fixture.manifest)["containers"][0]["image"]
        signed = copy.deepcopy(self.signed)
        task(signed)["containers"][0]["image"] = fixture_image
        rendered = manifest.render_rehearsal_job_manifest(signed, self.seed_receipt, self.seed_state, self.render_inputs)
        readiness, review = rendered["manifest"], rendered["verification"]
        readiness_sha, signed_sha = review["manifestSha256"], review["signedConfigSha256"]
        credentials = self.execution_inputs()
        output = execution_manifest.prepare_execution_manifest(readiness, readiness_sha, signed, credentials,
            reviewed_signed_sha=signed_sha, ack_drill=True)

        before = fixture.job
        before["metadata"].update(generation=2, resourceVersion="opaque/accepted+revision=")
        before["status"].update(observedGeneration=2, executionCount=2)
        before["spec"] = copy.deepcopy(readiness["spec"])
        execution = fixture.execution
        execution["metadata"]["labels"]["run.googleapis.com/jobGeneration"] = "2"
        readiness_template = readiness["spec"]["template"]
        execution["metadata"]["annotations"] = copy.deepcopy(readiness_template["metadata"]["annotations"])
        execution["spec"] = copy.deepcopy(readiness_template["spec"])
        executed, = execution["spec"]["template"]["spec"]["containers"]
        executed["image"] = fixture.child
        readiness_container, = task(readiness)["containers"]
        fixture.receipt.update(attemptNonce=ATTEMPT, stateNamespace=self.seed_receipt["namespace"],
                               seedStateSha256=self.seed_receipt["stateSha256"],
                               **readiness_fixture.gate.rehearsal_neon_binding(readiness_container))
        logs = [fixture.entry]
        receipt = readiness_fixture.gate.verify_readiness_execution(readiness, readiness_sha, before, execution, logs, fixture.index)
        acceptance = {"jobUid": receipt["jobUid"], "jobGeneration": 2, "executionCount": 2,
                      "execution": receipt["receipt"]["execution"], "executionUid": receipt["executionUid"],
                      "receiptSha256": receipt["receiptSha256"]}
        return output, {"readiness": readiness, "reviewed_readiness_sha": readiness_sha, "signed": signed,
                        "inputs": credentials, "reviewed_signed_sha": signed_sha, "ack_drill": True,
                        "reviewed_manifest_sha": output["verification"]["manifestSha256"], "before_job": before,
                        "execution": execution, "logs": logs, "controller_index": fixture.index, "acceptance": acceptance}

    def test_execution_replacement_binds_the_accepted_readiness_run_and_current_revision(self):
        output, inputs = self.execution_replacement_fixture()
        originals = copy.deepcopy((output, inputs))
        result = execution_manifest.prepare_execution_replacement(**inputs)
        expected = copy.deepcopy(output["manifest"])
        version = inputs["before_job"]["metadata"]["resourceVersion"]
        expected["metadata"]["resourceVersion"] = version
        self.assertEqual(result["replacement"], expected)
        report = result["verification"]
        self.assertEqual(report["status"], "REHEARSAL_EXECUTION_UPDATE_PREPARED")
        self.assertEqual(report["resourceVersion"], version)
        self.assertEqual(report["baselineGeneration"], 2)
        self.assertEqual(report["jobGenerationExpected"], 3)
        self.assertEqual(report["executionCount"], 2)
        self.assertEqual(report["reviewedBindings"], inputs["acceptance"])
        self.assertEqual(report["manifestSha256"], inputs["reviewed_manifest_sha"])
        self.assertEqual(report["replacementSha256"], manifest.digest(expected))
        self.assertIs(report["jobUpdateAuthorized"], False)
        self.assertIs(report["rehearsalExecutionAuthorized"], False)
        self.assertIs(report["missionExecutionAuthorized"], False)
        self.assertEqual((output, inputs), originals)

    def test_execution_replacement_holds_candidate_or_readiness_acceptance_drift(self):
        _, inputs = self.execution_replacement_fixture()
        changed = copy.deepcopy(inputs["inputs"])
        changed["writerSecret"]["version"] = "6"
        for drift in ({"reviewed_manifest_sha": "0" * 64}, {"inputs": changed}, {"ack_drill": False}):
            with self.subTest(drift=drift), self.assertRaises(manifest.HandoffError):
                execution_manifest.prepare_execution_replacement(**{**inputs, **drift})

        acceptance = inputs["acceptance"]
        for key, value in (("jobUid", "unrelated-job-uid"), ("jobGeneration", 3), ("executionCount", 3),
                           ("jobGeneration", "2"), ("executionCount", "2"),
                           ("execution", acceptance["execution"].rsplit("/", 1)[0] + "/" + manifest.REHEARSAL_JOB + "-other"),
                           ("executionUid", "unrelated-execution-uid"), ("receiptSha256", "0" * 64),
                           ("missionExecutionAuthorized", True)):
            with self.subTest(key=key, value=value), self.assertRaises(manifest.HandoffError):
                execution_manifest.prepare_execution_replacement(**{**inputs, "acceptance": {**acceptance, key: value}})
        incomplete = {key: value for key, value in acceptance.items() if key != "receiptSha256"}
        with self.assertRaises(manifest.HandoffError):
            execution_manifest.prepare_execution_replacement(**{**inputs, "acceptance": incomplete})

    def test_execution_replacement_holds_an_unreviewable_job_baseline(self):
        _, inputs = self.execution_replacement_fixture()
        before = inputs["before_job"]
        for metadata in ({"resourceVersion": ""}, {"resourceVersion": " stale "},
                         {"annotations": {"run.googleapis.com/binary-authorization-breakglass": "unexpected"}}):
            with self.subTest(metadata=metadata), patch.dict(before["metadata"], metadata), self.assertRaises(manifest.HandoffError):
                execution_manifest.prepare_execution_replacement(**inputs)

    def test_execution_preflight_cli_accepts_bare_and_wrapped_renderer_output(self):
        output, job, records = self.execution_preflight_fixture(ack_drill=True)
        # Secret Manager metadata can use either spelling for the same staging project.
        records[0]["name"] = records[0]["name"].replace("211508256780", "pbos-genesis-staging")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            job_export, version_exports = root / "job.json", root / "versions.json"
            job_export.write_text(json.dumps(job), encoding="utf-8")
            version_exports.write_text(json.dumps(records), encoding="utf-8")
            for index, document in enumerate((output, output["manifest"])):
                candidate = root / f"manifest-{index}.json"
                candidate.write_text(json.dumps(document), encoding="utf-8")
                command = [sys.executable, str(CONTROLLER / "rehearsal_execution_preflight.py"), "--manifest", str(candidate),
                           "--reviewed-manifest-sha", output["verification"]["manifestSha256"],
                           "--job-export", str(job_export), "--secret-version-exports", str(version_exports)]
                result = subprocess.run(command, env={"PATH": directory, "PYTHONDONTWRITEBYTECODE": "1"},
                                        check=True, capture_output=True, text=True, timeout=10)
                report = json.loads(result.stdout)
                self.assertEqual(report["status"], "REHEARSAL_EXECUTION_PREFLIGHT_VERIFIED")
                self.assertEqual(report["jobGeneration"], str(job["metadata"]["generation"]))
                self.assertEqual(report["credentialVersions"], output["verification"]["credentialVersions"])
                self.assertEqual(report["attemptNonce"], ATTEMPT)
                self.assertIs(report["ackDrill"], True)
                self.assertIs(report["rehearsalExecutionAuthorized"], False)
                self.assertIs(report["missionExecutionAuthorized"], False)

    def test_execution_preflight_requires_ready_reviewed_job_and_enabled_exact_versions(self):
        output, job, records = self.execution_preflight_fixture()
        sha = output["verification"]["manifestSha256"]
        for entry, diagnostic in (
                ({**records[0], "state": "DISABLED"}, "must be ENABLED"),
                ({**records[0], "name": records[0]["name"].rsplit("/", 1)[0] + "/19"}, "exact rehearsal credential"),
                (records[1], "duplicated"),
                ({**records[0], "payload": "synthetic payload"}, "only name and state")):
            with self.subTest(diagnostic=diagnostic), self.assertRaisesRegex(manifest.HandoffError, diagnostic):
                execution_preflight.verify_execution_preflight(output, sha, job, [entry, records[1]])
        drifted = copy.deepcopy(job)
        container, = task(drifted)["containers"]
        entries = manifest.indexed(container["env"], "name", "test environment entry")
        entries["PBOS_REHEARSAL_WRITER_GRANT_JSON"]["valueFrom"]["secretKeyRef"]["key"] = "19"
        with self.assertRaisesRegex(manifest.HandoffError, "differs from the reviewed manifest"):
            execution_preflight.verify_execution_preflight(output, sha, drifted, records)
        drifted = copy.deepcopy(job)
        drifted["status"]["conditions"][0]["status"] = "False"
        with self.assertRaisesRegex(manifest.HandoffError, "unready"):
            execution_preflight.verify_execution_preflight(output, sha, drifted, records)
        drifted = copy.deepcopy(job)
        drifted["spec"]["template"]["metadata"]["annotations"][manifest.SECRET_ANNOTATION] = (
            "fixture-rehearsal-writer:" + manifest.STAGING_SECRETS + "drifted-writer")
        with self.assertRaisesRegex(manifest.HandoffError, "differs from the reviewed manifest"):
            execution_preflight.verify_execution_preflight(output, sha, drifted, records)

    def test_execution_preflight_rechecks_job_after_live_metadata_reads(self):
        output, job, records = self.execution_preflight_fixture()
        sha = output["verification"]["manifestSha256"]
        read_job = Mock(side_effect=[job, copy.deepcopy(job)])
        read_version = Mock(side_effect=records)
        result = execution_preflight.collect_execution_preflight(output, sha, read_job=read_job, read_version=read_version)
        self.assertEqual(result["status"], "REHEARSAL_EXECUTION_PREFLIGHT_VERIFIED")
        self.assertEqual(read_job.call_args_list, [call("jobs", manifest.REHEARSAL_JOB)] * 2)
        self.assertEqual(read_version.call_args_list, [call(record["name"]) for record in records])
        changed = copy.deepcopy(job)
        changed["metadata"]["resourceVersion"] = "changed-after-metadata"
        with self.assertRaisesRegex(manifest.HandoffError, "changed during credential metadata inspection"):
            execution_preflight.collect_execution_preflight(output, sha,
                read_job=Mock(side_effect=[job, changed]), read_version=Mock(side_effect=records))
        del changed["metadata"]["resourceVersion"]
        read_version = Mock()
        with self.assertRaisesRegex(manifest.HandoffError, "current rehearsal Job resourceVersion"):
            execution_preflight.collect_execution_preflight(output, sha,
                read_job=Mock(return_value=changed), read_version=read_version)
        read_version.assert_not_called()

    def test_execution_preflight_requires_exact_one_shot_workload_and_matching_review(self):
        output, job, records = self.execution_preflight_fixture()
        sha = output["verification"]["manifestSha256"]
        with self.assertRaisesRegex(manifest.HandoffError, "independently reviewed digest"):
            execution_preflight.verify_execution_preflight(output, "0" * 64, job, records)
        with self.assertRaisesRegex(manifest.HandoffError, "renderer verification differs"):
            execution_preflight.verify_execution_preflight(
                {**output, "verification": {**output["verification"], "ackDrill": True}}, sha, job, records)
        for key, value, diagnostic in (
                ("PBOS_REHEARSAL_WRITER_BOT_ID", "189184418", "fixture writer bot"),
                ("PBOS_GITHUB_APP_WRITER_GRANT_JSON", "fixture", "Mission 001 execution authority")):
            candidate = copy.deepcopy(output["manifest"])
            container, = task(candidate)["containers"]
            set_env(container, key, value)
            with self.subTest(key=key), self.assertRaisesRegex(manifest.HandoffError, diagnostic):
                execution_preflight.verify_execution_preflight(candidate, manifest.digest(candidate), job, records)
        candidate = copy.deepcopy(output["manifest"])
        task(candidate)["maxRetries"] = 1
        with self.assertRaisesRegex(manifest.HandoffError, "one-task executable rehearsal"):
            execution_preflight.verify_execution_preflight(candidate, manifest.digest(candidate), job, records)
        candidate = copy.deepcopy(output["manifest"])
        candidate["spec"]["template"]["metadata"]["annotations"][manifest.SECRET_ANNOTATION] = (
            "fixture-rehearsal-vercel:" + manifest.STAGING_SECRETS + "fixture-rehearsal-writer")
        with self.assertRaisesRegex(manifest.HandoffError, "separate Secret Manager names"):
            execution_preflight.verify_execution_preflight(candidate, manifest.digest(candidate), job, records)

    def test_execution_preflight_rejects_invalid_bindings_even_when_the_ready_job_matches(self):
        output, job, records = self.execution_preflight_fixture()
        for binding, diagnostic in (
                ("provider path", "literal PBOS_PROVIDER_SIGNING_KEY_FILE"),
                ("provider mount", "mounts with no additional volumes"),
                ("database secret", "protected Mission 001 custody secrets"),
                ("checkpoint secret", "protected Mission 001 custody secrets"),
                ("provider secret", "protected broker secrets"),
                ("operator secret", "protected broker secrets")):
            candidate = copy.deepcopy(output["manifest"])
            candidate_task = task(candidate)
            container, = candidate_task["containers"]
            if binding == "provider path":
                container["env"] = [entry for entry in container["env"] if entry["name"] != "PBOS_PROVIDER_SIGNING_KEY_FILE"]
            elif binding == "provider mount":
                container["volumeMounts"] = [mount for mount in container["volumeMounts"]
                                             if mount["mountPath"] != execution_manifest.PROVIDER_MOUNT]
            elif binding in ("database secret", "checkpoint secret"):
                env = manifest.indexed(container["env"], "name", "test environment entry")
                name = {"database secret": "PBOS_DATABASE_URL", "checkpoint secret": "PBOS_CHECKPOINT_KEY_BASE64"}[binding]
                env[name]["valueFrom"]["secretKeyRef"]["name"] = "mb03-staging-writer-grant"
            else:
                volumes = manifest.indexed(candidate_task["volumes"], "name", "test volume")
                name = {"operator secret": "operator-public-key", "provider secret": "provider-signing-key"}[binding]
                volumes[name]["secret"]["secretName"] = "mb03-model-upstream-api-key"
            sha = manifest.digest(candidate)
            deployed = {**job, "spec": copy.deepcopy(candidate["spec"])}
            wrapped = {"manifest": candidate, "verification": {**output["verification"], "manifestSha256": sha}}
            for document in (candidate, wrapped):
                with self.subTest(binding=binding, wrapped=document is wrapped), self.assertRaisesRegex(manifest.HandoffError, diagnostic):
                    execution_preflight.verify_execution_preflight(document, sha, deployed, records)

    def test_execution_renderer_refuses_protected_checkpoint_and_provider_aliases(self):
        readiness = self.render()
        report = readiness["verification"]
        for name in ("mb03-checkpoint-key", "mb03-provider-signing-key"):
            signed = copy.deepcopy(self.signed)
            signed["spec"]["template"]["metadata"]["annotations"][manifest.SECRET_ANNOTATION] = (
                f"{name}:{manifest.STAGING_SECRETS}mb03-mission-001-recovery-approval")
            with self.subTest(name=name), self.assertRaisesRegex(manifest.HandoffError, "protected Mission 001 custody secrets"):
                execution_manifest.prepare_execution_manifest(readiness["manifest"], report["manifestSha256"], signed,
                    self.execution_inputs(), reviewed_signed_sha=manifest.signed_config_sha256(signed))

    def test_readiness_candidate_refuses_protected_mission_custody_secrets(self):
        for field, secret, version in (("neonSecret", "mb03-staging-writer-grant", "11"),
                                       ("operatorSecret", "mb03-mission-001-recovery-approval", "4")):
            inputs = {**self.render_inputs, field: {"name": secret, "version": version}}
            with self.subTest(field=field), self.assertRaisesRegex(manifest.HandoffError, "protected Mission 001 custody secrets"):
                manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, inputs)

    def test_execution_candidate_passes_the_actual_runtime_configuration_check(self):
        baseline = manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, self.render_inputs)
        readiness, reviewed_sha = baseline["manifest"], baseline["verification"]["manifestSha256"]
        original = copy.deepcopy(readiness)
        read_task = task(readiness)

        def check_runtime(container):
            env_values = {entry["name"]: entry.get("value", "fixture-secret") for entry in container["env"]}
            env_values.update(CLOUD_RUN_JOB=manifest.REHEARSAL_JOB,
                PBOS_DATABASE_URL="postgresql://pbos_mb03_rehearsal_executor:fixture@ep-rehearsal-pooler.neon.tech/mb03_rehearsal_clean?sslmode=require")
            return subprocess.run(["node", "--import", "tsx", "-e", "const fs = require('node:fs'); "
                "require('./pbos/tools/mb03-protected-playbook-codex.ts').requireProtectedMb03Environment("
                "JSON.parse(fs.readFileSync(0, 'utf8')), false, true);"], cwd=CONTROLLER.parents[1],
                input=json.dumps(env_values), text=True, capture_output=True, timeout=20)

        missing = check_runtime(read_task["containers"][0])
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("MB-03 protected worker configuration missing", missing.stderr)
        for ack in (False, True):
            with self.subTest(ack=ack):
                output = execution_manifest.prepare_execution_manifest(readiness, reviewed_sha, self.signed,
                    self.execution_inputs(), reviewed_signed_sha=baseline["verification"]["signedConfigSha256"], ack_drill=ack)
                proposed, report = output["manifest"], output["verification"]
                candidate = task(proposed)
                container, = candidate["containers"]
                env = manifest.indexed(container["env"], "name", "candidate variable")
                self.assertEqual(container["args"], [*manifest.ARGS, "--disposable-rehearsal"])
                self.assertEqual(env["PBOS_MISSION_EXECUTION_APPROVED"]["value"], "false")
                self.assertEqual(env["PBOS_REHEARSAL_EXECUTION_APPROVED"]["value"], "true")
                self.assertEqual(env["PBOS_REHEARSAL_WRITER_BOT_ID"]["value"], "365019426")
                self.assertEqual(report["writerBotId"], 365019426)
                self.assertEqual("PBOS_REHEARSAL_DRAFT_ACK_DRILL" in env, ack)
                self.assertEqual(candidate["maxRetries"], 0)
                self.assertEqual(candidate["volumes"][:-1], read_task["volumes"])
                self.assertEqual(report["manifestSha256"], manifest.digest(proposed))
                self.assertFalse(report["rehearsalExecutionAuthorized"])
                self.assertEqual(set(report["credentialVersions"].values()), {
                    manifest.STAGING_SECRETS + "fixture-rehearsal-writer/versions/4",
                    manifest.STAGING_SECRETS + "fixture-rehearsal-vercel/versions/5",
                })
                execution = check_runtime(container)
                self.assertEqual(execution.returncode, 0, execution.stderr)
        self.assertEqual(readiness, original)

    def test_execution_candidate_rejects_app_and_installation_ids_as_writer_bot(self):
        baseline = manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, self.render_inputs)
        readiness, reviewed_sha = baseline["manifest"], baseline["verification"]["manifestSha256"]
        # Both identifiers belong to the fixture writer setup on issue #95.
        for id_type, identifier in (("GitHub App", 6065703), ("installation", 189184418)):
            with self.subTest(id_type=id_type), self.assertRaisesRegex(manifest.HandoffError, "GitHub bot user ID"):
                execution_manifest.prepare_execution_manifest(readiness, reviewed_sha, self.signed,
                    {**self.execution_inputs(), "writerBotId": identifier}, reviewed_signed_sha=baseline["verification"]["signedConfigSha256"])

    def test_execution_candidate_holds_on_drift_or_reused_credentials(self):
        baseline = manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, self.render_inputs)
        readiness, reviewed_sha = baseline["manifest"], baseline["verification"]["manifestSha256"]
        inputs = self.execution_inputs()
        config_sha = baseline["verification"]["signedConfigSha256"]
        with self.assertRaisesRegex(manifest.HandoffError, "independently reviewed digest"):
            execution_manifest.prepare_execution_manifest(readiness, "0" * 64, self.signed, inputs, reviewed_signed_sha=config_sha)
        changed_signed = copy.deepcopy(self.signed)
        task(changed_signed)["timeoutSeconds"] = "1"
        with self.assertRaisesRegex(manifest.HandoffError, "workload policy differ"):
            execution_manifest.prepare_execution_manifest(readiness, reviewed_sha, changed_signed, inputs, reviewed_signed_sha=config_sha)
        for changes in ({"writerBotId": True}, {"vercelSecret": inputs["writerSecret"]},
                        {"writerSecret": {"name": "mb03-checkpoint-key", "version": "5"}},
                        {"writerSecret": {"name": "mb03-rehearsal-neon", "version": "5"}},
                        {"vercelSecret": {"name": "fixture-rehearsal-vercel", "version": "latest"}}):
            with self.subTest(changes=changes), self.assertRaises(manifest.HandoffError):
                execution_manifest.prepare_execution_manifest(readiness, reviewed_sha, self.signed, {**inputs, **changes}, reviewed_signed_sha=config_sha)

    def test_execution_refuses_changed_signed_configuration_after_readiness_review(self):
        readiness = self.render()
        report = readiness["verification"]

        def prepare(signed):
            return execution_manifest.prepare_execution_manifest(readiness["manifest"], report["manifestSha256"],
                signed, self.execution_inputs(), reviewed_signed_sha=report["signedConfigSha256"])

        for field in ("PBOS_WORKER_MODEL", "PBOS_VERCEL_SANDBOX_PROJECT_ID", "PBOS_PPS_MANIFEST_SHA256"):
            signed = copy.deepcopy(self.signed)
            set_env(task(signed)["containers"][0], field, "changed-after-review")
            with self.subTest(field=field), self.assertRaisesRegex(manifest.HandoffError, "since readiness review"):
                prepare(signed)
        signed = copy.deepcopy(self.signed)
        task(signed)["containers"][0]["args"].append("--extra")
        with self.assertRaisesRegex(manifest.HandoffError, "controller arguments"):
            prepare(signed)
        signed = copy.deepcopy(self.signed)
        signed["metadata"].setdefault("annotations", {})[manifest.SECRET_ANNOTATION] = (
            "mb03-checkpoint-key:" + manifest.STAGING_SECRETS + "different-secret")
        self.assertEqual(manifest.digest(signed["spec"]), report["signedSpecSha256"])
        with self.assertRaisesRegex(manifest.HandoffError, "since readiness review"):
            prepare(signed)
        signed = copy.deepcopy(self.signed)
        signed["metadata"]["resourceVersion"] = "new-provider-metadata"
        signed["spec"]["template"]["metadata"]["annotations"].update({
            "run.googleapis.com/client-name": "gcloud", "run.googleapis.com/client-version": "bookkeeping"})
        self.assertEqual(prepare(signed)["verification"]["signedConfigSha256"], report["signedConfigSha256"])

    def test_execution_candidate_refuses_protected_credentials_in_either_role(self):
        readiness = self.render()
        report = readiness["verification"]
        inputs = self.execution_inputs()

        def prepare(values):
            return execution_manifest.prepare_execution_manifest(readiness["manifest"], report["manifestSha256"],
                self.signed, values, reviewed_signed_sha=report["signedConfigSha256"])

        candidate = prepare(inputs)["manifest"]
        protected_refs = (
            ("mb03-model-upstream-api-key", "3", "broker"),
            ("mb03-model-upstream-api-key", "14", "broker"),
            ("mb03-model-broker-admin-credential", "1", "broker"),
            ("mb03-model-broker-admin-credential", "14", "broker"),
            ("mb03-staging-writer-grant", "11", "Mission 001 custody"),
            ("mb03-staging-writer-grant", "14", "Mission 001 custody"),
            ("mb03-mission-001-recovery-approval", "4", "Mission 001 custody"),
            ("mb03-mission-001-recovery-approval", "14", "Mission 001 custody"),
        )
        for field, env_name in (("writerSecret", "PBOS_REHEARSAL_WRITER_GRANT_JSON"),
                                ("vercelSecret", "PBOS_VERCEL_SANDBOX_TOKEN")):
            for secret, version, family in protected_refs:
                with self.subTest(field=field, secret=secret, version=version):
                    with self.assertRaises(manifest.HandoffError):
                        prepare({**inputs, field: {"name": secret, "version": version}})
                    exported = copy.deepcopy(candidate)
                    container, = task(exported)["containers"]
                    entry = next(item for item in container["env"] if item["name"] == env_name)
                    ref = entry["valueFrom"]["secretKeyRef"]
                    ref["key"] = version
                    exported["metadata"]["annotations"] = {
                        manifest.SECRET_ANNOTATION: f"{ref['name']}:{manifest.STAGING_SECRETS}{secret}"}
                    with self.assertRaisesRegex(manifest.HandoffError, f"protected {family} secrets"):
                        execution_credential_versions(exported, container)

    def test_only_reviewed_signed_entrypoints_can_supply_a_rehearsal(self):
        container = task(self.signed)["containers"][0]
        for args in (manifest.ARGS, [*manifest.ARGS, "--recover-plan-ready"]):
            container["args"] = args
            self.assertEqual(self.verify()["signedConfigSha256"], manifest.signed_config_sha256(self.signed))
        for args in ([*manifest.ARGS, "--verify-bindings"], [*manifest.ARGS, "--extra", "--recover-plan-ready"]):
            container["args"] = args
            with self.subTest(args=args), self.assertRaisesRegex(manifest.HandoffError, "entrypoint"):
                self.verify()

    def operator_version_metadata(self):
        ref = self.render_inputs["operatorSecret"]
        return {"name": f"{manifest.STAGING_SECRETS}{ref['name']}/versions/{ref['version']}", "state": "ENABLED"}

    def test_previews_only_an_enabled_numbered_staging_public_key_version(self):
        metadata = self.operator_version_metadata()
        packet = manifest.preview_operator_key_review(self.signed, public_pem(OPERATOR_DER), metadata)
        self.assertEqual(packet["review"], {"schema": "pbos.mb03.rehearsal-operator-key-review.v1",
            "operatorSecretVersion": metadata["name"], "operatorPublicKeySha256": OPERATOR_FINGERPRINT,
            "secretVersionState": "ENABLED", "independentReviewRequired": True,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False})
        self.assertEqual(packet["reviewSha256"], manifest.digest(packet["review"]))
        project_name = metadata["name"].replace(manifest.STAGING_PROJECT_NUMBER, manifest.PROJECT)
        self.assertEqual(packet, manifest.preview_operator_key_review(self.signed, public_pem(OPERATOR_DER),
                                                                      {**metadata, "name": project_name}))
        for changes in ({"state": "DISABLED"}, {"payload": "forbidden"},
                        {"name": metadata["name"].rsplit("/", 1)[0] + "/latest"},
                        {"name": metadata["name"].replace(manifest.STAGING_PROJECT_NUMBER, "other-project")},
                        {"name": manifest.STAGING_SECRETS + "mb03-operator-public-key/versions/1"}):
            with self.subTest(changes=changes), self.assertRaises(manifest.HandoffError):
                manifest.preview_operator_key_review(self.signed, public_pem(OPERATOR_DER), {**metadata, **changes})
        ref = self.render_inputs["operatorSecret"]["name"]
        annotations = self.signed["spec"]["template"]["metadata"]["annotations"]
        alias = {manifest.SECRET_ANNOTATION: f"mb03-operator-public-key:{manifest.STAGING_SECRETS}{ref}"}
        with patch.dict(annotations, alias), self.assertRaisesRegex(manifest.HandoffError, "separate database and operator"):
            manifest.preview_operator_key_review(self.signed, public_pem(OPERATOR_DER), metadata)

    def test_reviewed_operator_key_must_match_render_and_manifest_verification(self):
        metadata = self.operator_version_metadata()
        packet = manifest.preview_operator_key_review(self.signed, public_pem(OPERATOR_DER), metadata)
        inputs = {**self.render_inputs, "operatorPublicKeySha256": OPERATOR_FINGERPRINT}
        reviewed = (packet, packet["reviewSha256"])
        output = manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, inputs,
                                                        operator_key_review=reviewed)
        self.assertEqual(output["verification"]["operatorKeyReviewSha256"], reviewed[1])
        self.assertEqual(output["verification"]["operatorSecretVersion"], metadata["name"])
        self.assertEqual(output["verification"], manifest.verify_rehearsal_job_manifest(
            self.signed, output["manifest"], self.seed_receipt, self.seed_state, operator_key_review=reviewed))

        for changes in ({"operatorPublicKeySha256": "b" * 64},
                        {"operatorSecret": {"name": "different-public-key", "version": "8"}},
                        {"operatorSecret": {**inputs["operatorSecret"], "version": "9"}}):
            with self.subTest(changes=changes), self.assertRaisesRegex(manifest.HandoffError, "differs from the manifest"):
                manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, {**inputs, **changes},
                                                        operator_key_review=reviewed)
        edited = {**packet["review"], "operatorPublicKeySha256": "b" * 64}
        evidence = {"review": edited, "reviewSha256": manifest.digest(edited)}
        with self.assertRaisesRegex(manifest.HandoffError, "independently reviewed SHA-256"):
            manifest.verify_rehearsal_job_manifest(self.signed, output["manifest"], self.seed_receipt, self.seed_state,
                                                   operator_key_review=(evidence, reviewed[1]))
        operator_volume = next(volume["secret"] for volume in task(output["manifest"])["volumes"]
                               if volume["name"] == "operator-public-key")
        with patch.dict(operator_volume["items"][0], key="9"), self.assertRaisesRegex(manifest.HandoffError, "differs from the manifest"):
            manifest.verify_rehearsal_job_manifest(self.signed, output["manifest"], self.seed_receipt, self.seed_state,
                                                   operator_key_review=reviewed)

    def test_numbered_operator_review_cli_reads_only_local_bounded_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            signed, pem, metadata = (root / name for name in ("signed.json", "operator.pem", "version.json"))
            signed.write_text(json.dumps(self.signed), encoding="utf-8")
            pem.write_bytes(public_pem(OPERATOR_DER))
            metadata.write_text(json.dumps(self.operator_version_metadata()), encoding="utf-8")
            command = [sys.executable, str(CONTROLLER / "rehearsal_manifest.py"), "--signed-job", str(signed),
                       "--inspect-operator-public-key", str(pem), "--operator-key-version-metadata", str(metadata)]
            env = {"PATH": directory, "PYTHONDONTWRITEBYTECODE": "1"}
            result = subprocess.run(command, env=env, text=True, capture_output=True, timeout=10, check=True)
            report = json.loads(result.stdout)
            self.assertEqual(report["review"]["operatorPublicKeySha256"], OPERATOR_FINGERPRINT)
            self.assertNotIn("BEGIN PUBLIC KEY", result.stdout)
            node = shutil.which("node")
            self.assertIsNotNone(node)
            (root / "node").symlink_to(Path(node).resolve())
            inputs, review, seed_receipt, seed, rendered = (root / name for name in
                ("inputs.json", "review.json", "seed-receipt.json", "state.json", "rendered.json"))
            for path, payload in ((inputs, {**self.render_inputs, "operatorPublicKeySha256": OPERATOR_FINGERPRINT}),
                                  (review, report), (seed_receipt, self.seed_receipt)):
                path.write_text(json.dumps(payload), encoding="utf-8")
            seed.write_bytes(self.seed_state)
            base = [*command[:4], "--state-seed-receipt", str(seed_receipt), "--state-seed", str(seed),
                    "--operator-key-review", str(review)]
            missing_digest = subprocess.run([*base, "--render-inputs", str(inputs)], env=env, text=True,
                                            capture_output=True, timeout=10)
            self.assertEqual(missing_digest.returncode, 2)
            self.assertEqual(missing_digest.stdout, "")
            base += ["--reviewed-operator-key-review-sha", report["reviewSha256"]]
            result = subprocess.run([*base, "--render-inputs", str(inputs)], env=env, text=True,
                                    capture_output=True, timeout=10, check=True)
            output = json.loads(result.stdout)
            self.assertEqual(output["verification"]["operatorKeyReviewSha256"], report["reviewSha256"])
            rendered.write_text(json.dumps(output["manifest"]), encoding="utf-8")
            result = subprocess.run([*base, "--rehearsal-job", str(rendered)], env=env, text=True,
                                    capture_output=True, timeout=10, check=True)
            self.assertEqual(json.loads(result.stdout), output["verification"])
            for content in ("null", '{"name":"first","name":"second","state":"ENABLED"}', " " * 4097):
                metadata.write_text(content, encoding="utf-8")
                result = subprocess.run(command, env=env, text=True, capture_output=True, timeout=10)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")

    def setUp(self):
        self.seed_state = self.seed_bytes
        self.seed_receipt = {"status": "REHEARSAL_STATE_SEEDED", "namespace": f"mb03-rehearsal-{ATTEMPT}",
            "authorityId": self.authority, "stateSha256": hashlib.sha256(self.seed_state).hexdigest(),
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}
        self.render_inputs = {"neonHost": "ep-rehearsal-pooler.neon.tech", "neonBranch": "br-fixture-rehearsal",
            "neonSecret": {"name": "mb03-rehearsal-neon", "version": "2"}, "operatorPublicKeySha256": "a" * 64,
            "operatorSecret": {"name": "mb03-rehearsal-operator-public-key", "version": "8"}}
        self.signed = copy.deepcopy(self.baseline)
        signed_container, = task(self.signed)["containers"]
        signed_container["image"] = manifest.h.CONTROLLER + "e" * 64
        set_env(signed_container, "PBOS_PLAYBOOK_IMAGE", manifest.REHEARSAL_WORKER_IMAGE)
        self.rehearsal = copy.deepcopy(self.signed)
        self.rehearsal["metadata"].update(name=manifest.REHEARSAL_JOB, namespace="211508256780",
                                         labels={"cloud.googleapis.com/location": "us-west1"})
        self.rehearsal["spec"]["template"]["spec"].update(taskCount=1, parallelism=1)
        self.task = task(self.rehearsal)
        self.container, = self.task["containers"]
        self.container["args"].append("--verify-rehearsal-bindings")
        execution_only = {"PBOS_PROVIDER_SIGNING_KEY_FILE", "PBOS_PROVIDER_ID", "PBOS_PROVIDER_AUTHORITY_ID",
                          "PBOS_CHECKPOINT_KEY_BASE64", "PBOS_MODEL_ADMIN_CREDENTIAL", "PBOS_VERCEL_SANDBOX_TOKEN"}
        self.container["env"] = [item for item in self.container["env"] if item["name"] not in execution_only]
        for name, value in {
            "PBOS_MISSION_EXECUTION_APPROVED": "false", "PBOS_REHEARSAL_EXECUTION_APPROVED": "false",
            "PBOS_REHEARSAL_STORAGE_ID": ATTEMPT, "PBOS_STATE_NAMESPACE": f"mb03-rehearsal-{ATTEMPT}",
            "PBOS_DISPOSABLE_AUTHORITY_ID": self.authority, "PBOS_REHEARSAL_STATE_SHA256": self.seed_receipt["stateSha256"],
            "PBOS_APPROVAL_PUBLIC_KEY_SHA256": "a" * 64, "PBOS_EXPECTED_NEON_HOST": "ep-rehearsal-pooler.neon.tech",
            "PBOS_EXPECTED_NEON_ROLE": "pbos_mb03_rehearsal_executor",
            "PBOS_DISPATCH_JOURNAL_BUCKET": "pbos-genesis-staging-mb03-rehearsal-journal",
        }.items():
            set_env(self.container, name, value)
        self.environment("PBOS_DATABASE_URL")["valueFrom"]["secretKeyRef"].update(name="mb03-rehearsal-neon", key="2")
        self.container["volumeMounts"] = [mount for mount in self.container["volumeMounts"]
                                          if mount["name"] != "provider-signing-key"]
        self.task["volumes"] = [volume for volume in self.task["volumes"] if volume["name"] != "provider-signing-key"]
        self.volume("operator-public-key")["secret"]["secretName"] = "mb03-rehearsal-operator-public-key"
        for name, subdir in (("execution-state", "state"), ("evidence-state", "evidence")):
            csi = self.volume(name)["csi"]
            csi["readOnly"] = True
            changed = csi["volumeAttributes"]
            _, _, flags = changed["mountOptions"].partition(",")
            changed.update(bucketName="pbos-genesis-staging-mb03-rehearsal",
                           mountOptions=f"only-dir=rehearsals/{ATTEMPT}/{subdir},{flags}")

    def environment(self, name):
        return next(entry for entry in self.container["env"] if entry["name"] == name)

    def volume(self, name):
        return next(entry for entry in self.task["volumes"] if entry["name"] == name)

    def verify(self):
        return manifest.verify_rehearsal_job_manifest(self.signed, self.rehearsal, self.seed_receipt, self.seed_state)

    def render(self):
        return manifest.render_rehearsal_job_manifest(self.signed, self.seed_receipt, self.seed_state, self.render_inputs)

    def test_rejects_source_template_without_reviewed_execution_environment(self):
        annotations = self.signed["spec"]["template"]["metadata"]["annotations"]
        for value in (None, "gen1"):
            with self.subTest(value=value), patch.dict(annotations, {"run.googleapis.com/execution-environment": value}), \
                    self.assertRaisesRegex(manifest.HandoffError, "gen2"):
                self.render()

    def test_renders_isolated_readiness_with_numbered_references_and_no_execution_credentials(self):
        self.signed["metadata"].update(uid="fixture-signed-job", resourceVersion="fixture-version")
        self.signed["status"] = {"observedGeneration": 40}
        self.signed["spec"]["template"]["metadata"]["annotations"]["run.googleapis.com/vpc-access-egress"] = "all-traffic"
        original = copy.deepcopy(self.signed)

        output = self.render()

        self.assertEqual(self.signed, original)
        proposed, report = output["manifest"], output["verification"]
        self.assertEqual(proposed["metadata"], {"name": manifest.REHEARSAL_JOB, "namespace": "211508256780",
            "labels": {"cloud.googleapis.com/location": manifest.REGION}})
        self.assertNotIn("status", proposed)
        self.assertEqual(proposed["spec"]["template"]["metadata"], self.signed["spec"]["template"]["metadata"])
        self.assertEqual(report, manifest.verify_rehearsal_job_manifest(self.signed, proposed, self.seed_receipt, self.seed_state))
        self.assertEqual(report["neonDatabase"], "mb03_rehearsal_clean")
        self.assertEqual(report["neonBranch"], "br-fixture-rehearsal")
        self.assertEqual(report["seedStateSha256"], self.seed_receipt["stateSha256"])
        self.assertEqual(report["manifestSha256"], manifest.digest(proposed))
        self.assertEqual(report["bindings"], manifest.storage_bindings(self.task))
        self.assertFalse(report["rehearsalExecutionAuthorized"])
        self.assertFalse(report["missionExecutionAuthorized"])
        rendered_task = task(proposed)
        container, = rendered_task["containers"]
        env = {entry["name"]: entry for entry in container["env"]}
        self.assertEqual(container["args"], [*manifest.ARGS, "--verify-rehearsal-bindings"])
        self.assertEqual(env["PBOS_REHEARSAL_EXECUTION_APPROVED"]["value"], "false")
        self.assertEqual(env["PBOS_MISSION_EXECUTION_APPROVED"]["value"], "false")
        self.assertEqual(env["PBOS_DATABASE_URL"]["valueFrom"]["secretKeyRef"], {"name": "mb03-rehearsal-neon", "key": "2"})
        volumes = {volume["name"]: volume for volume in rendered_task["volumes"]}
        self.assertEqual(volumes["operator-public-key"]["secret"], {
            "secretName": "mb03-rehearsal-operator-public-key", "items": [{"key": "8", "path": "public.pem"}],
        })
        self.assertTrue(all(volumes[name]["csi"]["readOnly"] for name in ("execution-state", "evidence-state")))
        self.assertNotIn("provider-signing-key", volumes)
        self.assertTrue({"PBOS_CHECKPOINT_KEY_BASE64", "PBOS_MODEL_ADMIN_CREDENTIAL", "PBOS_VERCEL_SANDBOX_TOKEN",
            "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "PBOS_REHEARSAL_WRITER_GRANT_JSON"}.isdisjoint(env))

    def test_renderer_requires_exact_seed_and_separate_numbered_references(self):
        for changes in ({"neonSecret": {"name": "mb03-rehearsal-neon", "version": "latest"}},
                        {"neonSecret": {"name": "mb03-execution-neon", "version": "2"}},
                        {"operatorSecret": {"name": "mb03-rehearsal-neon", "version": "8"}},
                        {"operatorSecret": {"name": "operator-public-key", "version": 8}},
                        {"operatorSecret": {"name": "operator-public-key", "version": "8", "payload": "forbidden"}},
                        {"neonBranch": manifest.MISSION_NEON_BRANCH}, {"missionAuthorized": True}):
            with self.subTest(changes=changes), patch.dict(self.render_inputs, changes), self.assertRaises(manifest.HandoffError):
                self.render()
        with patch.object(self, "seed_state", self.seed_state + b"\n"), \
                self.assertRaisesRegex(manifest.HandoffError, "seed SHA-256"):
            self.render()
        for changes in ({"namespace": "mb03-nonrehearsal-" + ATTEMPT}, {"missionExecutionAuthorized": True},
                        {"namespace": "mb03-rehearsal-" + self.authority}, {"authorityId": ATTEMPT}):
            with self.subTest(changes=changes), patch.dict(self.seed_receipt, changes), self.assertRaises(manifest.HandoffError):
                self.render()

    def test_renderer_and_verifier_refuse_alias_redirects_on_new_numbered_refs(self):
        annotation = manifest.SECRET_ANNOTATION
        signed_annotations = self.signed["spec"]["template"]["metadata"]["annotations"]
        rehearsal_annotations = self.rehearsal["spec"]["template"]["metadata"]["annotations"]
        for key in ("neonSecret", "operatorSecret"):
            name = self.render_inputs[key]["name"]
            for target, reason in ((manifest.STAGING_SECRETS + "different-secret", "without redirection"),
                                   (f"projects/other-project/secrets/{name}", "numbered staging")):
                alias = {annotation: f"{name}:{target}"}
                with self.subTest(key=key, target=target), patch.dict(signed_annotations, alias):
                    with self.assertRaisesRegex(manifest.HandoffError, "without redirection"):
                        self.render()
                    with patch.dict(rehearsal_annotations, alias), self.assertRaisesRegex(manifest.HandoffError, reason):
                        self.verify()
        name = self.render_inputs["neonSecret"]["name"]
        alias = {annotation: f"mb03-execution-neon:{manifest.STAGING_SECRETS}{name}"}
        with patch.dict(signed_annotations, alias), self.assertRaisesRegex(manifest.HandoffError, "separate database"):
            self.render()

    def test_renderer_preserves_only_the_reviewed_shared_secret_aliases(self):
        annotation = manifest.SECRET_ANNOTATION
        name = "mb03-observation-seal-key"
        shared = f"{name}:{manifest.STAGING_SECRETS}reviewed-seal-key"
        unused = f"mb03-execution-neon:{manifest.STAGING_SECRETS}signed-database"
        self.signed["metadata"]["annotations"] = {annotation: shared}
        self.signed["spec"]["template"]["metadata"]["annotations"][annotation] = unused

        proposed = self.render()["manifest"]

        self.assertEqual(proposed["spec"]["template"]["metadata"]["annotations"][annotation], shared)
        self.assertNotIn("annotations", proposed["metadata"])
        del proposed["spec"]["template"]["metadata"]["annotations"][annotation]
        with self.assertRaisesRegex(manifest.HandoffError, "Shared readiness secret"):
            manifest.verify_rehearsal_job_manifest(self.signed, proposed, self.seed_receipt, self.seed_state)

    def test_verifies_reviewed_shape_and_hashes_with_exact_storage_routes(self):
        original = copy.deepcopy(self.rehearsal)
        self.assertEqual(self.verify(), {
            "status": "REHEARSAL_READINESS_MANIFEST_VERIFIED", "job": manifest.REHEARSAL_JOB,
            "attemptNonce": ATTEMPT, "controllerImage": manifest.h.CONTROLLER + "e" * 64,
            "workerImage": manifest.REHEARSAL_WORKER_IMAGE, "signedSpecSha256": manifest.digest(self.signed["spec"]),
            "signedConfigSha256": manifest.signed_config_sha256(self.signed),
            "manifestSha256": manifest.digest(original), "seedStateSha256": self.seed_receipt["stateSha256"],
            "neonDatabase": "pbos_runner", "neonRole": manifest.REHEARSAL_ROLE,
            "rehearsalExecutionAuthorized": False,
            "missionExecutionAuthorized": False, "bindings": {
                "stateDestination": f"gs://pbos-genesis-staging-mb03-rehearsal/rehearsals/{ATTEMPT}/state",
                "evidenceDestination": f"gs://pbos-genesis-staging-mb03-rehearsal/rehearsals/{ATTEMPT}/evidence",
                "dispatchJournal": "gs://pbos-genesis-staging-mb03-rehearsal-journal",
            }})
        self.assertEqual(self.rehearsal, original)

    def test_only_accepts_the_alternate_database_with_a_rehearsal_branch_pin(self):
        database, branch = manifest.NEON_DATABASE_ENV, manifest.NEON_BRANCH_ENV
        set_env(self.container, database, manifest.CLEAN_REHEARSAL_DATABASE)
        with self.assertRaisesRegex(manifest.HandoffError, branch):
            self.verify()
        set_env(self.container, branch, "br-fixture-rehearsal")
        report = self.verify()
        self.assertEqual(report["neonDatabase"], "mb03_rehearsal_clean")
        self.assertEqual(report["neonBranch"], "br-fixture-rehearsal")
        self.assertEqual(report["neonEndpoint"], "ep-rehearsal")
        for name, value in ((database, "pbos_runner"), (database, "postgres"),
                            (branch, "br-fixture-rehearsal "), (branch, manifest.MISSION_NEON_BRANCH)):
            with self.subTest(name=name, value=value), patch.dict(self.environment(name), value=value), \
                    self.assertRaises(manifest.HandoffError):
                self.verify()
        signed_container, = task(self.signed)["containers"]
        set_env(signed_container, database, manifest.CLEAN_REHEARSAL_DATABASE)
        with self.assertRaisesRegex(manifest.HandoffError, "signed job"):
            self.verify()

    def test_matching_digest_does_not_admit_a_seed_without_a_queue_head(self):
        state = json.loads(self.seed_state)
        state["missionQueue"] = []
        self.seed_state = json.dumps(state).encode()
        self.seed_receipt["stateSha256"] = hashlib.sha256(self.seed_state).hexdigest()
        self.environment("PBOS_REHEARSAL_STATE_SHA256")["value"] = self.seed_receipt["stateSha256"]
        for check in (self.verify, self.render):
            with self.subTest(check=check.__name__), self.assertRaises(manifest.HandoffError):
                check()

    def test_requires_the_reviewed_seed_receipt_namespace_authority_and_exact_bytes(self):
        seed_pin = self.environment("PBOS_REHEARSAL_STATE_SHA256")
        for target, changes in (
                (seed_pin, {"value": "a" * 64}), (seed_pin, {"valueFrom": {"secretKeyRef": {"name": "seed", "key": "1"}}}),
                (self.seed_receipt, {"stateSha256": "a" * 64}), (self.seed_receipt, {"namespace": "mb03-other"}),
                (self.seed_receipt, {"authorityId": ATTEMPT}), (self.seed_receipt, {"missionExecutionAuthorized": True}),
                (self.environment("PBOS_REHEARSAL_STORAGE_ID"), {"value": self.authority}),
                (self.environment("PBOS_DISPOSABLE_AUTHORITY_ID"), {"value": ATTEMPT})):
            with self.subTest(fields=list(changes)), patch.dict(target, changes), self.assertRaises(manifest.HandoffError):
                self.verify()
        with patch.object(self, "seed_state", self.seed_state + b"\n"), \
                self.assertRaisesRegex(manifest.HandoffError, "seed SHA-256"):
            self.verify()
        alternate = self.seed_state.replace(self.authority.encode(), ATTEMPT.encode())
        altered_sha = hashlib.sha256(alternate).hexdigest()
        with patch.object(self, "seed_state", alternate), patch.dict(seed_pin, value=altered_sha), \
                patch.dict(self.seed_receipt, stateSha256=altered_sha), \
                self.assertRaisesRegex(manifest.HandoffError, "seed bytes differ"):
            self.verify()

    def test_rejects_exec_approval_authority_and_floating_secret_reference(self):
        db = self.environment("PBOS_DATABASE_URL")["valueFrom"]["secretKeyRef"]
        for target, changes in (
                (self.container, {"args": [*manifest.ARGS, "--disposable-rehearsal"]}),
                (self.environment("PBOS_REHEARSAL_EXECUTION_APPROVED"), {"value": "true"}),
                (self.environment("PBOS_MISSION_EXECUTION_APPROVED"), {"value": "true"}),
                (db, {"key": "latest"}), (db, {"name": "mb03-execution-neon"}),
                (self.environment("PBOS_EXPECTED_NEON_HOST"), {"value": "ep-silent-lab-ar43qcr3-pooler.neon.tech"}),
                (self.environment("PBOS_STATE_NAMESPACE"), {"value": "mb03-ordinary-staging"}),
                (self.environment("PBOS_APPROVAL_PUBLIC_KEY_SHA256"), {"value": "db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0"}),
                (self.volume("operator-public-key")["secret"], {"secretName": "mb03-provider-signing-key"})):
            with self.subTest(fields=list(changes)), patch.dict(target, changes), self.assertRaises(manifest.HandoffError):
                self.verify()
        for name in ("PBOS_REHEARSAL_WRITER_GRANT_JSON", "PBOS_GITHUB_APP_WRITER_GRANT_JSON",
                     "PBOS_VERCEL_SANDBOX_TOKEN", "PBOS_MODEL_ADMIN_CREDENTIAL", "CLOUD_RUN_JOB"):
            with self.subTest(name=name), patch.dict(self.container, env=[*self.container["env"], {"name": name, "value": "fixture"}]), \
                    self.assertRaisesRegex(manifest.HandoffError, "Unexpected readiness environment"):
                self.verify()

    def test_rejects_provider_shape_image_runtime_and_mount_drift(self):
        state = self.volume("execution-state")["csi"]
        for target, changes in (
                (self.rehearsal["metadata"], {"name": manifest.JOB}),
                (self.rehearsal["metadata"], {"namespace": "another-project"}),
                (self.rehearsal["spec"]["template"]["spec"], {"parallelism": 2}),
                (self.task, {"maxRetries": 1}), (self.task, {"serviceAccountName": "wrong"}),
                (self.container, {"image": manifest.h.CONTROLLER + "f" * 64}),
                (self.container, {"env": [*self.container["env"], self.environment("PBOS_WORKER_ID")]}),
                (self.container, {"resources": {"limits": {"memory": "2Gi"}}}),
                (self.environment("PBOS_PLAYBOOK_IMAGE"), {"value": "vcr.invalid/floating"}),
                (state, {"readOnly": False}),
                (state["volumeAttributes"], {"bucketName": "pbos-genesis-staging-mb03-execution-state"}),
                (state["volumeAttributes"], {"mountOptions": f"only-dir=rehearsals/{ATTEMPT}/evidence"}),
                (self.environment("PBOS_DISPATCH_JOURNAL_BUCKET"), {"value": "pbos-genesis-staging-mb03-dispatch-journal"}),
                (self.task, {"volumes": [*self.task["volumes"], {"name": "provider-signing-key", "secret": {}}]})):
            with self.subTest(fields=list(changes)), patch.dict(target, changes), self.assertRaises(manifest.HandoffError):
                self.verify()

    def test_matching_manifests_must_use_the_files_prepared_by_the_secret_wrapper_and_mounts(self):
        signed, = task(self.signed)["containers"]
        for name in ("PBOS_OBSERVATION_HOME", "PBOS_PPS_DIRECTORY", "PBOS_OBSERVATION_KEY_FILE",
                     "PBOS_PROVIDER_PUBLIC_KEY_FILE", "PBOS_APPROVAL_PUBLIC_KEY_FILE"):
            original = next(entry for entry in signed["env"] if entry["name"] == name)
            with self.subTest(name=name), patch.dict(original, value="/unprepared/location"), \
                    patch.dict(self.environment(name), value="/unprepared/location"), self.assertRaises(manifest.HandoffError):
                self.verify()

    def test_matching_manifests_cannot_substitute_a_canonical_storage_route(self):
        proposed = self.volume("observation-state")["csi"]["volumeAttributes"]
        signed = next(v for v in task(self.signed)["volumes"] if v["name"] == "observation-state")["csi"]["volumeAttributes"]
        with patch.dict(signed, bucketName="workspace-fixture"), patch.dict(proposed, bucketName="workspace-fixture"), \
                self.assertRaisesRegex(manifest.HandoffError, "sealed canonical"):
            self.verify()

    def test_local_cli_needs_node_and_json_exports_without_cloud_tools(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            node = shutil.which("node")
            self.assertIsNotNone(node)
            (root / "node").symlink_to(Path(node).resolve())
            signed, rehearsal, inputs = root / "signed.json", root / "rehearsal.json", root / "inputs.json"
            receipt, seed = root / "receipt.json", root / "seed.json"
            for path, value in ((signed, self.signed), (receipt, self.seed_receipt), (inputs, self.render_inputs)):
                path.write_text(json.dumps(value), encoding="utf-8")
            seed.write_bytes(self.seed_state)
            command = [sys.executable, str(CONTROLLER / "rehearsal_manifest.py"), "--signed-job", str(signed),
                       "--state-seed-receipt", str(receipt), "--state-seed", str(seed)]
            env = {"PATH": directory, "PYTHONDONTWRITEBYTECODE": "1"}
            output = subprocess.run([*command, "--render-inputs", str(inputs)], env=env, capture_output=True,
                                    text=True, timeout=60, check=True)
            rendered = json.loads(output.stdout)
            self.assertEqual(output.stderr, "")
            for document in (output.stdout, json.dumps(rendered["manifest"])):
                rehearsal.write_text(document, encoding="utf-8")
                result = subprocess.run([*command, "--rehearsal-job", str(rehearsal)], env=env, capture_output=True,
                                        text=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), rendered["verification"])
                self.assertEqual(result.stderr, "")

            provider = readiness_fixture.RehearsalReadinessTest()
            provider.setUp()
            provider.job["spec"] = copy.deepcopy(rendered["manifest"]["spec"])
            provider.execution["spec"] = copy.deepcopy(rendered["manifest"]["spec"]["template"]["spec"])
            verified = rendered["verification"]
            provider.receipt.update(attemptNonce=ATTEMPT, stateNamespace=self.seed_receipt["namespace"],
                seedStateSha256=verified["seedStateSha256"], neonRole=verified["neonRole"],
                neonDatabase=verified["neonDatabase"], neonBranch=verified["neonBranch"], neonEndpoint=verified["neonEndpoint"])
            readiness = [sys.executable, str(CONTROLLER / "rehearsal_readiness.py"), "--manifest", str(rehearsal)]
            for name, evidence in (("job-export", provider.job), ("execution-export", provider.execution),
                                   ("stdout-export", [provider.entry])):
                path = root / (name + ".json")
                path.write_text(json.dumps(evidence), encoding="utf-8")
                readiness.extend(["--" + name, str(path)])

            for document in (output.stdout, json.dumps(rendered["manifest"])):
                rehearsal.write_text(document, encoding="utf-8")
                result = subprocess.run([*readiness, "--reviewed-manifest-sha", verified["manifestSha256"]], env=env,
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(result.stdout)
                self.assertEqual(report["status"], "REHEARSAL_READINESS_EXECUTION_VERIFIED")
                self.assertEqual(report["manifestSha256"], verified["manifestSha256"])
                self.assertEqual(report["receiptSha256"], manifest.digest(provider.receipt))

            rehearsal.write_text(output.stdout, encoding="utf-8")
            result = subprocess.run([*readiness, "--reviewed-manifest-sha", manifest.digest(rendered)], env=env,
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertIn("independently reviewed digest", result.stderr)

    def test_readiness_job_rejects_conflicting_renderer_output(self):
        rendered = self.render()
        report = rendered["verification"]
        with tempfile.TemporaryDirectory() as directory:
            document = Path(directory) / "job.json"
            documents = (
                ({"manifest": rendered["manifest"]}, "Malformed rehearsal renderer output"),
                ({**rendered, "verification": []}, "Malformed rehearsal renderer output"),
                ({**rendered, "verification": {**report, "manifestSha256": "0" * 64}}, "verification differs"),
                ({**rendered, "verification": {**report, "rehearsalExecutionAuthorized": True}}, "verification differs"),
            )
            for evidence, error in documents:
                with self.subTest(error=error):
                    document.write_text(json.dumps(evidence), encoding="utf-8")
                    with self.assertRaisesRegex(manifest.HandoffError, error):
                        manifest.read_readiness_job(document)

    def transition_inputs(self):
        before = copy.deepcopy(self.baseline)
        before["metadata"].update(namespace="211508256780", uid=transition.h.promotion["UID"], generation=40,
                                  resourceVersion="fixture-version", labels={"cloud.googleapis.com/location": "us-west1"})
        previous = failed_execution()
        previous["kind"] = "Execution"
        execution_meta = previous["metadata"]
        execution_meta.update(name=manifest.JOB + "-fixture", namespace=before["metadata"]["namespace"])
        execution_meta["labels"]["run.googleapis.com/jobGeneration"] = "40"
        before["status"] = {"observedGeneration": 40, "executionCount": 34,
                            "conditions": [{"type": "Ready", "status": "True"}],
                            "latestCreatedExecution": {"name": execution_meta["name"], "completionStatus": "EXECUTION_FAILED"}}
        baseline_spec = copy.deepcopy(before["spec"])
        transition.h.promotion["container"](baseline_spec)["image"] = transition.h.IMAGE
        self.enterContext(patch.object(transition.h, "SPEC_HASH", transition.checksum(baseline_spec)))
        task(before)["containers"][0]["image"] = transition.checked_image(transition.DEPLOYED_DIGEST)
        index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [
            {"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": "sha256:" + "d" * 64,
             "platform": {"os": "linux", "architecture": "amd64"}}]}).encode()
        candidate_digest = "sha256:" + hashlib.sha256(index).hexdigest()
        preview = transition.preview_rehearsal_image_transition(before, previous, "a" * 40, candidate_digest, update_worker=True)
        self.container["image"] = preview["plan"]["candidateImage"]
        return before, previous, index, preview

    def test_manifest_uses_reviewed_transition_and_no_after_job_or_hand_edited_candidate(self):
        before, previous, index, preview = self.transition_inputs()
        reviewed_sha = preview["planSha256"]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            plan, job, execution, oci, rehearsal, receipt, seed, inputs = [
                root / f"{name}.json" for name in ("plan", "job", "execution", "oci", "rehearsal", "receipt", "seed", "inputs")]
            for path, value in ((plan, preview), (job, before), (execution, previous), (rehearsal, self.rehearsal),
                                (receipt, self.seed_receipt), (inputs, self.render_inputs)):
                path.write_text(json.dumps(value), encoding="utf-8")
            oci.write_bytes(index)
            seed.write_bytes(self.seed_state)
            args = ["rehearsal_manifest.py", "--transition-plan", str(plan), "--reviewed-plan-sha", reviewed_sha,
                    "--before-job", str(job), "--latest-execution", str(execution), "--controller-index", str(oci),
                    "--state-seed-receipt", str(receipt), "--state-seed", str(seed)]
            with patch.object(sys, "argv", [*args, "--rehearsal-job", str(rehearsal)]), patch("builtins.print") as output:
                manifest.main()
            report = json.loads(output.call_args.args[0])
            with patch.object(sys, "argv", [*args, "--render-inputs", str(inputs)]), patch("builtins.print") as output:
                manifest.main()
            rendered = json.loads(output.call_args.args[0])
            self.assertEqual(rendered["verification"]["planSha256"], reviewed_sha)
            self.assertEqual(rendered["verification"]["signedSpecSha256"], report["signedSpecSha256"])
            self.assertEqual(rendered["verification"]["controllerAmd64Image"], report["controllerAmd64Image"])
            self.assertEqual(task(rendered["manifest"])["containers"][0]["image"], preview["plan"]["candidateImage"])
            args[args.index("--reviewed-plan-sha") + 1] = "0" * 64
            with patch.object(sys, "argv", [*args, "--render-inputs", str(inputs)]), patch("builtins.print") as output, \
                    patch.object(sys, "stderr"), self.assertRaises(SystemExit) as held:
                manifest.main()
            self.assertEqual(held.exception.code, 1)
            output.assert_not_called()
        self.assertEqual(report["planSha256"], reviewed_sha)
        self.assertEqual(report["signedSpecSha256"], preview["plan"]["candidateSpecSha256"])
        self.assertEqual(report["controllerAmd64Image"], transition.checked_image("sha256:" + "d" * 64))
        self.assertFalse(report["rehearsalExecutionAuthorized"])
        self.assertNotIn("PBOS_DATABASE_URL", json.dumps(report))

    def test_transition_bridge_rejects_changed_plan_index_and_current_worker_pin(self):
        before, previous, index, preview = self.transition_inputs()
        approval = preview["planSha256"]
        image_only = transition.preview_rehearsal_image_transition(before, previous, preview["plan"]["candidateCore"],
                                                                  "sha256:" + hashlib.sha256(index).hexdigest())
        for plan, sha, raw in ((dict(preview, missionAuthorized=True), approval, index),
                               (preview, "0" * 64, index), (preview, approval, index + b"\n"),
                               (image_only, image_only["planSha256"], index)):
            with self.subTest(plan=plan["plan"]["schema"], sha=sha, size=len(raw)), self.assertRaises(ValueError):
                manifest.verify_manifest_for_transition(self.rehearsal, self.seed_receipt, self.seed_state, plan, sha,
                                                        before, previous, raw)

    def test_manifest_uses_the_protected_generation_41_workflow_summary(self):
        before, previous, index, original = self.transition_inputs()
        before["metadata"]["generation"] = transition.REHEARSAL_GENERATION
        before["status"]["observedGeneration"] = transition.REHEARSAL_GENERATION
        previous["metadata"]["name"] = transition.terminal.JOB + "-gj87g"
        before["status"]["latestCreatedExecution"]["name"] = previous["metadata"]["name"]
        signed, = task(before)["containers"]
        signed["image"] = transition.checked_image(transition.REHEARSAL_CONTROLLER_DIGEST)
        set_env(signed, "PBOS_PLAYBOOK_IMAGE", transition.REHEARSAL_WORKER_IMAGE)
        self.enterContext(patch.object(transition, "REHEARSAL_SPEC_SHA", transition.checksum(before["spec"])))
        self.enterContext(patch.object(transition, "REHEARSAL_EXECUTION_SHA", transition.checksum(previous)))
        core = original["plan"]["candidateCore"]
        image_digest = original["plan"]["candidateImage"].rsplit("@", 1)[1]
        bare = transition.preview_rehearsal_image_transition(before, previous, core, image_digest)
        reviewed_sha = bare["planSha256"]
        with patch.object(protected_rollout, "check_run_scope"), patch.object(
                transition, "read_rehearsal_transition_baseline", return_value=(before, previous)):
            protected = protected_rollout.run("plan", "1", core, image_digest, "", index)
        self.assertEqual(protected["plan"]["schema"], transition.REFRESH_SCHEMA)
        candidate, report = manifest.transition_candidate(protected, reviewed_sha, before, previous, index)
        self.assertEqual((candidate, report), manifest.transition_candidate(bare, reviewed_sha, before, previous, index))
        self.assertEqual(report["controllerAmd64Image"], protected["controllerAmd64Image"])

        missing_comment = {k: v for k, v in protected.items() if k != "requiredApprovalComment"}
        for modified in (missing_comment,
                         dict(protected, requiredApprovalComment="Approved"),
                         dict(protected, controllerAmd64Image=bare["plan"]["candidateImage"]),
                         dict(protected, unknown=True),
                         dict(protected, missionAuthorized=True),
                         dict(protected, plan=dict(protected["plan"], executionCount=35))):
            with self.subTest(modified=modified), self.assertRaises(manifest.HandoffError):
                manifest.transition_candidate(modified, reviewed_sha, before, previous, index)


if __name__ == "__main__":
    unittest.main()
