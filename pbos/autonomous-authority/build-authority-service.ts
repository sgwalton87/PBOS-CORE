import { randomUUID } from "crypto";
import { AuthorityLedger } from "./authority-ledger";
import {
    ActionRisk,
    hasBuildGrantRevocation,
    AUTHORITY_MODES,
    BUILD_ACTIONS,
    AutonomousBuildGrant,
    BuildAuthorityDecision,
    BuildAuthorityRequest,
    BuildGrantRequest,
    PROTECTED_BUILD_ACTIONS
} from "./contracts";
import { BuildGrantRegistry } from "./grant-registry";

const RISK_RANK: Readonly<Record<ActionRisk, number>> = {
    LOW: 0,
    MEDIUM: 1,
    HIGH: 2,
    IRREVERSIBLE: 3
};

const READ_ONLY_ACTIONS = new Set(["INSPECT_REPOSITORY", "READ_SYSTEM_STATUS", "CREATE_BUILD_PLAN"]);

const hasText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const knownRisk = (value: unknown): boolean => typeof value === "string" && Object.hasOwn(RISK_RANK, value);

function validScope(grant: BuildGrantRequest | AutonomousBuildGrant): boolean {
    return AUTHORITY_MODES.includes(grant.mode) && knownRisk(grant.maximumRisk)
        && [grant.systemId, grant.repository, grant.branchPattern].every(hasText)
        && Array.isArray(grant.allowedActions) && grant.allowedActions.every(action => BUILD_ACTIONS.includes(action))
        && (grant.deniedActions === undefined || (Array.isArray(grant.deniedActions)
            && grant.deniedActions.every(action => BUILD_ACTIONS.includes(action))));
}

export class BuildAuthorityService {
    constructor(
        private readonly grants = new BuildGrantRegistry(),
        private readonly ledger = new AuthorityLedger()
    ) {}

    issue(request: BuildGrantRequest, now = new Date()): AutonomousBuildGrant {
        if (!hasText(request.issuanceApprovalId) || !hasText(request.issuedBy)) {
            throw new Error("Build authority requires explicit Genesis issuance approval.");
        }
        if (!validScope(request)) throw new Error("Unrecognized build grant policy or scope.");
        const expiresAt = new Date(now.getTime() + request.durationMinutes * 60_000);
        if (!Number.isFinite(request.durationMinutes) || !Number.isFinite(expiresAt.getTime()) || !(expiresAt > now)) {
            throw new Error("Build grant duration must yield a valid future expiry.");
        }
        if (request.allowedActions.length === 0) throw new Error("Build grant requires at least one allowed action.");
        const grant: AutonomousBuildGrant = {
            grantId: randomUUID(),
            systemId: request.systemId,
            repository: request.repository,
            branchPattern: request.branchPattern,
            mode: request.mode,
            allowedActions: [...new Set(request.allowedActions)],
            deniedActions: [...new Set(request.deniedActions ?? [])],
            maximumRisk: request.maximumRisk,
            issuedBy: request.issuedBy,
            issuanceApprovalId: request.issuanceApprovalId,
            issuedAt: now,
            expiresAt
        };
        this.grants.register(grant);
        return grant;
    }

    authorize(request: BuildAuthorityRequest): BuildAuthorityDecision {
        const grant = this.grants.get(request.grantId);
        const decision = this.evaluate(grant, request);
        this.ledger.record(request, decision);
        return decision;
    }

    revoke(grantId: string, reason: string, at = new Date()): AutonomousBuildGrant {
        const grant = this.grants.get(grantId);
        if (!grant) throw new Error(`Build grant not found: ${grantId}`);
        if (!hasText(reason)) throw new Error("Build grant revocation requires a reason.");
        if (hasBuildGrantRevocation(grant)) return grant;
        if (!(at instanceof Date) || !Number.isFinite(at.getTime()) || at < grant.issuedAt) {
            throw new Error("Build grant revocation requires a valid time at or after issuance.");
        }
        const revoked = { ...grant, revokedAt: at, revocationReason: reason };
        this.grants.update(revoked);
        return this.grants.get(grantId)!;
    }

    audit(grantId: string) {
        return this.ledger.forGrant(grantId);
    }

    private evaluate(grant: AutonomousBuildGrant | undefined, request: BuildAuthorityRequest): BuildAuthorityDecision {
        const decidedAt = new Date();
        const deny = (reason: string): BuildAuthorityDecision => ({
            decisionId: randomUUID(), grantId: request.grantId, action: request.action,
            allowed: false, reason, explicitApprovalId: request.explicitApprovalId, decidedAt
        });
        const allow = (reason: string): BuildAuthorityDecision => ({
            decisionId: randomUUID(), grantId: request.grantId, action: request.action,
            allowed: true, reason, explicitApprovalId: request.explicitApprovalId, decidedAt
        });

        if (!grant) return deny("Build grant not found.");
        if (!validScope(grant) || !Array.isArray(grant.deniedActions) || !hasText(grant.issuanceApprovalId) || !hasText(grant.issuedBy)) {
            return deny("Build grant has an invalid policy or issuance record.");
        }
        if (!knownRisk(request.risk)) return deny("Build request has an unrecognized risk.");
        const approved = hasText(request.explicitApprovalId);
        if (hasBuildGrantRevocation(grant)) return deny("Build grant has been revoked.");
        if (!(grant.expiresAt > decidedAt && grant.expiresAt > request.requestedAt)) return deny("Build grant has expired or has an invalid time window.");
        if (!(grant.issuedAt <= request.requestedAt && request.requestedAt <= decidedAt)) {
            return deny("Build request falls outside the active grant window.");
        }
        if (grant.systemId !== request.systemId || grant.repository !== request.repository) return deny("Build request exceeds its system or repository boundary.");
        if (!this.matchesBranch(grant.branchPattern, request.branch)) return deny("Build request exceeds its branch boundary.");
        if (grant.deniedActions.includes(request.action) || !grant.allowedActions.includes(request.action)) return deny("Build action is outside the delegated scope.");
        if (RISK_RANK[request.risk] > RISK_RANK[grant.maximumRisk] && !approved) {
            return deny("Build action exceeds the delegated risk ceiling and requires explicit human approval.");
        }
        if (grant.mode === "READ_ONLY" && !READ_ONLY_ACTIONS.has(request.action)) return deny("Read-only authority cannot mutate repository state.");
        if (grant.mode === "HUMAN_GATED" && !READ_ONLY_ACTIONS.has(request.action) && !approved) {
            return deny("Human-gated authority requires explicit action approval.");
        }
        if (PROTECTED_BUILD_ACTIONS.includes(request.action) && !approved) {
            return deny("Protected action requires explicit human approval.");
        }
        return allow(grant.mode === "DELEGATED_AUTONOMY"
            ? "Action authorized by bounded Genesis delegation."
            : approved ? "Action authorized by explicit human approval." : "Read-only action authorized.");
    }

    private matchesBranch(pattern: string, branch: string): boolean {
        if (pattern.endsWith("*")) return branch.startsWith(pattern.slice(0, -1));
        return pattern === branch;
    }
}
