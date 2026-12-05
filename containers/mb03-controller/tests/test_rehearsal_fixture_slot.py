import sys
import unittest
from pathlib import Path
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rehearsal_fixture_slot as slot
import rehearsal_gate as gate


class RehearsalFixtureSlotTest(unittest.TestCase):
    def test_pre_sign_fixture_slot(self):
        root = f"repos/{gate.FIXTURE_REPO}"
        repository = {"id": gate.FIXTURE_ID, "full_name": gate.FIXTURE_REPO, "private": True, "default_branch": "main",
                      "archived": False, "disabled": False, "has_pull_requests": True}
        path = "docs/pbos-missions/MB03-MISSION-001.md"
        doc = {"path": path, "mode": "100644", "type": "blob", "sha": "7e046b0a3b1526a8a683eef2e3a9991c40325094"}
        def ref(branch):
            return {"ref": "refs/heads/" + branch, "object": {"type": "commit", "sha": gate.FIXTURE_BASE}}
        main = root + "/git/ref/heads/main"
        tree = root + f"/git/trees/{gate.FIXTURE_BASE}?recursive=1"
        workflow = root + f"/actions/workflows/{gate.CI_WORKFLOW_ID}"
        file = root + f"/contents/{gate.CI_FILE}?ref={gate.FIXTURE_BASE}"
        refs = root + "/git/matching-refs/heads/pbos?per_page=100"
        for drill, branch, other in [(True, gate.DRILL_BRANCH, gate.FIXTURE_BRANCH),
                                     (False, gate.FIXTURE_BRANCH, gate.DRILL_BRANCH)]:
            prs = root + "/pulls?" + urlencode({"state": "all", "head": "sgwalton87:" + branch, "per_page": 1})
            responses = {root: repository, main: ref("main"), tree: {"truncated": False, "tree": [doc]},
                         workflow: {"id": gate.CI_WORKFLOW_ID, "path": gate.CI_FILE, "state": "active"},
                         file: {"type": "file", "path": gate.CI_FILE, "sha": gate.CI_BLOB}, refs: [[ref(other)]], prs: []}

            def inspect(overrides, *, drift=False):
                calls = []
                def read(endpoint, *args):
                    self.assertEqual(args, ("--paginate", "--slurp") if endpoint == refs else ())
                    if endpoint == main and drift and main in calls:
                        return ref("unrelated")
                    calls.append(endpoint)
                    return {**responses, **overrides}[endpoint]
                return slot.inspect_fixture_slot(ack_drill=drill, api=read)

            with self.subTest(branch=branch):
                result = inspect({})
                self.assertEqual(result["branch"], branch)
                self.assertFalse(result["missionExecutionAuthorized"])
                with self.assertRaisesRegex(gate.HandoffError, "Git ref changed"):
                    inspect({}, drift=True)
            for key, value, reason in (
                (root, {**repository, "id": 123}, "identity"),
                (root, {**repository, "has_pull_requests": False}, "unavailable"),
                (tree, {"truncated": True, "tree": [doc]}, "Incomplete"),
                (tree, {"truncated": False, "tree": [{**doc, "mode": "120000"}]}, "document changed"),
                (workflow, {**responses[workflow], "state": "disabled_manually"}, "inactive"),
                (file, {**responses[file], "sha": "1" * 40}, "workflow changed"),
                (refs, [], "Incomplete"), (refs, [[ref(other)], [ref(branch)]], "conflicts"),
                (refs, [[ref("pbos")]], "conflicts"), (refs, [[ref(branch + "/child")]], "conflicts"),
                (refs, [[ref("unrelated")]], "Malformed"),
                (prs, [{"state": "closed"}], "Prior proposal"), (prs, None, "inventory unavailable"),
            ):
                with self.subTest(branch=branch, field=key, reason=reason), self.assertRaisesRegex(gate.HandoffError, reason):
                    inspect({key: value})
