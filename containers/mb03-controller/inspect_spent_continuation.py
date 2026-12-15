"""Read the closed gj87g execution and all three reviewed Mission 001 claim generations."""
import json

import continuation_review as previous
import successor_handoff as successor
import terminal_successor as terminal

EXECUTION = terminal.JOB + "-gj87g"
SPENT_GENERATION = "1796240125947924"


def verify_claims(execution, read=terminal.pinned):
    terminal.check(successor.checksum(execution) == successor.REHEARSAL_EXECUTION_SHA,
                   "historical gj87g execution differs from reviewed export")
    container, = execution["spec"]["template"]["spec"]["containers"]
    nonce, = [entry["value"] for entry in container["env"] if entry["name"] == "PBOS_SUCCESSOR_OWNER_NONCE"]
    claims = [
        (terminal.JOURNAL, terminal.JOURNAL_GEN, {"sourceSha": terminal.SOURCE, "bindingDigest": terminal.BINDING}),
        (previous.PREDECESSOR, previous.GENERATION, {"parentGeneration": terminal.JOURNAL_GEN,
                                                    "decisionSha256": previous.PREVIOUS_DECISION, "nonce": previous.NONCE}),
        (terminal.JOURNAL + ".successor-2", SPENT_GENERATION, {"originalGeneration": terminal.JOURNAL_GEN,
                                                              "parentGeneration": previous.GENERATION,
                                                              "decisionSha256": successor.DECISION, "nonce": nonce}),
    ]
    for uri, generation, expected in claims:
        terminal.check(json.loads(read(uri, generation)) == expected, "spent reservation mismatch at " + uri)
    return {"execution": EXECUTION, "executionUid": execution["metadata"]["uid"],
            "claimGenerations": [generation for _, generation, _ in claims],
            "status": "CLOSED_FAILED_RESERVATIONS_VERIFIED", "missionExecutionAuthorized": False}


if __name__ == "__main__":
    export = terminal.cloud("run", "jobs", "executions", "describe", EXECUTION, "--region=us-west1", "--format=json")
    print(json.dumps(verify_claims(json.loads(export)), indent=2))
