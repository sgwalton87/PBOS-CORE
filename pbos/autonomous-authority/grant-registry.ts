import { AutonomousBuildGrant, hasBuildGrantRevocation } from "./contracts";

export class BuildGrantRegistry {
    private readonly grants = new Map<string, AutonomousBuildGrant>();

    register(grant: AutonomousBuildGrant): void {
        if (this.grants.has(grant.grantId)) throw new Error(`Build grant already registered: ${grant.grantId}`);
        this.grants.set(grant.grantId, structuredClone(grant));
    }

    get(grantId: string): AutonomousBuildGrant | undefined {
        return structuredClone(this.grants.get(grantId));
    }

    update(grant: AutonomousBuildGrant): void {
        const current = this.grants.get(grant.grantId);
        if (!current) throw new Error(`Build grant not found: ${grant.grantId}`);
        if (hasBuildGrantRevocation(current)) {
            if (!hasBuildGrantRevocation(grant)) throw new Error("Cannot reopen a revoked build grant.");
            return;
        }
        this.grants.set(grant.grantId, structuredClone(grant));
    }

    activeForSystem(systemId: string, at = new Date()): readonly AutonomousBuildGrant[] {
        return [...this.grants.values()].filter(grant =>
            grant.systemId === systemId && !hasBuildGrantRevocation(grant) && grant.issuedAt <= at && grant.expiresAt > at
        ).map(grant => structuredClone(grant));
    }
}
