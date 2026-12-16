"""Run a pinned disposable emulator with no inherited credentials or cloud endpoints."""
import hashlib
import json
import os
import pwd
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
BINARY_SHA256 = "11789f3eef5eeb8bc05dff6168388b9cc9dfd2a3012dc3504709d46f2c44918c"
HOST = "127.0.0.1"


def run(binary, a1=False):
    if hashlib.sha256(binary.read_bytes()).hexdigest() != BINARY_SHA256:
        raise ValueError("Unexpected emulator digest")
    with tempfile.TemporaryDirectory(prefix="mb03-storage-") as directory:
        with socket.socket() as sock:
            sock.bind((HOST, 0))
            port = str(sock.getsockname()[1])
        env = dict(HOME=directory, TMPDIR=directory, PATH="/usr/local/bin:/usr/bin:/bin")
        with subprocess.Popen([str(binary), "-backend", "memory", "-scheme", "http",
                               "-host", HOST, "-port", port, "-log-level", "error"],
                              cwd=directory, env=env, stdout=subprocess.DEVNULL) as server:
            try:
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                for _ in range(100):
                    if server.poll() is not None:
                        raise RuntimeError("Emulator stopped during startup")
                    try:
                        with opener.open(f"http://{HOST}:{port}/storage/v1/b", timeout=1) as response:
                            if response.status == 200 and not json.load(response).get("items"):
                                break
                    except OSError:
                        time.sleep(.05)
                else:
                    raise RuntimeError("No empty emulator available")
                if a1:
                    env.update(PGUSER=pwd.getpwuid(os.getuid()).pw_name, PGHOST=os.environ["PGHOST"],
                               NODE_PATH=str(ROOT / "scripts/mb03_review/a1/fixture/node_modules"),
                               MB03_TEST_GCS_PORT=port)
                    subprocess.run([shutil.which("node") or "node", "--import", "tsx",
                                    "scripts/mb03_review/a1/integration.cjs"],
                                   cwd=ROOT, env=env, check=True, timeout=45)
                    report = dict(scope="A1_LOCAL_ONLY", effectiveObjectWriteVerified=False,
                                  authorizedToExecute=False)
                else:
                    worker = subprocess.run(
                        [shutil.which("node") or "node", "--import", "tsx",
                         "scripts/mb03_loopback/verify.ts", port, directory],
                        cwd=ROOT, env=env, stdout=subprocess.PIPE, check=True, timeout=45)
                    report = json.loads(worker.stdout)
                if server.poll() is not None:
                    raise RuntimeError("Emulator exited unexpectedly")
            finally:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
    if Path(directory).exists():
        raise RuntimeError("Fixture directory remains")
    print(json.dumps(dict(report, emulatorSha256=BINARY_SHA256, teardown=True), indent=2))


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(strict=True), sys.argv[2:] == ["--a1"])
