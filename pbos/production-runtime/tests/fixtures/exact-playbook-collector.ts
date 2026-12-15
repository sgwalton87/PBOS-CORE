import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

// A local object database supplies the reviewed Platform revision without a fetch.
// Only the disposable checkout is writable. Sandbox startup, egress and Codex are fakes.
export function exactPlaybookCollector(root: string, source: string, revision: string, path: string,
    beforeBlob: string, expected: string) {
    const env = { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1",
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (cwd: string, args: string[], input?: string) => execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null",
        ...args], { encoding: "utf8", env, input, maxBuffer: 16 * 1024 * 1024 });
    const checkout = join(root, "playbook");
    mkdirSync(checkout);
    git(checkout, ["init", "-q"]);
    const objects = git(source, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]).trim();
    writeFileSync(join(checkout, ".git/objects/info/alternates"), objects + "\n");
    git(checkout, ["update-ref", "--no-deref", "HEAD", revision]);
    // Blobless mirrors may lack unrelated file contents. Populate the entire real
    // index from the commit tree and materialize only the reviewed tracked file.
    git(checkout, ["update-index", "-z", "--index-info"], git(checkout, ["ls-tree", "-r", "-z", revision]));
    const skipped = git(checkout, ["ls-files", "-z"]).split("\0").filter(file => file !== path).join("\0");
    git(checkout, ["update-index", "--skip-worktree", "-z", "--stdin"], skipped);
    git(checkout, ["checkout-index", "--", path]);
    const file = join(checkout, path);
    assert.equal(git(checkout, ["hash-object", file]).trim(), beforeBlob);
    return async ({ cmd, args = [] }: { cmd: string; args?: string[] }) => {
        let stdout = "";
        if (cmd === "runuser") {
            const prompt = args.at(-1) ?? "";
            assert.ok(prompt.includes(JSON.stringify([path])) && prompt.includes(JSON.stringify(expected)));
            writeFileSync(file, expected);
        } else if (cmd === "python3" && args.length === 7) {
            // Run the actual collector script and all of its arguments; remap the VM mount only.
            assert.equal(args[4], path);
            assert.equal(args[5], revision);
            assert.equal(args[6], expected);
            stdout = execFileSync(cmd, [...args.slice(0, 3), checkout, ...args.slice(4)], { encoding: "utf8", env });
            assert.deepEqual(Buffer.from(stdout.trim(), "base64"), readFileSync(file));
        }
        return { exitCode: cmd === "curl" ? 6 : 0, stdout: async () => stdout };
    };
}
