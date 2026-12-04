import { BuildAuthorityDecision, BuildAuthorityRequest } from "./contracts";

export interface AuthorityAuditRecord {
    readonly request: BuildAuthorityRequest;
    readonly decision: BuildAuthorityDecision;
}

export class AuthorityLedger {
    private readonly records: AuthorityAuditRecord[] = [];

    record(request: BuildAuthorityRequest, decision: BuildAuthorityDecision): void {
        this.records.push(structuredClone({ request, decision }));
    }

    forGrant(grantId: string): readonly AuthorityAuditRecord[] {
        return structuredClone(this.records.filter(record => record.decision.grantId === grantId));
    }
}
