import { readFileSync } from "node:fs";

interface MobileReleaseObservation {
    readonly artifactId: string;
    readonly physicalDevicePass: boolean;
    readonly accessibilityPass: boolean;
    readonly secureStoragePass: boolean;
    readonly deepLinkPass: boolean;
    readonly notificationConsentPass: boolean;
    readonly privacyDisclosureApproved: boolean;
    readonly internalDistributionPass: boolean;
    readonly signingOwnerVerified: boolean;
}

export interface ApplicationReleaseObservation {
    readonly repository: string;
    readonly revision: string;
    readonly brandAssetIds: readonly string[];
    readonly designTokenSha256: string;
    readonly web: Readonly<{
        stagingUrl: string;
        responsivePass: boolean;
        wcag22AaPass: boolean;
        securityPass: boolean;
        performancePass: boolean;
        stakeholderAcceptanceId: string;
    }>;
    readonly ios: MobileReleaseObservation;
    readonly android: MobileReleaseObservation;
    readonly crossPlatformJourneyParityPass: boolean;
    readonly protectedStoreSubmissionNotPerformed: boolean;
    readonly observedAt: string;
}

const sha256 = /^[a-f0-9]{64}$/i;

export function verifyApplicationRelease(observation: ApplicationReleaseObservation): unknown {
    if (typeof observation.repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(observation.repository)
        || typeof observation.revision !== "string" || !/^[a-f0-9]{7,40}$/i.test(observation.revision)) {
        throw new Error("Release evidence requires an exact application repository revision.");
    }
    if (!Array.isArray(observation.brandAssetIds) || observation.brandAssetIds.length === 0
        || !observation.brandAssetIds.every(id => typeof id === "string" && id.trim().length > 0)
        || typeof observation.designTokenSha256 !== "string" || !sha256.test(observation.designTokenSha256)) {
        throw new Error("Release evidence requires approved brand assets and immutable design tokens.");
    }
    if (typeof observation.web.stagingUrl !== "string" || !observation.web.stagingUrl.startsWith("https://")
        || !URL.canParse(observation.web.stagingUrl) || !observation.web.stakeholderAcceptanceId.trim()
        || observation.web.responsivePass !== true || observation.web.wcag22AaPass !== true
        || observation.web.securityPass !== true || observation.web.performancePass !== true) {
        throw new Error("CIP-048 web staging acceptance evidence is incomplete.");
    }
    for (const [platform, mobile] of [["iOS", observation.ios], ["Android", observation.android]] as const) {
        if (!mobile.artifactId.trim() || mobile.physicalDevicePass !== true || mobile.accessibilityPass !== true || mobile.secureStoragePass !== true
            || mobile.deepLinkPass !== true || mobile.notificationConsentPass !== true || mobile.privacyDisclosureApproved !== true
            || mobile.internalDistributionPass !== true || mobile.signingOwnerVerified !== true) {
            throw new Error(`CIP-049 ${platform} release-candidate evidence is incomplete.`);
        }
    }
    if (observation.crossPlatformJourneyParityPass !== true) throw new Error("Cross-platform journey parity is not proven.");
    if (observation.protectedStoreSubmissionNotPerformed !== true) {
        throw new Error("Evidence preparation must stop before protected store submission.");
    }
    const observedAt = Date.parse(observation.observedAt);
    if (typeof observation.observedAt !== "string" || !Number.isFinite(observedAt) || observedAt > Date.now()) {
        throw new Error("Release evidence requires a valid observation timestamp in the past or present.");
    }
    return { evidenceId: `PBOS-APPLICATION-RELEASE-${observation.revision.toUpperCase()}-001`,
        repository: observation.repository, revision: observation.revision,
        webStagingUrl: observation.web.stagingUrl, iosArtifactId: observation.ios.artifactId,
        androidArtifactId: observation.android.artifactId, brandAssetIds: observation.brandAssetIds,
        designTokenSha256: observation.designTokenSha256, observedAt: observation.observedAt };
}

export function verifyApplicationReleaseFile(path = process.env.PBOS_APPLICATION_RELEASE_EVIDENCE_PATH?.trim()): unknown {
    if (!path) throw new Error("Required application release evidence path is missing: PBOS_APPLICATION_RELEASE_EVIDENCE_PATH");
    return verifyApplicationRelease(JSON.parse(readFileSync(path, "utf8")) as ApplicationReleaseObservation);
}

if (require.main === module) {
    try { process.stdout.write(`${JSON.stringify(verifyApplicationReleaseFile(), null, 2)}\n`); }
    catch (error) {
        process.stderr.write(`Application release evidence failed: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
    }
}
