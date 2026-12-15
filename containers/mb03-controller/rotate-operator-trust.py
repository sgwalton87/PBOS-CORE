"""Rotate only the registered public key and controller image on the existing recovery job."""
import hashlib
import http.client
import json
import re
import runpy
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
rollout = runpy.run_path(str(HERE / "promote-recovery-image.py"))
require = rollout["require"]
ENDPOINT = rollout["ENDPOINT"]
BASELINE_SHA = "c6fdf4816dd1c6c63584e66da0be34c2c1b1461a474f95e17c0a7a40c36319e1"
OLD = "db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0"
NEW = "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a"


def rotate_spec(spec, image):
    registry = rollout["IMAGE"].split("@")[0]
    require(re.fullmatch(re.escape(registry) + r"@sha256:[0-9a-f]{64}", image)
            and image != rollout["IMAGE"], "Expected a new staging controller digest")
    task = spec["template"]["spec"]["template"]["spec"]
    c, = task["containers"]
    require(c["image"] == rollout["IMAGE"] and c["args"][-1] == "--recover-plan-ready",
            "Expected the reviewed recovery controller")
    pin, = [e for e in c["env"] if e["name"] == "PBOS_APPROVAL_PUBLIC_KEY_SHA256"]
    volume, = [v for v in task["volumes"] if v.get("secret", {}).get("secretName") == "mb03-operator-public-key"]
    require(pin["value"] == OLD and volume["secret"]["items"] == [{"key": "1", "path": "public.pem"}],
            "Unexpected previous trust configuration")
    c["image"] = image
    pin["value"] = NEW
    volume["secret"]["items"][0]["key"] = "2"


def activate(image, request, pause=time.sleep):
    live = request("GET", ENDPOINT)
    rollout["lifecycle"](live, 35)
    require(hashlib.sha256(json.dumps(live["spec"], sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            == BASELINE_SHA, "Recovery spec drift")
    expected = rollout["effective_spec"](live["spec"])
    rotate_spec(expected, image)
    manifest = rollout["reviewed_manifest"]()
    rotate_spec(manifest["spec"], image)
    manifest["metadata"].update(namespace=live["metadata"]["namespace"], resourceVersion=live["metadata"]["resourceVersion"])
    meta = live["metadata"]
    require(set(meta.get("labels", {})) <= {"cloud.googleapis.com/location", "run.googleapis.com/lastUpdatedTime"}
            and set(meta.get("annotations", {})) <= {"run.googleapis.com/client-name", "run.googleapis.com/client-version",
            "run.googleapis.com/creator", "run.googleapis.com/lastModifier", "run.googleapis.com/operation-id"},
            "Additional job metadata would be lost")
    preview = request("PUT", ENDPOINT + "?dryRun=all", manifest)
    require(rollout["effective_spec"](preview["spec"]) == expected, "Server preview differs from allowed changes")
    try:
        request("PUT", ENDPOINT, manifest)
    except (OSError, http.client.HTTPException):
        pass  # Reconcile an ambiguous response by reading only.
    for _ in range(30):
        current = request("GET", ENDPOINT)
        require(int(current["metadata"]["generation"]) in (35, 36), "Concurrent staging update")
        if int(current["status"].get("observedGeneration", 0)) == 36:
            rollout["lifecycle"](current, 36)
            require(rollout["effective_spec"](current["spec"]) == expected, "Effective staging spec mismatch")
            return {"job": rollout["JOB"], "generation": 36, "image": image, "publicKeyVersion": 2,
                    "spkiSha256": NEW, "executionCount": 29}
        pause(2)
    raise ValueError("Update unconfirmed; reconcile the existing job")


if __name__ == "__main__":
    image, = sys.argv[1:]
    request = runpy.run_path(str(HERE / "verify-existing-readiness.py"))["cloud_request"]
    print(json.dumps(activate(image, request)))
