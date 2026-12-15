import { isPlaybookRehearsalAttemptId } from "../master-builder/playbook-remote-mission";
import pins from "./rehearsal-fixture.json";

export const rehearsalFixture = pins;

export function rehearsalBranch(attempt: string, ackDrill = false): string {
    if (!isPlaybookRehearsalAttemptId(attempt)) throw Error("Invalid rehearsal attempt for fixture publication.");
    return `pbos/rehearsal/${attempt}/${ackDrill ? "ack-drill" : "full"}`;
}
