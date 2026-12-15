"""Send one test command on the existing VM's local serial socket."""
import json
import os
import socket
import sys

with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(40)
    client.connect(os.environ["MB03_OFFLINE_VM_SOCKET"])
    client.sendall(json.dumps({"cwd": sys.argv[1], "argv": sys.argv[2:]}).encode() + b"\n")
    print(client.makefile("rb").readline().decode(), end="")
