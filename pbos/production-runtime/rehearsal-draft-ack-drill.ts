// Transport for a separately authorized disposable publisher test. Captures public metadata only.
import { rehearsalBase, rehearsalRepository, rehearsalRepositoryId, type FencedPrResult } from "./fenced-playbook-pr-executor";

import { rehearsalBranch, rehearsalFixture } from "./rehearsal-destination";

type DraftRef = {ref?: unknown; sha?: unknown; repo?: {full_name?: unknown; id?: unknown}};
type CreateReply = {number?: unknown; html_url?: unknown; draft?: unknown; state?: unknown; body?: unknown;
    head?: DraftRef; base?: DraftRef; user?: {id?: unknown; type?: unknown}};

export function rehearsalDraftAckDrill(request: typeof fetch, writerBotId: number, attempt: string) {
    const pulls = "https://api.github.com/repos/" + rehearsalRepository + "/pulls";
    const branch = rehearsalBranch(attempt, true);
    let attempts = 0;
    let withheld: {requestId: string; number: number; head: string} | undefined;

    const transport: typeof fetch = async (url, init) => {
        if (String(url) !== pulls || init?.method !== "POST") return request(url, init);
        if (++attempts !== 1) throw Error("Disposable drill blocked a second draft create");
        const response = await request(url, init);
        if (response.status !== 201) return response;
        const id = response.headers.get("x-github-request-id");
        const pr = await response.json() as CreateReply | null;
        const sent = JSON.parse(String(init.body)) as {body?: unknown};
        if (!id || !/^[A-Za-z0-9:-]{1,128}$/.test(id) || typeof pr?.number !== "number" || !Number.isSafeInteger(pr.number) || pr.number < 1 ||
            pr.html_url !== `https://github.com/${rehearsalRepository}/pull/${pr.number}` ||
            pr.user?.type !== "Bot" || pr.user.id !== writerBotId || typeof sent.body !== "string" || pr.body !== sent.body ||
            pr.head?.repo?.id !== rehearsalRepositoryId || pr.base?.repo?.id !== rehearsalRepositoryId || pr.draft !== true || pr.state !== "open" || pr.head?.ref !== branch || pr.base?.ref !== rehearsalFixture.baseRef ||
            pr.head?.repo?.full_name !== rehearsalRepository || pr.base?.repo?.full_name !== rehearsalRepository ||
            pr.base?.sha !== rehearsalBase || typeof pr.head?.sha !== "string" || !/^[a-f0-9]{40}$/.test(pr.head.sha)) {
            throw Error("Disposable drill could not identify the original GitHub create response");
        }
        withheld = {requestId: id, number: pr.number, head: pr.head.sha};
        throw Error("Disposable drill withheld the draft create acknowledgment");
    };

    function evidence(draft: FencedPrResult) {
        if (attempts !== 1 || !withheld || draft.creationAcknowledgment !== "RECOVERED_BY_READ_BACK" ||
            draft.branch !== branch || draft.baseSha !== rehearsalBase || draft.fileOperation !== "modified" ||
            draft.url !== `https://github.com/${rehearsalRepository}/pull/${withheld.number}` ||
            draft.number !== withheld.number || draft.headSha !== withheld.head) {
            throw Error("Disposable drill did not recover the one draft whose response was withheld");
        }
        return {createAttempts: attempts, withheld: {...withheld}, recovered: {...draft}};
    }
    return {transport, evidence};
}
