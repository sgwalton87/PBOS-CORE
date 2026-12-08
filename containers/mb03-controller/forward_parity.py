"""Scope-aware forward rehearsal parity validation.

No execution authority. Historical receipt rules remain unchanged.
"""
import re
import hashlib
import json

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


def check_scope_aware_parity(
    mission_contract,
    rehearsal_contract,
    reviewed,
    independently_observed,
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
