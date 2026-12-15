import copy
import importlib.util
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

HERE = Path(__file__).resolve().parent
module = importlib.util.spec_from_file_location("broker_rollout", HERE.parent / "rollout_model_broker.py")
broker = importlib.util.module_from_spec(module)
module.loader.exec_module(broker)


class BrokerRolloutTests(unittest.TestCase):
    def setUp(self):
        self.live = json.loads((HERE / "fixtures/broker-generation-one.json").read_text())
        self.transition = broker.INITIAL
        self.lost_response = False
        self.writes = 0
        self.serving_digest = broker.PACKAGE + "@sha256:607de14a8322795645fb7391c68cec6927409c92a53e9ddde35d50d7ef2cf1b6"

    def api(self, method, path, body=None):
        if method == "GET" and path == broker.SERVICE:
            return copy.deepcopy(self.live)
        if path.endswith(self.transition.previous_revision):
            return {"status": {"imageDigest": self.transition.previous_runtime_image}}
        if method == "GET" and "/revisions/" in path:
            return {"metadata": {"name": path.rsplit("/", 1)[1]}, "status": {"imageDigest": self.serving_digest,
                    "conditions": [{"type": "Ready", "status": "True"}]},
                    "spec": copy.deepcopy(self.live["spec"]["template"]["spec"])}
        self.assertEqual(method, "PUT")
        self.assertEqual(body["metadata"]["resourceVersion"], "fixture-version")
        if path.endswith("?dryRun=all"):
            return copy.deepcopy(body)
        self.assertEqual(path, broker.SERVICE)
        self.writes += 1
        generation = self.transition.generation + 1
        self.live["metadata"]["generation"] = generation
        self.live["spec"] = copy.deepcopy(body["spec"])
        name = f"{broker.NAME}-{generation:05d}-example"
        self.live["status"].update(observedGeneration=generation, latestReadyRevisionName=name, latestCreatedRevisionName=name)
        self.live["status"]["traffic"][0]["revisionName"] = name
        if self.lost_response:
            raise ConnectionResetError()

    def test_preview_only_changes_image_and_upstream_version(self):
        expected = copy.deepcopy(self.live["spec"])
        spec = expected["template"]["spec"]
        spec["containers"][0]["image"] = broker.IMAGE
        spec["volumes"][1]["secret"]["items"][0]["key"] = "3"
        self.assertEqual(broker.manifest(self.live)["spec"], expected)
        self.assertEqual(broker.rollout(self.api)["serverPreview"], "passed")
        self.assertEqual(self.writes, 0)

    def use_generation_two(self):
        self.transition = broker.STREAM_REFRESH
        self.live["spec"] = broker.manifest(self.live)["spec"]
        self.live["metadata"]["generation"] = 2
        name = self.transition.previous_revision
        self.live["status"].update(observedGeneration=2, latestReadyRevisionName=name, latestCreatedRevisionName=name)
        self.live["status"]["traffic"][0]["revisionName"] = name
        self.serving_digest = broker.PACKAGE + "@sha256:4ec4c0a68eb21b4a1ce75dd7805bb67e252ff725ff5974174461adfdfd974108"

    def test_refresh_only_changes_image_and_confirms_lost_write(self):
        self.use_generation_two()
        expected = copy.deepcopy(self.live["spec"])
        expected["template"]["spec"]["containers"][0]["image"] = self.transition.candidate_image
        self.assertEqual(broker.manifest(self.live, self.transition)["spec"], expected)
        self.lost_response = True
        result = broker.rollout(self.api, apply=True, transition=self.transition)
        self.assertEqual(result["generation"], 3)
        self.assertEqual(result["servingImage"], self.serving_digest)
        self.assertEqual(self.writes, 1)

    def test_generation_three_worker_fix_uses_reviewed_linux_image_only(self):
        self.use_generation_two()
        broker.rollout(self.api, apply=True, transition=self.transition)
        self.live["status"].update(latestReadyRevisionName=broker.NAME + "-00003-x6r",
                                   latestCreatedRevisionName=broker.NAME + "-00003-x6r")
        self.live["status"]["traffic"][0]["revisionName"] = broker.NAME + "-00003-x6r"
        with tempfile.TemporaryDirectory() as folder, patch.object(broker, "WORKER_FIX_INDEX", Path(folder) / "index.json"):
            with self.assertRaisesRegex(ValueError, "Missing reviewed"):
                broker.worker_fix_transition()
            original = broker.STREAM_REFRESH.index.read_bytes()
            broker.WORKER_FIX_INDEX.write_bytes(original + b" ")
            with self.assertRaisesRegex(ValueError, "runnable broker image"):
                broker.worker_fix_transition()
            index = json.loads(original)
            linux, = [item for item in index["manifests"] if item["platform"]["architecture"] == "amd64"]
            linux["digest"] = "sha256:" + "a" * 64
            broker.WORKER_FIX_INDEX.write_text(json.dumps(index))
            self.transition = broker.worker_fix_transition()
            expected = copy.deepcopy(self.live["spec"])
            expected["template"]["spec"]["containers"][0]["image"] = self.transition.candidate_image
            self.assertEqual(broker.manifest(self.live, self.transition)["spec"], expected)
            self.serving_digest = broker.PACKAGE + "@" + linux["digest"]
            self.writes = 0
            self.lost_response = True
            receipt = broker.rollout(self.api, apply=True, transition=self.transition)
            self.assertEqual((receipt["generation"], receipt["servingImage"], self.writes), (4, self.serving_digest, 1))

    def test_generation_four_worker_choice_uses_published_image_only(self):
        self.use_generation_two()
        for transition in (broker.worker_fix_transition(), broker.WORKER_CHOICE):
            broker.rollout(self.api, apply=True, transition=self.transition)
            self.live["status"].update(latestReadyRevisionName=transition.previous_revision,
                                       latestCreatedRevisionName=transition.previous_revision)
            self.live["status"]["traffic"][0]["revisionName"] = transition.previous_revision
            self.transition = transition
            self.serving_digest = broker.readiness["execution_image"](transition.candidate_image, transition.index)

        self.assertEqual(self.serving_digest, broker.PACKAGE +
                         "@sha256:6e3fa81110014e07b0d8ec617926654267a6540f9035ba97b9e42391a6d4001c")
        expected = copy.deepcopy(self.live["spec"])
        expected["template"]["spec"]["containers"][0]["image"] = self.transition.candidate_image
        self.assertEqual(broker.manifest(self.live, self.transition)["spec"], expected)
        self.writes = 0
        with self.assertRaisesRegex(ValueError, "rollback digest changed"):
            def stale_revision(method, path, body=None):
                if path.endswith(self.transition.previous_revision):
                    return {"status": {"imageDigest": broker.OLD}}
                return self.api(method, path, body)
            broker.rollout(stale_revision, apply=True, transition=self.transition)
        self.assertEqual(self.writes, 0)
        self.lost_response = True
        receipt = broker.rollout(self.api, apply=True, transition=self.transition)
        self.assertEqual((receipt["generation"], receipt["servingImage"], self.writes), (5, self.serving_digest, 1))

    def test_bounded_closing_changes_only_generation_five_image(self):
        self.use_generation_two()
        for transition in (broker.worker_fix_transition(), broker.WORKER_CHOICE, broker.BOUNDED_CLOSING):
            broker.rollout(self.api, apply=True, transition=self.transition)
            self.live["status"].update(latestReadyRevisionName=transition.previous_revision,
                                       latestCreatedRevisionName=transition.previous_revision)
            self.live["status"]["traffic"][0]["revisionName"] = transition.previous_revision
            self.transition = transition
            self.serving_digest = broker.readiness["execution_image"](transition.candidate_image, transition.index)
        expected = copy.deepcopy(self.live["spec"])
        expected["template"]["spec"]["containers"][0]["image"] = self.transition.candidate_image
        self.assertEqual(broker.manifest(self.live, self.transition)["spec"], expected)
        self.writes = 0
        receipt = broker.rollout(self.api, apply=True, transition=self.transition)
        self.assertEqual((receipt["generation"], self.writes), (6, 1))
        self.assertEqual(receipt["servingImage"], broker.PACKAGE +
                         "@sha256:d344c74daa5d6db0a9e23530670d0288313fbf1031d2eab387fbfa61a9ef28de")

    def test_refresh_rejects_wrong_baseline_and_secret_version(self):
        with self.assertRaisesRegex(ValueError, "generation"):
            broker.rollout(self.api, apply=True, transition=broker.STREAM_REFRESH)
        self.use_generation_two()
        self.live["spec"]["template"]["spec"]["volumes"][1]["secret"]["items"][0]["key"] = "2"
        with self.assertRaisesRegex(ValueError, "specification drift"):
            broker.rollout(self.api, apply=True, transition=self.transition)
        self.assertEqual(self.writes, 0)

    def test_lost_ack_reads_existing_revision(self):
        self.lost_response = True
        self.assertEqual(broker.rollout(self.api, True)["generation"], 2)
        self.assertEqual(self.writes, 1)

    def test_rejects_generation_or_spec_drift_before_write(self):
        for field, value in (("generation", 2), ("generation", True), ("generation", 1.5), ("uid", "other")):
            with self.subTest(field=field):
                with self.assertRaises(ValueError):
                    broker.manifest(dict(self.live, metadata={**self.live["metadata"], field: value}))
        self.live["spec"]["template"]["spec"]["containers"][0]["env"].pop()
        with self.assertRaisesRegex(ValueError, "specification drift"):
            broker.rollout(self.api, True)
        self.assertEqual(self.writes, 0)

    def test_preview_rejects_extra_configuration_annotation_before_apply(self):
        def preview(method, path, body=None):
            result = self.api(method, path, body)
            if path.endswith("?dryRun=all"):
                result["metadata"]["annotations"]["example.com/unreviewed-setting"] = "fixture"
            return result
        with self.assertRaisesRegex(ValueError, "configuration annotations"):
            broker.rollout(preview, apply=True)
        self.assertEqual(self.writes, 0)

    def test_readback_checks_configuration_and_allows_new_provider_operation_id(self):
        def readback(method, path, body=None):
            result = self.api(method, path, body)
            if self.writes and path == broker.SERVICE and method == "GET":
                result["metadata"]["annotations"].update(extra)
            return result
        for extra, acceptable in [({"run.googleapis.com/operation-id": "provider-operation"}, True),
                                  ({"example.com/unreviewed-setting": "fixture"}, False)]:
            with self.subTest(extra=extra):
                self.setUp()
                if acceptable:
                    self.assertEqual(broker.rollout(readback, apply=True)["generation"], 2)
                else:
                    with self.assertRaisesRegex(ValueError, "configuration annotations"):
                        broker.rollout(readback, apply=True)
                self.assertEqual(self.writes, 1)

    def test_changed_resource_version_after_preview_stops_write(self):
        def concurrent(method, path, body=None):
            result = self.api(method, path, body)
            if path.endswith("?dryRun=all"):
                self.live["metadata"]["resourceVersion"] = "changed"
            return result
        with self.assertRaisesRegex(ValueError, "changed during server preview"):
            broker.rollout(concurrent, True)
        self.assertEqual(self.writes, 0)

    def test_attestation_is_not_the_serving_child(self):
        self.serving_digest = broker.PACKAGE + "@sha256:6dff67e1e307033b0d189bebb89adc211d6d928d5be14dcb681bf7f2320601fd"
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            broker.rollout(self.api, True)
        self.assertEqual(self.writes, 1)

    def test_wrong_serving_digest_fails_after_single_update(self):
        self.serving_digest = broker.OLD
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            broker.rollout(self.api, True)
        self.assertEqual(self.writes, 1)

    def test_ready_revision_with_different_startup_command_is_held(self):
        def drift(method, path, body=None):
            result = self.api(method, path, body)
            if "/revisions/" in path and not path.endswith(broker.PREVIOUS):
                result["spec"]["containers"][0]["command"] = ["/bin/true"]
            return result
        with self.assertRaisesRegex(ValueError, "command"):
            broker.rollout(drift, True)
        self.assertEqual(self.writes, 1)

    def test_unhealthy_candidate_holds_promotion_after_one_update(self):
        def degraded(method, path, body=None):
            result = self.api(method, path, body)
            if method == "GET" and path == broker.SERVICE and self.writes:
                result["status"]["conditions"][0]["status"] = "False"
            return result
        with self.assertRaisesRegex(ValueError, "not Ready"):
            broker.rollout(degraded, True)
        self.assertEqual(self.writes, 1)
