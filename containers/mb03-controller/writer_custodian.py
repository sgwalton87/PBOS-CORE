"""Local App custodian only. Start alongside a separately authorized, already dispatched check."""
import base64
import http.client
import json
import os
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

from writer_handoff import (HandoffError, ISSUE, MANIFEST, OWNER_ID, PREFIX, REPO,
                            approved_step, binding, gh_json, require, timestamp)

APP = "5983678"
INSTALLATION = "187280270"
PLATFORM = "sgwalton87/playbook-platform"
REPO_ID = 1273877600
PERMISSIONS = {"contents": "write", "pull_requests": "write", "metadata": "read"}
KEY = Path.home() / ".pbos/secrets/mb03-staging-writer/github-app-5983678.pem"
SECRET = "mb03-staging-writer-grant"
PROJECT = "pbos-genesis-staging"
RESOURCE = "projects/211508256780/secrets/" + SECRET + "/versions/"
SCRIPT = Path(__file__).resolve().parent / "writer-readiness.py"


def command(argv, data=None, *, timeout=30):
    return subprocess.check_output(argv, input=data, stderr=subprocess.DEVNULL, timeout=timeout)


def preflight_command(argv, label):
    # Allow for local CLI startup; no retries and no change to any write deadline.
    try:
        return command(argv, timeout=90)
    except subprocess.TimeoutExpired:
        raise HandoffError(f"{label} timed out after 90 seconds") from None
    except (OSError, subprocess.CalledProcessError):
        raise HandoffError(f"{label} unavailable") from None


def preflight_access_token():
    return preflight_command(["gcloud", "auth", "print-access-token"],
                             "Local staging authentication").decode().strip()


def cloud(argv, data=None):
    args = ["gcloud", *argv, "--project=" + PROJECT, "--quiet", "--format=json"]
    if argv[:3] == ["secrets", "versions", "list"] and len(argv) == 4:
        label = "Writer" if argv[3] == SECRET else "Approval"
        raw = preflight_command(args, f"{label} secret version inventory")
        try:
            versions = json.loads(raw)
        except ValueError:
            raise HandoffError(f"Invalid {label.lower()} secret version inventory") from None
        require(isinstance(versions, list), f"Invalid {label.lower()} secret version inventory")
        return versions
    if argv[:3] == ["secrets", "versions", "describe"]:
        return json.loads(preflight_command(args, "Secret cleanup metadata"))
    out = command(args, data)
    return json.loads(out) if out.strip() else None


def verify_version_state(access, name, expected):
    # Reuse the authenticated HTTPS path used to store the grant, without accessing its payload.
    try:
        status, meta = request("secretmanager.googleapis.com", "/v1/" + name, "GET", access)
    except (OSError, http.client.HTTPException, ValueError):
        raise HandoffError("Secret version metadata read was inconclusive") from None
    require(status == 200 and isinstance(meta, dict) and meta.get("name") == name
            and meta.get("state") == expected, "Exact secret version state unconfirmed")


def disable_verified(secret, version, resource):
    # A lost acknowledgement may follow a successful disable. Inspect once in either case.
    try:
        cloud(["secrets", "versions", "disable", version, "--secret=" + secret])
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    meta = cloud(["secrets", "versions", "describe", version, "--secret=" + secret])
    require(isinstance(meta, dict) and meta.get("name") == resource + version
            and meta.get("state") == "DISABLED", "Secret disablement unconfirmed; reconcile exact version")
    print("Verified disabled " + secret + " version " + version, flush=True)


def disabled_predecessors(version, secret=SECRET, resource=RESOURCE):
    versions = cloud(["secrets", "versions", "list", secret])
    require(len(versions) + 1 == int(version) and {v["name"]: v["state"] for v in versions} ==
            {resource + str(i): "DISABLED" for i in range(1, len(versions) + 1)},
            "Secret version history moved; reconcile")


