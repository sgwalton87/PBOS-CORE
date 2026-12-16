"""Scope-aware forward rehearsal parity validation.

No execution authority. Historical receipt rules remain unchanged.
"""
import re
import hashlib
import json
from pathlib import Path

from writer_handoff import require

HASH = re.compile(r"[a-f0-9]{64}")


def digest(value):
    return hashlib.sha256(
        json.dumps(
            value,
            sort_keys=True,
            separators=(",", ":")
        ).encode()
    ).hexdigest()


def controller_scope(deployment, mission, rehearsal):
    """The generation 54 split must be explicit in both independent records."""
    root = Path(__file__).resolve().parents[2]
    controller = json.loads((root / "pbos/production-runtime/mission001-a1-controller.json").read_text())
    if deployment is None or deployment.get("jobGeneration") != controller["armedGeneration"]:
        return {}
    prior = json.loads((root / "infra/mb03/mission-001-forward-candidate.json").read_text())["deployment"]
    require(deployment.get("jobUid") == prior["jobUid"] and
            deployment.get("controllerIdentity") == mission.get("controllerIdentity") == controller["serviceAccount"] and
            rehearsal.get("controllerIdentity") == prior["controllerIdentity"],
            "Forward parity controller identity mismatch")
    return {"controllerIdentity": "scopeIdentity"}


def check_scope_aware_parity(
    mission_contract,
    rehearsal_contract,
    reviewed,
    independently_observed,
    *, deployment=None,
):
    require(
        reviewed.get("schema") ==
        "pbos.mb03.scope-aware-parity.v1",
        "Forward parity schema mismatch"
    )

    require(
        reviewed.get("missionExecutionAuthorized") is False,
        "Parity evidence cannot authorize execution"
    )

    require(
        reviewed == independently_observed,
        "Independently observed parity evidence differs"
    )

    require(
        set(mission_contract) == set(rehearsal_contract),
        "Contract field mismatch"
    )

    scope_fields = {
        "authorization",
        "credentialReferences",
        "controllerEntrypoint",
        "inputData",
        "repositoryId",
        "stateDestination",
        "evidenceDestination",
        "isolationPolicy",
        "publisherPath",
        "verifierPath",
    }

    scope_fields.update(controller_scope(deployment, mission_contract, rehearsal_contract))
    expected_differences = {}

    for key in sorted(mission_contract):
        mission_value = mission_contract[key]
        rehearsal_value = rehearsal_contract[key]

        require(
            isinstance(mission_value, str)
            and bool(mission_value.strip())
            and isinstance(rehearsal_value, str)
            and bool(rehearsal_value.strip()),
            "Missing contract field: " + key
        )

        if mission_value != rehearsal_value:
            require(
                key in scope_fields,
                "Unapproved parity difference: " + key
            )

            expected_differences[key] = {
                "mission": mission_value,
                "rehearsal": rehearsal_value,
            }

    require(
        reviewed.get("differences") == expected_differences,
        "Incomplete or substituted parity differences"
    )

    profiles = reviewed.get("isolationProfiles", {})

    require(
        set(profiles) == {"mission", "rehearsal"},
        "Missing independent isolation profiles"
    )

    for name, contract in (
        ("mission", mission_contract),
        ("rehearsal", rehearsal_contract),
    ):
        profile = profiles[name]

        require(
            isinstance(profile, str)
            and HASH.fullmatch(profile),
            "Malformed isolation profile"
        )

        require(
            profile == contract.get("isolationPolicy"),
            "Isolation profile binding mismatch"
        )

    require(
        reviewed.get("missionContractSha256") ==
        digest(mission_contract),
        "Mission contract digest mismatch"
    )

    require(
        reviewed.get("rehearsalContractSha256") ==
        digest(rehearsal_contract),
        "Rehearsal contract digest mismatch"
    )

    return {
        "status": "SCOPE_AWARE_PARITY_BINDINGS_VERIFIED",
        "paritySha256": digest(reviewed),
        "missionExecutionAuthorized": False,
        "certificationGranted": False,
    }


REVIEWER_ID = 359396399

REVIEW_ISSUE = (
    "https://api.github.com/repos/"
    "sgwalton87/PBOS-CORE/issues/95"
)

REVIEW_PREFIX = (
    "Independently verified MB-03 forward parity PASS "
)


def verify_independent_parity_review(
    reviewed,
    review,
    expected_comment,
):
    """Validate an independently retrieved GitHub review.

    The caller must obtain the record directly from GitHub.
    A locally supplied review is not independent evidence.
    """
    require(
        type(expected_comment) is int
        and expected_comment > 0,
        "Missing independent parity review ID"
    )

    require(
        type(review.get("id")) is int
        and review["id"] == expected_comment,
        "Independent parity review ID mismatch"
    )

    require(
        review.get("issue_url") == REVIEW_ISSUE,
        "Independent parity review issue mismatch"
    )

    user = review.get("user", {})

    require(
        user.get("id") == REVIEWER_ID
        and user.get("login") == "PlaybookNoReply",
        "Independent parity reviewer mismatch"
    )

    expected_body = REVIEW_PREFIX + digest(reviewed)

    require(
        isinstance(review.get("body"), str)
        and review["body"].strip() == expected_body,
        "Independent parity review digest mismatch"
    )

    return {
        "reviewComment": expected_comment,
        "reviewerId": REVIEWER_ID,
        "paritySha256": digest(reviewed),
        "missionExecutionAuthorized": False,
    }


def verify_reviewed_forward_parity(
    mission_contract,
    rehearsal_contract,
    reviewed,
    independently_observed,
    expected_comment,
    *, deployment=None,
):
    """Read the independent review through the existing GitHub API."""
    from writer_handoff import gh_json

    require(
        type(expected_comment) is int
        and expected_comment > 0,
        "Invalid parity review comment"
    )

    path = (
        "repos/sgwalton87/PBOS-CORE/issues/comments/"
        + str(expected_comment)
    )

    review = gh_json(path)

    identity = verify_independent_parity_review(
        reviewed,
        review,
        expected_comment,
    )

    result = check_scope_aware_parity(
        mission_contract,
        rehearsal_contract,
        reviewed,
        independently_observed,
        deployment=deployment,
    )

    require(
        result["paritySha256"] == identity["paritySha256"],
        "Parity review and observation digest mismatch"
    )

    # Read the review again after comparison to detect changes.
    require(
        verify_independent_parity_review(
            reviewed,
            gh_json(path),
            expected_comment,
        ) == identity,
        "Independent parity review changed"
    )

    return {
        **result,
        "independentReview": identity,
    }
