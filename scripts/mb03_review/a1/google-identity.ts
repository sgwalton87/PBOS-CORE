// Workload identity only. Never accept metadata origins, bearer tokens or redirect targets from a packet.
const metadata = "http://metadata.google.internal/computeMetadata/v1/";
const accountPath = "instance/service-accounts/default/";
export const stagingPrincipal = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@pbos-genesis-staging\.iam\.gserviceaccount\.com$/;

import { boundedText, timeLeft } from "../../../pbos/production-runtime/a1-response";
export { boundedJson, timeLeft } from "../../../pbos/production-runtime/a1-response";

export async function googleWorkloadToken(principal: string, deadline: number, request: typeof fetch = fetch) {
    if (!stagingPrincipal.test(principal)) throw Error("A1_METADATA_IDENTITY");
    const read = async (path: string) => {
        const response = await request(metadata + path, {
            headers: {"Metadata-Flavor": "Google"}, redirect: "error", signal: AbortSignal.timeout(timeLeft(deadline))
        });
        if (response.status !== 200 || response.headers.get("Metadata-Flavor") !== "Google") {
            await response.body?.cancel();
            throw Error("A1_METADATA_REJECTED");
        }
        return boundedText(response, 8192);
    };
    const [project, email] = await Promise.all([read("project/project-id"), read(accountPath + "email")]);
    if (project.trim() !== "pbos-genesis-staging" || email.trim() !== principal) throw Error("A1_METADATA_IDENTITY");
    const before = Date.now();
    const record = JSON.parse(await read(accountPath + "token"));
    if (record?.token_type !== "Bearer" || typeof record.access_token !== "string" ||
        !/^[A-Za-z0-9._~+/=-]+$/.test(record.access_token) || !Number.isSafeInteger(record.expires_in) ||
        record.expires_in <= 0 || record.expires_in > 3600) throw Error("A1_METADATA_TOKEN");
    const expires = Math.min(deadline, before + record.expires_in * 1000);
    timeLeft(expires);
    return {value: record.access_token as string, expires};
}
