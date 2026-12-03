import copy
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

CONTROLLER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROLLER))
import rehearsal_manifest as manifest

ATTEMPT = "d4a53f92-b93d-49d9-85db-adfc9b0c5870"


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

    def setUp(self):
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
            "PBOS_DISPOSABLE_AUTHORITY_ID": "1eab9688-f032-4484-8e94-8112afa3ec0f",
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
        return manifest.verify_rehearsal_job_manifest(self.signed, self.rehearsal)

    def test_verifies_reviewed_shape_and_hashes_with_exact_storage_routes(self):
        original = copy.deepcopy(self.rehearsal)
        self.assertEqual(self.verify(), {
            "status": "REHEARSAL_READINESS_MANIFEST_VERIFIED", "job": manifest.REHEARSAL_JOB,
            "attemptNonce": ATTEMPT, "controllerImage": manifest.h.CONTROLLER + "e" * 64,
            "workerImage": manifest.REHEARSAL_WORKER_IMAGE, "signedSpecSha256": manifest.digest(self.signed["spec"]),
            "manifestSha256": manifest.digest(original), "rehearsalExecutionAuthorized": False,
            "missionExecutionAuthorized": False, "bindings": {
                "stateDestination": f"gs://pbos-genesis-staging-mb03-rehearsal/rehearsals/{ATTEMPT}/state",
                "evidenceDestination": f"gs://pbos-genesis-staging-mb03-rehearsal/rehearsals/{ATTEMPT}/evidence",
                "dispatchJournal": "gs://pbos-genesis-staging-mb03-rehearsal-journal",
            }})
        self.assertEqual(self.rehearsal, original)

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
            signed, rehearsal = root / "signed.json", root / "rehearsal.json"
            for path, value in ((signed, self.signed), (rehearsal, self.rehearsal)):
                path.write_text(json.dumps(value), encoding="utf-8")
            command = [sys.executable, str(CONTROLLER / "rehearsal_manifest.py"), "--signed-job", str(signed),
                       "--rehearsal-job", str(rehearsal)]
            result = subprocess.run(command, env={"PATH": directory, "PYTHONDONTWRITEBYTECODE": "1"},
                                    capture_output=True, text=True, timeout=10, check=True)
            self.assertEqual(json.loads(result.stdout)["manifestSha256"], manifest.digest(self.rehearsal))
            self.assertEqual(result.stderr, "")


if __name__ == "__main__":
    unittest.main()
