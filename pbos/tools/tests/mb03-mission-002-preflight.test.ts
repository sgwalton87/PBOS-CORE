import { describe, expect, it } from "vitest";
import { compareMission002Signer } from "../mb03-mission-002-publication-preflight";
import { MB03_MISSION_SCOPES, MB03_PLAYBOOK_REPOSITORY, MB03_PLAYBOOK_SOURCE_SHA } from "../mb03-sign-mission";

describe("read-only Mission 002 signing contract comparison", () => {
    const scope = MB03_MISSION_SCOPES["MB03-MISSION-002"];
    it("matches only the registered repository, revision and scope", () => {
        expect(compareMission002Signer(MB03_PLAYBOOK_REPOSITORY, MB03_PLAYBOOK_SOURCE_SHA, scope))
            .toMatchObject({ status: "SCOPE_MATCH", differences: [] });
        expect(compareMission002Signer("other/repository", "0".repeat(40), {
            branch: "other", path: "other.md", contentSha256: "1".repeat(64),
        })).toMatchObject({ status: "SCOPE_REVIEW_REQUIRED", differences: ["repository", "commit", "branch", "path", "contentSha256"] });
    });
});
