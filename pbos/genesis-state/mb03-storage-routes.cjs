const policy = require("./mb03-storage-routes.json");

// The caller can select a UUID inside the fixture bucket, never a bucket or an object path.
function storageRoutes(env = process.env) {
    const job = env.CLOUD_RUN_JOB;
    const id = env.PBOS_REHEARSAL_STORAGE_ID;
    if (job === policy.rehearsalJob) {
        if (typeof id !== "string" || id.length !== 36 ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
            throw Error("STATE_STORAGE_BINDING");
        }
        const root = "rehearsals/" + id;
        return { bucket: policy.rehearsalBucket, journalBucket: policy.rehearsalJournalBucket, statePrefix: root + "/state", evidencePrefix: root + "/evidence" };
    }
    if (id !== undefined || (job !== undefined && !policy.missionJobs.includes(job))) {
        throw Error("STATE_STORAGE_BINDING");
    }
    return { bucket: policy.missionBucket, journalBucket: policy.missionJournalBucket, statePrefix: "synthetic", evidencePrefix: "synthetic/evidence" };
}

module.exports = { storageRoutes };

if (require.main === module) {
    try {
        process.stdout.write(JSON.stringify(storageRoutes()));
    } catch {
        process.exitCode = 1;
    }
}
