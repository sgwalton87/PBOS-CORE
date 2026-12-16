import {afterEach, describe, expect, it, vi} from "vitest";
import {neon} from "@neondatabase/serverless";
import {protectedControllerDatabase} from "../pbos/tools/mb03-protected-playbook-codex";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function response(readOnly: boolean) {
    const result = {command: "SELECT", fields: [{name: "ready", dataTypeID: 16}], rows: [["t"]], rowCount: 1};
    return Response.json(readOnly ? {results: [result]} : result);
}

describe.each([true, false])("protected forward Neon boundary (readOnly=%s)", readOnly => {
    it("aborts a stalled HTTP operation after 15 seconds without retrying and gives the next operation a fresh signal", async () => {
        vi.useFakeTimers();
        const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(milliseconds => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(new DOMException("Database request timed out", "TimeoutError")), milliseconds);
            return controller.signal;
        });
        const signals: AbortSignal[] = [];
        const request = vi.spyOn(globalThis, "fetch")
            .mockImplementationOnce(async (_url, init) => new Promise<Response>((_resolve, reject) => {
                const signal = init!.signal!;
                signals.push(signal);
                signal.addEventListener("abort", () => reject(signal.reason), {once: true});
            }))
            .mockImplementationOnce(async (_url, init) => {
                signals.push(init!.signal!);
                return response(readOnly);
            });
        const db = protectedControllerDatabase(neon("postgresql://fixture:fixture@ep-fixture.neon.tech/pbos_runner", {fullResults: true}),
            {readOnly, forwardContinuation: true});
        const first = expect(db.query("SELECT true AS ready", [])).rejects.toThrow("TimeoutError");
        await vi.advanceTimersByTimeAsync(14_999);
        expect(request).toHaveBeenCalledTimes(1);
        expect(signals[0].aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await first;
        expect(signals[0].aborted).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);

        await expect(db.query("SELECT true AS ready", [])).resolves.toEqual({rows: [{ready: true}]});
        expect(request).toHaveBeenCalledTimes(2);
        expect(signals[1]).not.toBe(signals[0]);
        expect(signals[1].aborted).toBe(false);
        expect(timeout.mock.calls).toEqual([[15_000], [15_000]]);
        const headers = new Headers(request.mock.calls[1][1]?.headers);
        expect(headers.get("Neon-Batch-Read-Only")).toBe(readOnly ? "true" : null);
    });

    it("preserves historical request behavior without adding a timeout", async () => {
        const timeout = vi.spyOn(AbortSignal, "timeout");
        const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response(readOnly));
        const db = protectedControllerDatabase(neon("postgresql://fixture:fixture@ep-fixture.neon.tech/pbos_runner", {fullResults: true}),
            {readOnly, forwardContinuation: false});
        await expect(db.query("SELECT true AS ready", [])).resolves.toEqual({rows: [{ready: true}]});
        expect(timeout).not.toHaveBeenCalled();
        expect(request.mock.calls[0][1]?.signal).toBeUndefined();
        expect(new Headers(request.mock.calls[0][1]?.headers).get("Neon-Batch-Read-Only")).toBe(readOnly ? "true" : null);
    });
});
