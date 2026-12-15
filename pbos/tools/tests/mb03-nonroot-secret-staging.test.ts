import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

describe("MB-03 non-root secret handoff review contract", () => {
  const docker = readFileSync(resolve("Dockerfile.mb03-playbook-controller"), "utf8");
  const wrapper = readFileSync(resolve("containers/mb03-controller/stage-secrets.sh"), "utf8");
  const job = readFileSync(resolve("infra/mb03/job.secret-staging-preflight.template.yaml"), "utf8");

  it("drops privileges before any controller code", () => {
    expect(docker).toContain('ENTRYPOINT ["/usr/local/bin/mb03-stage-secrets"]');
    expect(wrapper).toContain('exec gosu node "$@"');
    expect(wrapper).toContain('if [ "$readiness" -eq 0 ]; then');
    expect(wrapper).toContain('umask 077');
    expect(wrapper).toContain('install -d -o node -g node -m 0700');
    expect(wrapper).toContain('install -o node -g node -m 0400');
  });
  it("rejects non-root staging and untrusted redirected paths", () => {
    expect(wrapper).toContain('if [ "$(id -u)" -ne 0 ]');
    expect(wrapper).toContain('canonical="$(readlink -f "$src")"');
    expect(wrapper).toContain('if [ "$canonical" != "$expected" ]');
    expect(wrapper).not.toContain("cat \"$src\"");
  });
  it.each([{extra: []}, {extra: ["unexpected"]}])("rejects the image forward route before staging credentials, extra args $extra", ({extra}) => {
    const root = mkdtempSync(join(tmpdir(), "mb03-stage-forward-"));
    const trace = join(root, "stage-attempted");
    try {
      // Substitute only privilege/install utilities. The actual checked-in
      // wrapper and TypeScript authorization guard execute unchanged.
      writeFileSync(join(root, "id"), "#!/bin/sh\nprintf '0\\n'\n", {mode: 0o700});
      writeFileSync(join(root, "gosu"), '#!/bin/sh\n[ "$1" = node ] || exit 1\nshift\nexec "$@"\n', {mode: 0o700});
      writeFileSync(join(root, "install"), '#!/bin/sh\n: > "$MB03_STAGE_TEST_TRACE"\nexit 1\n', {mode: 0o700});
      const result = spawnSync("/bin/sh", [resolve("containers/mb03-controller/stage-secrets.sh"),
        "./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts", "--forward-continuation", ...extra], {
        cwd: resolve("."), encoding: "utf8", timeout: 15_000,
        env: {...process.env, PATH: root + delimiter + process.env.PATH, MB03_STAGE_TEST_TRACE: trace}
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("MB03_SECRET_STAGE:forward-execution-not-authorized\n");
      expect(existsSync(trace)).toBe(false);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
  it("uses a distinct non-executable, unsigned preflight template", () => {
    expect(job).toContain("image: REPLACE_WITH_APPROVED_CONTROLLER_IMAGE_DIGEST");
    expect(job).toContain("- /usr/local/bin/mb03-stage-secrets");
    expect(job).toContain("- --verify-bindings");
    expect(job).toContain('value: "false"');
    expect(job).not.toContain('value: "true"');
    for (const name of ["PBOS_APPROVAL_PUBLIC_KEY_FILE", "PBOS_PROVIDER_PUBLIC_KEY_FILE", "PBOS_OBSERVATION_KEY_FILE"]) {
      expect(job).toContain("name: " + name);
    }
    expect(job).toContain("/var/lib/pbos-private/operator-public.pem");
    expect(job).toContain("/var/lib/pbos-private/provider-public.pem");
    expect(job).not.toContain("/var/lib/pbos-private/provider-private.pem");
    expect(job).not.toContain("secretName: mb03-provider-signing-key");
    expect(job).toContain("/var/lib/pbos-private/observation-key");
  });
});
