"""Use only during a separately authorized recovery, in the custodians' protected local session."""
import base64
import hashlib
import json
import os
import select
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

import recovery_handoff as h
import writer_custodian as writer
from writer_handoff import HandoffError, require, timestamp

ROOT = h.HERE.parents[1]
SOURCE = "b2c2259d67f30ca068f32cd1889542991f294e42"
TARGET = "docs/pbos-missions/MB03-MISSION-001.md"
BRANCH = "pbos/mission-MB03-MISSION-001"
RESOURCE = writer.RESOURCE.replace(writer.SECRET, h.APPROVAL)
SIGNER = ["node", "--import", "tsx", "pbos/tools/mb03-sign-mission.ts"]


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
    require(read("/pulls?state=all&head=sgwalton87%3Apbos%2Fmission-MB03-MISSION-001&base=main&per_page=2") == [],
            "Existing recovery PR; reconcile only")
    require(writer.github("GET", repo + "/git/ref/heads/" + BRANCH, token)[0] == 404,
            "Recovery branch exists or cannot be inspected")


class RecoveryCustody:
    def __init__(self, private, public):
        self.private, self.public = private, public
        self.stored = None
        self.add_sent = False

    approved = staticmethod(h.approved)

    def preflight(self):
        require(sys.stdin.isatty() and sys.stderr.isatty(), "Custodians need their interactive local terminal")
        for name in (self.private, self.public):
            path = Path(name)
            meta = path.lstat()
            require(path.is_absolute() and path.resolve(strict=True) == path and stat.S_ISREG(meta.st_mode)
                    and meta.st_uid == os.getuid() and not meta.st_mode & 0o077 and 0 < meta.st_size <= 65536,
                    "Protected signer path or permissions differ")
        require(writer.cloud(["secrets", "versions", "list", h.APPROVAL]) == [], "Approval inventory changed")
        access = writer.command(["gcloud", "auth", "print-access-token"]).decode().strip()
        needs = {"secretmanager.versions." + verb for verb in ("list", "get", "add", "disable")}
        status, iam = writer.request("secretmanager.googleapis.com", "/v1/projects/" + writer.PROJECT +
                                     "/secrets/" + h.APPROVAL + ":testIamPermissions", "POST", access,
                                     {"permissions": sorted(needs)})
        require(status == 200 and needs.issubset(iam.get("permissions", [])), "Approval custodian permissions incomplete")
        preview = json.loads(subprocess.check_output([*SIGNER, "--preview-plan-ready"], cwd=ROOT, timeout=30))
        der = writer.command(["openssl", "pkey", "-pubin", "-in", self.public, "-outform", "DER"])
        require(hashlib.sha256(der).hexdigest() == preview["operatorPublicKeySha256"], "Registered public key differs")
        require(preview["pin"]["runId"] == h.PIN and preview["scopeDigest"] == h.DIGEST
                and preview["publicationBase"] == h.BASE, "Local signer preview differs")

    def confirm(self, bound, grant, token):
        github_preflight(token)
        self.preflight()
        require(h.approved(bound) and timestamp(grant["expires_at"]) > time.time() + 900,
                "Protected preflight or writer lifetime changed")
        print("Writer scope and protected preflight passed. Viveca may now review the recovery signer.", flush=True)
        raw = subprocess.check_output([*SIGNER, "--recover-plan-ready", "MB03-MISSION-001", "viveca-walton",
                                       self.private, self.public], cwd=ROOT, timeout=180)
        require(0 < len(raw) <= 8192, "Unexpected signer output")
        envelope = json.loads(raw)
        payload = envelope["approval"]["payload"]
        require(payload["scopeDigest"] == h.DIGEST and envelope["pin"]["runId"] == h.PIN
                and envelope["publicationBase"] == h.BASE, "Signed recovery binding differs")
        phrase = "EXECUTE " + payload["nonce"]
        print("Owner: authorize one submission for protected run " + bound["run"] + " by entering " + phrase,
              file=sys.stderr, flush=True)
        require(select.select([sys.stdin], [], [], 90)[0] and sys.stdin.readline().strip() == phrase,
                "Owner did not confirm this nonce")
        require(timestamp(payload["expiresAt"]) >= time.time() + 680 and h.approved(bound),
                "Handoff too late; do not submit")
        require(writer.cloud(["secrets", "versions", "list", h.APPROVAL]) == [], "Approval slot already used")
        access = writer.command(["gcloud", "auth", "print-access-token"]).decode().strip()
        self.add_sent = True
        status, result = writer.request("secretmanager.googleapis.com", "/v1/projects/" + writer.PROJECT +
                                        "/secrets/" + h.APPROVAL + ":addVersion", "POST", access,
                                        {"payload": {"data": base64.b64encode(raw).decode()}})
        name = result.get("name", "")
        require(status == 200 and name.startswith(RESOURCE) and name[len(RESOURCE):].isdigit(),
                "Approval add ambiguous; reconcile only")
        self.stored = name[len(RESOURCE):]
        require(self.stored == h.APPROVAL_VERSION and result["state"] == "ENABLED", "Unexpected approval version")
        meta = writer.cloud(["secrets", "versions", "describe", self.stored, "--secret=" + h.APPROVAL])
        require(meta["name"] == name and meta["state"] == "ENABLED" and h.approved(bound),
                "Protected run or approval version changed")
        return h.PREFIX + json.dumps({**bound, **{k: payload[k] for k in ("nonce", "issuedAt", "expiresAt")},
                                      "grantExpiresAt": grant["expires_at"]}, sort_keys=True)

    def cleanup(self):
        if self.stored:
            writer.cloud(["secrets", "versions", "disable", self.stored, "--secret=" + h.APPROVAL])
            meta = writer.cloud(["secrets", "versions", "describe", self.stored, "--secret=" + h.APPROVAL])
            require(meta["name"] == RESOURCE + self.stored and meta["state"] == "DISABLED",
                    "Approval disablement unconfirmed")
            print("Verified disabled recovery approval version " + self.stored)
        elif self.add_sent:
            print("Approval version creation ambiguous. Reconcile metadata before proceeding.", file=sys.stderr)


def main(run, sha, private, public):
    if sys.platform == "darwin":
        os.environ.setdefault("SSL_CERT_FILE", "/etc/ssl/cert.pem")
    os.chdir(ROOT)
    require(writer.command(["git", "rev-parse", "HEAD"]).decode().strip() == sha
            and not writer.command(["git", "status", "--porcelain", "--untracked-files=no"]),
            "Use clean tracked source at the reviewed SHA")
    custody = RecoveryCustody(private, public)
    if run == "--preflight-only":
        writer.check_writer_access(h.WRITER_VERSION)
        custody.preflight()
        require(not os.path.lexists(writer.KEY.parent / ("writer-check-" + h.WRITER_VERSION + ".issued")),
                "Writer issuance marker already exists; reconcile only")
        print("Local recovery preflight passed. No grant issued or signature requested.")
        return
    bound = h.binding(run, sha)
    def terminate(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, terminate)
    try:
        writer.issue_and_watch(bound, custody)
    finally:
        custody.cleanup()


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (Exception, KeyboardInterrupt) as exc:
        print(str(exc) if isinstance(exc, HandoffError) else "Recovery stopped; reconcile run and secret versions.",
              file=sys.stderr)
        sys.exit(1)
