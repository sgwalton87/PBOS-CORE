"""One protected staging broker revision, using the observed generation-1 precondition."""
import argparse
import copy
import hashlib
import http.client
import json
import runpy
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
NAME = "pbos-mb03-model-broker"
UID = "213c19f7-57c9-41d9-b00a-40e84b71926d"
BASE = "/apis/serving.knative.dev/v1/namespaces/pbos-genesis-staging"
SERVICE = BASE + "/services/" + NAME
PREVIOUS = NAME + "-00001-xxc"
PACKAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-staging/mb03-model-broker"
OLD = PACKAGE + "@sha256:f3d4813822d729e2915f773b35e80d17879c87883e71e3f6b91b4b50d34dd7d1"
IMAGE = PACKAGE + "@sha256:5c4e8b2092cf7cc26e431a0311bd213c0629c78bd5b6cf03d82420822275f6f2"
INDEX = HERE.parents[1] / "infra/mb03/model-broker-c5cb905.index.json"
readiness = runpy.run_path(str(HERE / "verify-existing-readiness.py"))
BASE_SPEC = "9a23064b9224578dea9d6eb65d66a041a8272a0c26b8c325a634954b04ea361b"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_ready(service, generation):
    meta, status = service["metadata"], service["status"]
    require(meta["uid"] == UID and meta["name"] == NAME and meta["namespace"] == "211508256780"
            and meta["resourceVersion"], "Wrong staging broker identity or missing version")
    require(str(meta["generation"]) == str(status["observedGeneration"]) == str(generation),
            "Broker generation changed or is still reconciling")
    require([c["status"] for c in status["conditions"] if c["type"] == "Ready"] == ["True"],
            "Broker is not Ready")
    name = status["latestReadyRevisionName"]
    require(name == status["latestCreatedRevisionName"] and
            status["traffic"] == [{"revisionName": name, "latestRevision": True, "percent": 100}],
            "Expected one Ready revision serving all traffic")
    return name


def manifest(service):
    require(check_ready(service, 1) == PREVIOUS, "Unexpected serving baseline")
    encoded = json.dumps(service["spec"], sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(encoded).hexdigest() == BASE_SPEC, "Generation-1 service specification drift")
    result = {k: copy.deepcopy(service[k]) for k in ("apiVersion", "kind", "spec")}
    meta = service["metadata"]
    # Carry the original resourceVersion through preview and the single write.
    result["metadata"] = {k: copy.deepcopy(meta[k]) for k in ("name", "namespace", "resourceVersion", "labels")}
    require(meta["annotations"].get("run.googleapis.com/ingress") == "all"
            and meta["annotations"].get("run.googleapis.com/maxScale") == "20", "Service ingress or scaling drift")
    # Preserve configuration annotations. Exclude provider-reported status/identity fields.
    ignored = {"run.googleapis.com/ingress-status", "run.googleapis.com/urls", "run.googleapis.com/operation-id",
               "serving.knative.dev/creator", "serving.knative.dev/lastModifier"}
    result["metadata"]["annotations"] = {k: v for k, v in meta["annotations"].items() if k not in ignored}
    spec = result["spec"]["template"]["spec"]
    container, = spec["containers"]
    container["image"] = IMAGE
    upstream, = [v["secret"] for v in spec["volumes"] if v["secret"]["secretName"] == "mb03-model-upstream-api-key"]
    require(upstream["items"] == [{"key": "2", "path": "key"}], "Unexpected upstream mount")
    upstream["items"][0]["key"] = "3"
    return result


def check_settings(service, expected):
    require(service["spec"] == expected["spec"], "Cloud Run returned different broker settings")
    for key, value in expected["metadata"]["annotations"].items():
        require(service["metadata"]["annotations"].get(key) == value, "Changed service annotation " + key)
    require(service["metadata"]["labels"] == expected["metadata"]["labels"], "Changed service labels")


def rollout(request, apply=False, pause=time.sleep):
    # Verify the index bytes and unique runtime child before any write.
    runtime_image = readiness["execution_image"](IMAGE, INDEX)
    original = request("GET", SERVICE)
    candidate = manifest(original)
    prior = request("GET", BASE + "/revisions/" + PREVIOUS)
    require(prior["status"]["imageDigest"] == OLD, "Serving rollback digest changed")
    preview = request("PUT", SERVICE + "?dryRun=all", candidate)
    check_settings(preview, candidate)
    require(request("GET", SERVICE)["metadata"]["resourceVersion"] == candidate["metadata"]["resourceVersion"],
            "Service changed during server preview")
    if not apply:
        return {"serverPreview": "passed", "baseline": PREVIOUS, "candidate": IMAGE, "upstreamVersion": 3}
    try:
        request("PUT", SERVICE, candidate)
    except (OSError, http.client.HTTPException, json.JSONDecodeError):
        # A write can commit before transport fails. Reconcile through reads only.
        pass
    for _ in range(60):
        current = request("GET", SERVICE)
        generation = str(current["metadata"]["generation"])
        require(current["metadata"]["uid"] == UID and generation in ("1", "2"), "Concurrent broker change")
        if generation == "2" and str(current["status"].get("observedGeneration")) == "2":
            ready = [c["status"] for c in current["status"]["conditions"] if c["type"] == "Ready"]
            if ready in (["True"], ["False"]):
                name = check_ready(current, 2)
                require(name != PREVIOUS, "Old revision is still serving")
                check_settings(current, candidate)
                revision = request("GET", BASE + "/revisions/" + name)
                require(revision["metadata"]["name"] == name and revision["status"]["imageDigest"] == runtime_image
                        and [c["status"] for c in revision["status"]["conditions"] if c["type"] == "Ready"] == ["True"],
                        "Serving revision readiness or digest mismatch")
                # Cloud Run may normalize image names and add container defaults on revisions.
                actual = revision["spec"]
                expected = candidate["spec"]["template"]["spec"]
                require(actual["serviceAccountName"] == expected["serviceAccountName"]
                        and actual["volumes"] == expected["volumes"]
                        and len(actual["containers"]) == 1 and all(
                            actual["containers"][0].get(k) == expected["containers"][0][k]
                            for k in ("env", "volumeMounts")), "Serving revision identity, environment or mounts differ")
                require(all(actual["containers"][0].get(k, []) == expected["containers"][0].get(k, [])
                            for k in ("command", "args")), "Serving revision command or arguments differ")
                return {"generation": 2, "servingRevision": name, "percent": 100, "image": IMAGE,
                        "servingImage": runtime_image, "upstreamVersion": 3}
        pause(4)
    raise ValueError("Rollout unconfirmed. Reconcile the existing service before further action.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    cloud = readiness["cloud_request"]
    print(json.dumps(rollout(cloud, args.apply), indent=2))
