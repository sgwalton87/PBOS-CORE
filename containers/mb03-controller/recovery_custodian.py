"""Use only during a separately authorized recovery, in the custodians' protected local session."""
import base64
import hashlib
import json
import os
import re
import select
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

import recovery_handoff as h
from rehearsal_gate import require_passing_rehearsal
import writer_custodian as writer
from writer_handoff import HandoffError, require, timestamp

ROOT = h.HERE.parents[1]
SOURCE = "b2c2259d67f30ca068f32cd1889542991f294e42"
TARGET = "docs/pbos-missions/MB03-MISSION-001.md"
BRANCH = "pbos/mission-MB03-MISSION-001"
RESOURCE = writer.RESOURCE.replace(writer.SECRET, h.APPROVAL)
SIGNER = ["node", "--import", "tsx", "pbos/tools/mb03-sign-mission.ts"]


def public_key_fingerprint(pem):
    match = re.fullmatch(rb"-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END PUBLIC KEY-----", pem.strip())
    require(match is not None, "Expected one Ed25519 SPKI public key only")
    der = writer.command(["openssl", "pkey", "-pubin", "-outform", "DER"], pem)
    require(base64.b64encode(der) == b"".join(match[1].splitlines()), "Noncanonical public key")
    # The caller compares the DER fingerprint with the reviewed Ed25519 signer.
    return hashlib.sha256(der).hexdigest()


def verify_publication_absent(read):
    target = "refs/heads/" + BRANCH
    refs = read("/git/matching-refs/heads/pbos")
    require(isinstance(refs, list), "Mission branch inventory unavailable")
    for ref in refs:
        name = ref.get("ref") if isinstance(ref, dict) else None
        obj = ref.get("object") if isinstance(ref, dict) else None
        require(isinstance(name, str) and name.startswith("refs/heads/pbos") and isinstance(obj, dict)
                and obj.get("type") == "commit" and isinstance(obj.get("sha"), str)
                and re.fullmatch(r"[0-9a-f]{40}", obj["sha"]), "Invalid mission branch inventory")
        require(name != target and not target.startswith(name + "/") and not name.startswith(target + "/"),
                "Mission branch name already occupied; reconcile only")
    require(read("/pulls?state=all&head=sgwalton87%3A" + BRANCH + "&per_page=1") == [],
            "Existing mission PR or unavailable inventory; reconcile only")


def github_preflight(token):
    repo = "/repos/" + writer.PLATFORM
    def read(path):
        status, data = writer.github("GET", repo + path, token)
        require(status == 200, "GitHub recovery preflight read failed")
        return data
    require(read("/git/ref/heads/main")["object"]["sha"] == h.BASE, "Publication base moved")
    old, base = (read("/git/commits/" + sha) for sha in (SOURCE, h.BASE))
    require(base["sha"] == h.BASE and old["sha"] == SOURCE and
            old["tree"]["sha"] == base["tree"]["sha"] and any(p["sha"] == SOURCE for p in base["parents"]),
            "Publication lineage changed")
    target = read("/contents/" + TARGET + "?ref=" + h.BASE)
    require(target["path"] == TARGET and target["type"] == "file" and
            target["sha"] == "7e046b0a3b1526a8a683eef2e3a9991c40325094", "Recovery target changed")
    verify_publication_absent(read)