def app_jwt():
    require(KEY.resolve(strict=True) == KEY, "Unexpected App key location")
    for directory in (KEY.parent, KEY.parent.parent, KEY.parent.parent.parent):
        info = directory.stat()
        require(info.st_uid == os.getuid() and not info.st_mode & 0o077, "Unsafe custody directory")
    fd = os.open(KEY, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size < 65536, "Unsafe key file")
        def encode(raw):
            return base64.urlsafe_b64encode(raw).rstrip(b"=")
        now = int(time.time())
        claim = json.dumps({"iat": now - 60, "exp": now + 300, "iss": APP}).encode()
        signed = encode(b'{"alg":"RS256","typ":"JWT"}') + b"." + encode(claim)
        signature = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", "/dev/fd/" + str(fd)],
                                            input=signed, pass_fds=(fd,), timeout=10, stderr=subprocess.DEVNULL)
        return (signed + b"." + encode(signature)).decode()
    finally:
        os.close(fd)


def request(host, path, method, bearer, body=None):
    conn = http.client.HTTPSConnection(host, timeout=20)
    try:
        headers = {"Authorization": "Bearer " + bearer, "Content-Type": "application/json",
                   "User-Agent": "PBOS-staging-writer"}
        conn.request(method, path, None if body is None else json.dumps(body), headers)
        res = conn.getresponse()
        data = res.read(1048577)
        require(len(data) <= 1048576, "Response size exceeded")
        return res.status, json.loads(data) if data and 200 <= res.status < 300 else {}
    finally:
        conn.close()


def selected(repos):
    return len(repos) == 1 and repos[0]["id"] == REPO_ID and repos[0]["full_name"] == PLATFORM


def github(method, path, bearer, data=None):
    return request("api.github.com", path, method, bearer, data)


def wait_for_approval(bound, check=approved_step, pause=time.sleep):
    while not check(bound):
        pause(10)


def verify_receipt(version):
    job = cloud(["run", "jobs", "describe", "pbos-mb03-playbook-readiness", "--region=us-west1"])
    execution = job["status"]["latestCreatedExecution"]["name"]
    result = subprocess.check_output([sys.executable, str(SCRIPT), "inspect", MANIFEST, version, execution],
                                     stderr=subprocess.DEVNULL, timeout=120)
    receipt = json.loads(result.splitlines()[-1])
    require(receipt["status"] == "RECOVERY_WRITER_GRANT_VERIFIED" and receipt["execution"] == execution
            and receipt["missionExecutionAuthorized"] is False, "Execution-specific receipt unavailable")
    print(json.dumps(receipt), flush=True)


def check_writer_access(version):
    require(gh_json("user")["id"] == OWNER_ID, "Expected the authorized GitHub custodian account")
    disabled_predecessors(version)
    access = preflight_access_token()
    needed = {"secretmanager.versions.add", "secretmanager.versions.get",
              "secretmanager.versions.list", "secretmanager.versions.disable"}
    status, iam = request("secretmanager.googleapis.com", "/v1/projects/" + PROJECT + "/secrets/" + SECRET
                          + ":testIamPermissions", "POST", access, {"permissions": sorted(needed)})
    require(status == 200 and needed.issubset(iam.get("permissions", [])), "Custodian secret permissions incomplete")
    return access


