#!/usr/bin/python3 -I
"""PID 1 for the networkless PR-test VM. Only the host serial channel runs fixture commands."""
import fcntl
import json
import os
import socket
import struct
import subprocess
import tty

os.environ["PATH"] = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# initramfs moves /proc, /sys and /dev into the guest. There is no virtual NIC.
if os.listdir("/sys/class/net") != ["lo"]:
    raise RuntimeError("Unexpected network interface in offline VM")
socket.sethostname(b"localhost")
with open("/etc/hosts", "w") as hosts:
    hosts.write("127.0.0.1 localhost\n::1 localhost\n")
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    interface = struct.pack("16sH14x", b"lo", 0)
    flags = struct.unpack("16sH14x", fcntl.ioctl(sock, 0x8913, interface))[1]
    fcntl.ioctl(sock, 0x8914, struct.pack("16sH14x", b"lo", flags | 1))
# A new PTY is required by Codex's shell tool. Some initramfs versions already mount devpts.
os.makedirs("/dev/pts", exist_ok=True)
if not os.path.ismount("/dev/pts"):
    subprocess.run(["mount", "-t", "devpts", "devpts", "/dev/pts", "-o", "gid=5,mode=620"], check=True)

with open("/dev/ttyS1", "r+b", buffering=0) as port:
    tty.setraw(port)
    port.write(b'{"ready":true}\n')
    while True:
        command = json.loads(port.readline())
        try:
            result = subprocess.run(command["argv"], cwd=command["cwd"], capture_output=True,
                                    text=True, timeout=30, stdin=subprocess.DEVNULL)
            reply = {"status": result.returncode, "stdout": result.stdout, "stderr": result.stderr}
        except (OSError, subprocess.SubprocessError) as error:
            reply = {"status": 125, "stdout": "", "stderr": str(error)}
        port.write(json.dumps(reply).encode() + b"\n")
