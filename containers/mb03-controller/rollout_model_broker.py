"""One protected staging broker revision, using a pinned serving baseline."""
import argparse
import copy
import hashlib
import http.client
import json
import runpy
import time
from pathlib import Path
from typing import NamedTuple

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


class BrokerTransition(NamedTuple):
    generation: int
    previous_revision: str
    previous_runtime_image: str
    spec_sha256: str
    candidate_image: str
    index: Path
    current_upstream_version: str


INITIAL = BrokerTransition(1, PREVIOUS, OLD, BASE_SPEC, IMAGE, INDEX, "2")
STREAM_REFRESH = BrokerTransition(
    generation=2,
    previous_revision=NAME + "-00002-n5l",
    previous_runtime_image=PACKAGE + "@sha256:607de14a8322795645fb7391c68cec6927409c92a53e9ddde35d50d7ef2cf1b6",
    spec_sha256="c436b27a142b6f53285fe57d8c8e782de5856d6dfad963d56fe73c3c00dd1621",
    candidate_image=PACKAGE + "@sha256:cf53c61988453e21fce7373f7710b23d16a5a18aaef3d045933ef2ba4990055a",
    index=HERE.parents[1] / "infra/mb03/model-broker-2dbe969.index.json",
    current_upstream_version="3",
)


WORKER_CHOICE = BrokerTransition(
    generation=4,
    previous_revision=NAME + "-00004-sbb",
    previous_runtime_image=PACKAGE + "@sha256:88bfa4aba1618ec5aa819547b097613f4f5cfde513cc334a38a9507dfa704f2e",
    spec_sha256="6014bf307d5a167b0c5bc7d08886ffd22486f9ff03b6355dd45d414fde3233c2",
    candidate_image=PACKAGE + "@sha256:bb56b1509f0bafe4cd89be4ae54ec1e20e1470cd7859b998655839b1a3fb76df",
    index=HERE.parents[1] / "infra/mb03/model-broker-207757e.index.json",
    current_upstream_version="3",
)


BOUNDED_CLOSING = BrokerTransition(
    generation=5,
    previous_revision=NAME + "-00005-22h",
    previous_runtime_image=PACKAGE + "@sha256:6e3fa81110014e07b0d8ec617926654267a6540f9035ba97b9e42391a6d4001c",
    spec_sha256="edb7bad5f7d70f27c72a3a91173de8f5fb860f2e81de22d50bf511b04b6e5f97",
    candidate_image=PACKAGE + "@sha256:ce7438b2649eb2f05c9f17fa46edcb3964fe1a787cb56f22636817efd8b55b0a",
    index=HERE.parents[1] / "infra/mb03/model-broker-974ec99.index.json",
    current_upstream_version="3",
)


WORKER_FIX_INDEX = HERE.parents[1] / "infra/mb03/model-broker-6f0fce1.index.json"


def worker_fix_transition():
    require(WORKER_FIX_INDEX.is_file(), "Missing reviewed worker fix broker publication index")
    image = PACKAGE + "@sha256:" + hashlib.sha256(WORKER_FIX_INDEX.read_bytes()).hexdigest()
    require(image != STREAM_REFRESH.candidate_image, "Worker fix must use a new broker image")
    previous_image = PACKAGE + "@sha256:4ec4c0a68eb21b4a1ce75dd7805bb67e252ff725ff5974174461adfdfd974108"
    require(readiness["execution_image"](image, WORKER_FIX_INDEX) != previous_image,
            "Worker fix must change the runnable broker image")
    return BrokerTransition(
        generation=3, previous_revision=NAME + "-00003-x6r", previous_runtime_image=previous_image,
        spec_sha256="6cc6c4bea4f1dfa4bd26f2c95d762b68b292d9ab438a72a1118cb2bbe60aa450",
        candidate_image=image, index=WORKER_FIX_INDEX, current_upstream_version="3",
    )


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


def configuration_annotations(metadata):
    # Cloud Run adds status, identity and operation annotations during reconciliation.
    reported = {"run.googleapis.com/ingress-status", "run.googleapis.com/urls", "run.googleapis.com/operation-id",
                "serving.knative.dev/creator", "serving.knative.dev/lastModifier"}
    return {key: value for key, value in metadata.get("annotations", {}).items() if key not in reported}