def issue_and_watch(bound, recovery=None):
    version = bound["version"]
    print("Checking writer inventory and custody before issuance.", flush=True)
    check_writer_access(version)
    if recovery:
        recovery.preflight()
        print("Local preflight passed. Waiting for protected approval and live preflight before issuance.", flush=True)
        wait_for_approval(bound, recovery.approved)
    else:
        wait_for_approval(bound)
    active = recovery.approved if recovery else approved_step
    disabled_predecessors(version)
    require(active(bound), "Run no longer accepts a grant")
    # A durable local exclusive marker prevents another issue after cancellation or an ambiguous response.
    marker = KEY.parent / ("writer-check-" + version + ".issued")
    access = preflight_access_token()
    if recovery:
        verify_version_state(access, RESOURCE + str(int(version) - 1), "DISABLED")
        require(active(bound), "Protected handoff closed during metadata preflight")
    jwt = app_jwt()
    if recovery:
        require(recovery.approved(bound, reserve=recovery.issuance_budget), "Too late to issue a writer grant")
    os.close(os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    token = None
    stored = None
    add_sent = False
    try:
        status, grant = github("POST", "/app/installations/" + INSTALLATION + "/access_tokens", jwt,
                               {"repository_ids": [REPO_ID], "permissions": PERMISSIONS})
        require(status == 201, "Writer token issuance failed")
        token = grant["token"]
        expiry = timestamp(grant["expires_at"])
        require(token and not any(c.isspace() for c in token) and grant["permissions"] == PERMISSIONS
                and selected(grant["repositories"]) and time.time() + 30 * 60 < expiry <= time.time() + 61 * 60,
                "Issued scope or lifetime differs")
        status, listing = github("GET", "/installation/repositories?per_page=2", token)
        require(status == 200 and listing["total_count"] == 1 and selected(listing["repositories"]),
                "Installation repository mismatch")
        disabled_predecessors(version)
        require(recovery.approved(bound, reserve=recovery.signing_budget) if recovery else active(bound),
                "Protected handoff window has closed")
        # Exactly one add request. Never put grant bytes in argv, environment, files or command output.
        payload = base64.b64encode(json.dumps(grant).encode()).decode()
        add_sent = True
        status, saved = request("secretmanager.googleapis.com", "/v1/projects/" + PROJECT + "/secrets/" +
                                SECRET + ":addVersion", "POST", access, {"payload": {"data": payload}})
        require(status == 200 and saved["name"].startswith(RESOURCE)
                and saved["name"][len(RESOURCE):].isdigit(), "Secret creation ambiguous; reconcile metadata")
        stored = saved["name"][len(RESOURCE):]
        require(stored == version and saved["state"] == "ENABLED", "Unexpected new secret version")
        print("Writer version " + stored + " created. Checking metadata before handoff.", flush=True)
        verify_version_state(access, RESOURCE + stored, "ENABLED")
        require(active(bound), "Protected handoff closed after grant storage")
        if recovery:
            body = recovery.confirm(bound, grant, token)
        else:
            body = PREFIX + json.dumps({**bound, "expiresAt": grant["expires_at"]}, sort_keys=True)
        try:
            posted = gh_json(ISSUE, body={"body": body})
            require(posted["body"] == body and posted["user"]["id"] == OWNER_ID, "Handoff not confirmed")
        except (subprocess.SubprocessError, OSError, json.JSONDecodeError):
            # The POST might already be visible. Never repost or disable underneath a running check.
            print("Handoff acknowledgement unavailable; observing the existing run", flush=True)
        deadline = time.monotonic() + min(16 * 60, expiry - time.time() - 16 * 60)
        while time.monotonic() < deadline:
            try:
                run = gh_json("repos/" + REPO + "/actions/runs/" + bound["run"])
            except (subprocess.SubprocessError, OSError, json.JSONDecodeError):
                time.sleep(5)
                continue
            require(run["head_sha"] == bound["sha"] and run["run_attempt"] == 1, "Run scope changed")
            if run["status"] == "completed":
                require(run["conclusion"] == "success", "Protected receipt check did not pass")
                if not recovery:
                    verify_receipt(version)
                return
            time.sleep(5)
        raise ValueError("Readiness outcome inconclusive")
    finally:
        try:
            if token:
                status, _ = github("DELETE", "/installation/token", token)
                require(status == 204, "Token revocation unconfirmed")
        finally:
            if stored:
                disable_verified(SECRET, stored, RESOURCE)
            elif add_sent:
                print("Check the secret version inventory for an unacknowledged add before any further action.", file=sys.stderr)


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 4, "Usage: writer_custodian.py RUN_ID APPROVED_CORE_SHA GRANT_VERSION")
        if sys.platform == "darwin" and Path("/etc/ssl/cert.pem").is_file():
            os.environ.setdefault("SSL_CERT_FILE", "/etc/ssl/cert.pem")
        _, run_id, reviewed, version = sys.argv
        bound = binding(run_id, reviewed, version)
        os.chdir(SCRIPT.parent)
        require(command(["git", "rev-parse", "HEAD"]).decode().strip() == reviewed
                and not command(["git", "status", "--porcelain", "--untracked-files=no"]),
                "Use clean tracked source at the approved commit")
        def terminate(*_):
            raise KeyboardInterrupt
        signal.signal(signal.SIGTERM, terminate)
        issue_and_watch(bound)
    except (Exception, KeyboardInterrupt) as exc:
        # Provider bodies and subprocess arguments may contain credential material.
        print(str(exc) if isinstance(exc, HandoffError)
              else "Custodian stopped; reconcile sanitized run and cleanup evidence before any further action.", file=sys.stderr)
        sys.exit(1)
