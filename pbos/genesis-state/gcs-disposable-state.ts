import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { GenerationObject, GenerationStateStore } from "./generation-state-store";

const { storageRoutes }: { storageRoutes(): { bucket: string; statePrefix: string } } =
    require("./mb03-storage-routes.cjs");

function storageRequest(object: string, token: string | undefined, op: string, generation?: string, bytes?: string) {
    // Keep the subprocess environment empty apart from the two nonsecret routing fields.
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["CLOUD_RUN_JOB", "PBOS_REHEARSAL_STORAGE_ID"]) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const { bucket, statePrefix } = storageRoutes();
    const expectedStateRoot = "gs://" + bucket + "/" + statePrefix;
    const child = spawnSync(process.execPath, [join(__dirname, "gcs-state-request.cjs")], {
        input: JSON.stringify({ object, token, op, generation, bytes, expectedStateRoot }), encoding: "utf8",
        env, timeout: 22_000, maxBuffer: 128 * 1024 * 1024
    });
    if (child.status !== 0 || child.error) {
        const reason = /^STATE_[A-Z0-9_]+$/.test(child.stderr ?? "") ? child.stderr : "STATE_TRANSPORT";
        throw new Error(reason);
    }
    return JSON.parse(child.stdout) as { generation: string; bytes: string };
}

function versionedObject(object: string, token?: string): GenerationObject {
    return {
        read: () => storageRequest(object, token, "read"),
        replace: (generation, bytes) => { storageRequest(object, token, "replace", generation, bytes); }
    };
}

export type A1MutationProof = {
    entry: string; manifest: string; execution: string; owner: string; fence: string; expires: number;
};
export type A1MutationGuard = { proof(): A1MutationProof; stop(): void };
const a1Client = require("./a1-mutation-client.cjs") as {
    isA1Attempt(id: unknown): boolean; sendMutation(command: unknown): Promise<string>;
};

export async function reserveA1Journal(data: unknown, guard: A1MutationGuard): Promise<string> {
    try {
        return await a1Client.sendMutation({kind:"journal", expected:"0", body:JSON.stringify(data), proof:guard.proof()});
    } catch (error) { guard.stop(); throw error; }
}

export function disposableStateObject(path: string, guard?: A1MutationGuard): GenerationObject {
    if (path !== "/var/lib/pbos-missions/genesis-state.json") throw new Error("Unexpected hosted state binding.");
    const ordinary = versionedObject("synthetic/genesis-state.json");
    const attempt = process.env.PBOS_REHEARSAL_STORAGE_ID;
    if (!a1Client.isA1Attempt(attempt)) return ordinary;
    return {
        read: ordinary.read,
        replace(expected, body) {
            if (!guard) throw Error("A1_MUTATION_GUARD");
            try {
                const proof = guard.proof();
                const child = spawnSync(process.execPath, [join(__dirname, "a1-mutation-client.cjs")], {
                    env: {CLOUD_RUN_JOB: process.env.CLOUD_RUN_JOB, CLOUD_RUN_EXECUTION: process.env.CLOUD_RUN_EXECUTION,
                        PBOS_REHEARSAL_STORAGE_ID: attempt},
                    input: JSON.stringify({kind:"state", expected, body, proof}), encoding:"utf8",
                    timeout: 21000, maxBuffer: 8192
                });
                if (child.error || child.status !== 0 || !/^[1-9][0-9]{0,19}$/.test(child.stdout))
                    throw Error(/^A1_[A-Z0-9_]{1,60}$/.test(child.stderr ?? "") ? child.stderr : "A1_MUTATION_UNCONFIRMED");
            } catch (error) { guard.stop(); throw error; }
        }
    };
}

/** Exercise a fresh scratch object with the same writer, including stale-write rejection. */
export function probeDisposableWriter(token: string) {
    const relative = "state-writer-probes/" + randomUUID() + ".json";
    const object = "synthetic/" + relative;
    const { statePrefix } = storageRoutes();
    const backend = versionedObject(object, token);
    const first = storageRequest(object, token, "create-scratch", undefined, '{"counter":0}').generation;
    const store = new GenerationStateStore<{ counter: number }>(backend, value => {
        if (!Number.isInteger(value.counter)) throw new Error("Invalid scratch state.");
    });
    const consecutiveUpdates = 6;
    for (let counter = 0; counter < consecutiveUpdates; counter++) {
        store.update(value => {
            if (value.counter !== counter) throw new Error("Unexpected scratch baseline.");
            return { counter: counter + 1 };
        });
    }
    const updated = backend.read();
    if (updated.generation === first || JSON.parse(updated.bytes).counter !== consecutiveUpdates) throw new Error("Scratch update mismatch.");
    try {
        backend.replace(first, '{"counter":2}');
        throw new Error("Scratch stale write was accepted.");
    } catch (error) {
        if (!(error instanceof Error) || error.message !== "STATE_STALE_GENERATION") throw error;
    }
    const verified = backend.read();
    if (verified.generation !== updated.generation || verified.bytes !== updated.bytes) throw new Error("Scratch read-back mismatch.");
    storageRequest(object, token, "remove-scratch", verified.generation);
    return { status: "STATE_WRITER_VERIFIED", object: statePrefix + "/" + relative, initialGeneration: first, updatedGeneration: verified.generation,
        consecutiveUpdates, staleWriteRejected: true, scratchRemoved: true, missionExecutionAuthorized: false };
}