class RecoveryCustody:
    signer_timeout = 180
    owner_timeout = 90
    # Allow for the secret inventory, write, verification and handoff acknowledgement.
    store_margin = 60
    signing_budget = signer_timeout + owner_timeout + store_margin
    issuance_budget = signing_budget + 120
    approval_version = h.APPROVAL_VERSION
    preview_mode = "--preview-plan-ready"
    controller_mode = "--recover-plan-ready"
    sign_mode = "--recover-plan-ready"

    def check_preview(self, preview):
        require(preview["pin"]["runId"] == h.PIN and preview["scopeDigest"] == h.DIGEST
                and preview["publicationBase"] == h.BASE, "Local signer preview differs")

    def check_envelope(self, envelope):
        payload = envelope["approval"]["payload"]
        require(payload["scopeDigest"] == h.DIGEST and envelope["pin"]["runId"] == h.PIN
                and envelope["publicationBase"] == h.BASE, "Signed recovery binding differs")
        return payload

    def check_publication(self, token):
        github_preflight(token)

    def __init__(self, private, public):
        self.private, self.public = private, public
        self.stored = None
        self.add_sent = False

    def approved(self, bound, reserve=0, *, return_deadline=False):
        return h.approved(bound, reserve, return_deadline=return_deadline)

    def preflight(self, *, initial=True):
        if initial:
            require_passing_rehearsal(self.controller_mode)
        require(sys.stdin.isatty() and sys.stderr.isatty(), "Custodians need their interactive local terminal")
        for name in (self.private, self.public):
            path = Path(name)
            meta = path.lstat()
            require(path.is_absolute() and path.resolve(strict=True) == path and stat.S_ISREG(meta.st_mode)
                    and meta.st_uid == os.getuid() and not meta.st_mode & 0o077 and 0 < meta.st_size <= 65536,
                    "Protected signer path or permissions differ")
        fingerprint = public_key_fingerprint(Path(self.public).read_bytes())
        writer.disabled_predecessors(self.approval_version, h.APPROVAL, RESOURCE)
        access = writer.preflight_access_token()
        needs = {"secretmanager.versions." + verb for verb in ("list", "get", "add", "disable")}
        status, iam = writer.request("secretmanager.googleapis.com", "/v1/projects/" + writer.PROJECT +
                                     "/secrets/" + h.APPROVAL + ":testIamPermissions", "POST", access,
                                     {"permissions": sorted(needs)})
        require(status == 200 and needs.issubset(iam.get("permissions", [])), "Approval custodian permissions incomplete")
        preview = json.loads(subprocess.check_output([*SIGNER, self.preview_mode], cwd=ROOT, timeout=30))
        require(fingerprint == preview["operatorPublicKeySha256"], "Registered public key differs")
        self.check_preview(preview)

    def confirm(self, bound, grant, token):
        self.check_publication(token)
        self.preflight(initial=False)
        require(self.approved(bound) and timestamp(grant["expires_at"]) > time.time() + 900,
                "Protected preflight or writer lifetime changed")
        access = writer.preflight_access_token()
        require(self.approved(bound, reserve=self.signing_budget), "Too late to start signing")
        require_passing_rehearsal(self.controller_mode)
        require(self.approved(bound, reserve=self.signing_budget), "Too late after rehearsal receipt verification")
        print("Writer scope and protected preflight passed. Viveca may now review the recovery signer.", flush=True)
        raw = subprocess.check_output([*SIGNER, self.sign_mode, "MB03-MISSION-001", "viveca-walton",
                                       self.private, self.public], cwd=ROOT, timeout=self.signer_timeout)
        require(0 < len(raw) <= 8192, "Unexpected signer output")
        envelope = json.loads(raw)
        payload = self.check_envelope(envelope)
        # The signature clock starts before the human enters the passphrase.
        # Leave both the protected handoff and the signed dispatch margin intact.
        expiry = timestamp(payload["expiresAt"])
        workflow_deadline = self.approved(bound, reserve=self.store_margin, return_deadline=True)
        require(workflow_deadline, "Protected handoff closed before owner confirmation")
        owner_deadline = min(workflow_deadline, expiry - 680 - self.store_margin)
        owner_wait = min(self.owner_timeout, owner_deadline - time.time())
        require(owner_wait > 0, "Insufficient time for owner confirmation and approval storage")
        phrase = "EXECUTE " + payload["nonce"]
        print("Owner: authorize one submission for protected run " + bound["run"] + " by entering " + phrase,
              file=sys.stderr, flush=True)
        require(select.select([sys.stdin], [], [], owner_wait)[0] and sys.stdin.readline().strip() == phrase,
                "Owner did not confirm this nonce")
        require(time.time() < owner_deadline and self.approved(bound),
                "Handoff too late; do not submit")
        writer.disabled_predecessors(self.approval_version, h.APPROVAL, RESOURCE)
        require(time.time() < min(workflow_deadline + self.store_margin, expiry - 680),
                "Approval storage deadline elapsed; do not submit")
        self.add_sent = True
        status, result = writer.request("secretmanager.googleapis.com", "/v1/projects/" + writer.PROJECT +
                                        "/secrets/" + h.APPROVAL + ":addVersion", "POST", access,
                                        {"payload": {"data": base64.b64encode(raw).decode()}})
        name = result.get("name", "")
        require(status == 200 and name.startswith(RESOURCE) and name[len(RESOURCE):].isdigit(),
                "Approval add ambiguous; reconcile only")
        self.stored = name[len(RESOURCE):]
        require(self.stored == self.approval_version and result["state"] == "ENABLED", "Unexpected approval version")
        writer.verify_version_state(access, name, "ENABLED")
        require(self.approved(bound) and timestamp(payload["expiresAt"]) >= time.time() + 680,
                "Handoff closed or approval lifetime insufficient after storage")
        return h.PREFIX + json.dumps({**bound, **{k: payload[k] for k in ("nonce", "issuedAt", "expiresAt")},
                                      "grantExpiresAt": grant["expires_at"]}, sort_keys=True)

    def cleanup(self):
        if self.stored:
            writer.disable_verified(h.APPROVAL, self.stored, RESOURCE)
        elif self.add_sent:
            print("Approval version creation ambiguous. Reconcile metadata before proceeding.", file=sys.stderr)


