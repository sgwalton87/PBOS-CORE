import type { PbosApiRequest } from "../connector-sdk";
import type { IdentityMapping, IntegrationStateRepository } from "../integration";

const org = "PLAYBOOK-ORG-001";
const authority = "PLAYBOOK-SCHOLAR-ATHLETE-AUTHORITY";
function athlete(mapping: IdentityMapping | undefined): boolean {
    const external = mapping?.externalIdentity;
    const actor = mapping?.pbosIdentity;
    const id = external?.externalIdentityId;
    return !!id && typeof id === "string" && mapping?.mappingId === "PLAYBOOK-IDENTITY-" + id &&
        external.active === true && external.externalSystemId === "PLAYBOOK-SYSTEM-001" &&
        external.role === "SCHOLAR_ATHLETE" && actor?.role === external.role &&
        actor.active === true && actor.systemId === "PLAYBOOK-OS-001" &&
        actor.actorId === "PLAYBOOK-ACTOR-" + id && actor.provenance === id &&
        Array.isArray(external.authorityReferences) && external.authorityReferences.length === 1 &&
        external.authorityReferences[0] === authority && Array.isArray(actor.authorityContext) &&
        actor.authorityContext.length === 1 && actor.authorityContext[0] === authority;
}

function guidanceEvent(event: Record<string, unknown> | undefined): boolean {
    if (event?.schemaVersion !== "1.0.0") return false;
    const keys = Object.keys(event);
    if (event.eventType === "OPPORTUNITY_DECISION_RECORDED") {
        return keys.length === 4 && typeof event.matchId === "string" && !!event.matchId.trim() &&
            (event.decision === "SAVED" || event.decision === "DISMISSED");
    }
    return event.eventType === "OPPORTUNITY_MATCHES_GENERATED" && keys.length === 5 &&
        typeof event.signalFingerprint === "string" && /^[0-9a-f]{64}$/.test(event.signalFingerprint) &&
        Array.isArray(event.matchIds) && event.matchIds.every(id => typeof id === "string" && !!id.trim()) &&
        Number.isSafeInteger(event.explainableMatchCount) && Number(event.explainableMatchCount) >= 0;
}

// Apply before the general API's idempotency lookup. Only the signed server can assert ownership.
export function athleteGuidanceAllowed(request: PbosApiRequest, state: IntegrationStateRepository): boolean {
    if (request.operation === "REGISTER_IDENTITY") return athlete(request.payload as IdentityMapping);
    if (request.operation !== "HEALTH_CHECK" && request.operation !== "PUBLISH_LIFECYCLE_EVENT") return false;
    const command = request.payload as { connectorId?: string; domainRegistrationId?: string;
        identityMappingId?: string; payload?: Record<string, unknown> };
    if (command?.connectorId !== "PLAYBOOK-CONNECTOR-001" ||
        command.domainRegistrationId !== "PLAYBOOK-SCHOLAR-REGISTRATION-001" ||
        !athlete(state.identities(org).find(m => m.mappingId === command.identityMappingId))) return false;
    return request.operation === "HEALTH_CHECK" ? command.payload === undefined : guidanceEvent(command.payload);
}