def manifest(service, transition=INITIAL):
    require(check_ready(service, transition.generation) == transition.previous_revision, "Unexpected serving baseline")
    encoded = json.dumps(service["spec"], sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(encoded).hexdigest() == transition.spec_sha256, "Broker service specification drift")
    result = {k: copy.deepcopy(service[k]) for k in ("apiVersion", "kind", "spec")}
    meta = service["metadata"]
    # Carry the original resourceVersion through preview and the single write.
    result["metadata"] = {k: copy.deepcopy(meta[k]) for k in ("name", "namespace", "resourceVersion", "labels")}
    require(meta["annotations"].get("run.googleapis.com/ingress") == "all"
            and meta["annotations"].get("run.googleapis.com/maxScale") == "20", "Service ingress or scaling drift")
    result["metadata"]["annotations"] = configuration_annotations(meta)
    spec = result["spec"]["template"]["spec"]
    container, = spec["containers"]
    container["image"] = transition.candidate_image
    upstream, = [v["secret"] for v in spec["volumes"] if v["secret"]["secretName"] == "mb03-model-upstream-api-key"]
    require(upstream["items"] == [{"key": transition.current_upstream_version, "path": "key"}], "Unexpected upstream mount")
    upstream["items"][0]["key"] = "3"
    return result


def check_settings(service, expected):
    require(service["spec"] == expected["spec"], "Cloud Run returned different broker settings")
    require(configuration_annotations(service["metadata"]) == configuration_annotations(expected["metadata"]),
            "Cloud Run returned different broker configuration annotations")
    require(service["metadata"]["labels"] == expected["metadata"]["labels"], "Changed service labels")


def rollout(request, apply=False, pause=time.sleep, *, transition=INITIAL):
    # Verify the index bytes and unique runtime child before any write.
    target_generation = transition.generation + 1
    runtime_image = readiness["execution_image"](transition.candidate_image, transition.index)
    original = request("GET", SERVICE)
    candidate = manifest(original, transition)
    prior = request("GET", BASE + "/revisions/" + transition.previous_revision)
    require(prior["status"]["imageDigest"] == transition.previous_runtime_image, "Serving rollback digest changed")
    preview = request("PUT", SERVICE + "?dryRun=all", candidate)
    check_settings(preview, candidate)
    require(request("GET", SERVICE)["metadata"]["resourceVersion"] == candidate["metadata"]["resourceVersion"],
            "Service changed during server preview")
    if not apply:
        return {"serverPreview": "passed", "baseline": transition.previous_revision, "candidate": transition.candidate_image, "upstreamVersion": 3}
    try:
        request("PUT", SERVICE, candidate)
    except (OSError, http.client.HTTPException, json.JSONDecodeError):
        # A write can commit before transport fails. Reconcile through reads only.
        pass
    for _ in range(60):
        current = request("GET", SERVICE)
        generation = str(current["metadata"]["generation"])
        require(current["metadata"]["uid"] == UID and generation in (str(transition.generation), str(target_generation)), "Concurrent broker change")
        if generation == str(target_generation) and str(current["status"].get("observedGeneration")) == generation:
            ready = [c["status"] for c in current["status"]["conditions"] if c["type"] == "Ready"]
            if ready in (["True"], ["False"]):
                name = check_ready(current, target_generation)
                require(name != transition.previous_revision, "Old revision is still serving")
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
                return {"generation": target_generation, "servingRevision": name, "percent": 100,
                        "image": transition.candidate_image,
                        "servingImage": runtime_image, "upstreamVersion": 3}
        pause(4)
    raise ValueError("Rollout unconfirmed. Reconcile the existing service before further action.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--bounded-closing", action="store_true", help="Use the reviewed generation-5 image-only transition")
    modes.add_argument("--worker-choice", action="store_true", help="Use the reviewed generation-4 image-only transition")
    modes.add_argument("--worker-fix", action="store_true", help="Use the reviewed generation-3 image-only transition")
    modes.add_argument("--stream-refresh", action="store_true", help="Use the reviewed generation-2 image-only transition")
    args = parser.parse_args()
    cloud = readiness["cloud_request"]
    transition = INITIAL
    if args.bounded_closing:
        transition = BOUNDED_CLOSING
    elif args.worker_choice:
        transition = WORKER_CHOICE
    elif args.worker_fix:
        transition = worker_fix_transition()
    elif args.stream_refresh:
        transition = STREAM_REFRESH
    print(json.dumps(rollout(cloud, args.apply, transition=transition), indent=2))
