export function timeLeft(deadline: number, limit = 4000) {
    const remaining = Math.min(limit, deadline - Date.now());
    if (!Number.isSafeInteger(remaining) || remaining <= 0) throw Error("A1_DEADLINE");
    return remaining;
}

export async function boundedText(response: Response, limit: number) {
    if (!response.body) throw Error("A1_EMPTY_RESPONSE");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const next = await reader.read();
            if (next.done) break;
            size += next.value.byteLength;
            if (size > limit) {
                await reader.cancel();
                throw Error("A1_RESPONSE_LIMIT");
            }
            chunks.push(next.value);
        }
        return new TextDecoder("utf-8", {fatal: true}).decode(Buffer.concat(chunks));
    } finally { reader.releaseLock(); }
}

export async function boundedJson(response: Response, limit: number): Promise<unknown> {
    return JSON.parse(await boundedText(response, limit));
}
