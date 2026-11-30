import { hostname } from "node:os";

export const signedControllerJob = "pbos-mb03-playbook-codex";

// The protected entrypoint attests the staging job and service account. Use
// Cloud Run's reserved execution name to distinguish its process namespaces.
export function hostedLeaseHost(previousExecution?: string): string {
    const { CLOUD_RUN_JOB: job, CLOUD_RUN_EXECUTION: execution } = process.env;
    if (job !== signedControllerJob || !execution || execution.length > 63 ||
        !execution.startsWith(job + "-") || !/^[a-z0-9]+$/.test(execution.slice(job.length + 1)) ||
        process.env.CLOUD_RUN_TASK_COUNT !== "1" || process.env.CLOUD_RUN_TASK_INDEX !== "0" ||
        process.env.CLOUD_RUN_TASK_ATTEMPT !== "0") throw Error("RECOVERY_EXECUTION_IDENTITY");
    if (previousExecution?.endsWith("/executions/" + execution)) throw Error("RECOVERY_SAME_EXECUTION");
    return "cloud-run:" + execution;
}

export function disposableLeaseHost(): string {
    return process.env.CLOUD_RUN_JOB === signedControllerJob ? hostedLeaseHost() : hostname();
}
