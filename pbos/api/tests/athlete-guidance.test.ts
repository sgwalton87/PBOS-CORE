import { expect, it } from "vitest";
import { InMemoryIntegrationStateRepository } from "../../integration";
import { playbookSupabaseIdentity } from "../../reference-systems/playbook";
import { athleteGuidanceAllowed } from "../athlete-guidance";
import { cloudRunRuntimeConfig, createCloudRunIntegrationService } from "../cloud-run-runtime";

const scholar = playbookSupabaseIdentity("fixture");
const role = "SCHOLAR_ATHLETE";
const authority = ["PLAYBOOK-SCHOLAR-ATHLETE-AUTHORITY"];
const athlete = { ...scholar, externalIdentity: { ...scholar.externalIdentity, role, authorityReferences: authority },
    pbosIdentity: { ...scholar.pbosIdentity, role, authorityContext: authority } };
const organizationId = "PLAYBOOK-ORG-001";
const connectorId = "PLAYBOOK-CONNECTOR-001";
const request = { apiVersion: "v1", correlationId: "test", operation: "REGISTER_IDENTITY", payload: athlete } as const;
const command = { connectorId, domainRegistrationId: "PLAYBOOK-SCHOLAR-REGISTRATION-001",
    identityMappingId: athlete.mappingId };
it("rejects other roles, mixed actors and extra authority", () => {
    const state = new InMemoryIntegrationStateRepository();
    expect(athleteGuidanceAllowed(request, state)).toBe(true);
    for (const payload of [scholar, { ...athlete, pbosIdentity: { ...athlete.pbosIdentity, actorId: "other" } },
        { ...athlete, externalIdentity: { ...athlete.externalIdentity, authorityReferences: [...authority,"other"] } }]) {
        expect(athleteGuidanceAllowed({ ...request,payload },state)).toBe(false);
    }
});
it("only permits athlete health and two guidance event shapes", () => {
    const state = new InMemoryIntegrationStateRepository();
    const health = { ...request, operation: "HEALTH_CHECK", payload: command } as const;
    expect(athleteGuidanceAllowed(health,state)).toBe(false);
    state.saveIdentity(organizationId,athlete);
    expect(athleteGuidanceAllowed(health,state)).toBe(true);
    expect(athleteGuidanceAllowed({...health,operation:"EXCHANGE_APPROVED_DATA"},state)).toBe(false);
    const send = (payload: unknown) => athleteGuidanceAllowed({ ...request,operation:"PUBLISH_LIFECYCLE_EVENT",
        payload:{...command,payload} },state);
    const decision = {eventType:"OPPORTUNITY_DECISION_RECORDED",schemaVersion:"1.0.0",decision:"SAVED",matchId:"id"};
    expect(send(decision)).toBe(true);
    expect(send({...decision,eventType:"MESSAGE"})).toBe(false);
    expect(send({...decision,extra:"private"})).toBe(false);
    expect(send({eventType:"OPPORTUNITY_MATCHES_GENERATED",schemaVersion:"1.0.0",matchIds:["id"],
        signalFingerprint:"a".repeat(64),explainableMatchCount:1})).toBe(true);
});
it("rejects unrestricted credentials in the production service", () => {
    const config = cloudRunRuntimeConfig({ K_SERVICE:"pbos-core",PBOS_ORGANIZATION_ID:organizationId,
        PBOS_INTEGRATION_STATE_PATH:"gs://test-state/integration.json",
        PBOS_CONNECTOR_TRUST_BUNDLE: JSON.stringify({credentials:[{organizationId,connectorId,scopes:["*"]}]}) });
    expect(() => createCloudRunIntegrationService(config)).toThrow(/scoped Playbook/);
});