class TerminalCustody(RecoveryCustody):
    preview_mode = "--preview-terminal-successor"
    controller_mode = "--terminal-successor"
    sign_mode = "--sign-terminal-successor"

    def __init__(self, private, public, image):
        import successor_handoff as successor
        super().__init__(private, public)
        self.flow = successor
        self.image = image
        self.approved = successor.approved
        self.approval_version = successor.APPROVAL

    def preflight(self, *, initial=True):
        super().preflight(initial=initial)
        self.flow.inspect_before_signing(self.image)
        self.flow.require_unused_slot()

    def check_publication(self, token):
        def read(path):
            status, data = writer.github("GET", "/repos/" + writer.PLATFORM + path, token)
            require(status == 200, "Scoped writer cannot inspect successor publication")
            return data
        self.flow.terminal.verify_publication_absent(read)
        require(read("/git/ref/heads/main")["object"]["sha"] == self.flow.terminal.CANDIDATE, "Playbook main moved")

    def check_preview(self, preview):
        require(preview["decision"] == self.flow.PACKET["decision"] and preview["scopeDigest"] == self.flow.DECISION
                and preview["schema"] == "pbos.hosted-terminal-successor.v1", "Local successor preview differs")

    def check_envelope(self, envelope):
        payload = envelope["payload"]
        require(payload["schema"] == "pbos.hosted-terminal-successor.v1" and payload["scopeDigest"] == self.flow.DECISION
                and payload["commit"] == SOURCE and payload["operatorId"] == "viveca-walton"
                and payload["repository"] == writer.PLATFORM and payload["missionId"] == "MB03-MISSION-001",
                "Signed successor binding differs")
        return payload


def main(run, sha, version, private, public, image=None):
    h.checked_writer_version(version)
    if sys.platform == "darwin":
        os.environ.setdefault("SSL_CERT_FILE", "/etc/ssl/cert.pem")
    os.chdir(ROOT)
    require(writer.command(["git", "rev-parse", "HEAD"]).decode().strip() == sha
            and not writer.command(["git", "status", "--porcelain", "--untracked-files=no"]),
            "Use clean tracked source at the reviewed SHA")
    custody = TerminalCustody(private, public, image) if image else RecoveryCustody(private, public)
    if run == "--preflight-only":
        access = writer.check_writer_access(version)
        writer.verify_version_state(access, writer.RESOURCE + str(int(version) - 1), "DISABLED")
        custody.preflight()
        require(not os.path.lexists(writer.KEY.parent / ("writer-check-" + version + ".issued")),
                "Writer issuance marker already exists; reconcile only")
        print("Local recovery preflight passed. No grant issued or signature requested.")
        return
    bound = custody.flow.binding(run, sha, version, image) if image else h.binding(run, sha, version)
    def terminate(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, terminate)
    try:
        writer.issue_and_watch(bound, custody)
    finally:
        custody.cleanup()


if __name__ == "__main__":
    try:
        successor = sys.argv[1:2] == ["--mission-001-continuation"]
        args = sys.argv[2:] if successor else sys.argv[1:]
        require(len(args) == (6 if successor else 5), "Usage: recovery_custodian.py RUN_OR_--preflight-only CORE_SHA WRITER_VERSION PRIVATE_PEM PUBLIC_PEM")
        if successor:
            import successor_handoff
            successor_handoff.checked_image(args[-1])
            require(args[2] == successor_handoff.WRITER, "Unexpected successor writer version")
        main(*args)
    except (Exception, KeyboardInterrupt) as exc:
        print(str(exc) if isinstance(exc, HandoffError) else "Recovery stopped; reconcile run and secret versions.",
              file=sys.stderr)
        sys.exit(1)
