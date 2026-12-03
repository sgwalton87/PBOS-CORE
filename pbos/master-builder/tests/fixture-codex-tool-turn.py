"""Loopback Responses fixture for the pinned CLI. Runs in the network-isolated CI image."""
import base64
import json
import shlex
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

target, encoded, original = sys.argv[1:]
call_id = "call_mb03_fixture"
before, after = (base64.b64decode(value, validate=True).decode().splitlines() for value in (original, encoded))
patch = "\n".join(["*** Begin Patch", "*** Update File: " + target, "@@",
                   *("-" + line for line in before), *("+" + line for line in after), "*** End Patch"])
# Some CLI model profiles expose patching via exec_command instead of a named tool.
# In both cases Codex must run its patch tool inside the real worker boundary.
command = "apply_patch " + shlex.quote(patch)


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        if self.path != "/v1/responses" or not 0 < size <= 1048576:
            return self.send_error(400)

        request_bytes = self.rfile.read(size)
        body = json.loads(request_bytes)
        capture = Path("/tmp/mb03-request-body")
        if not capture.exists():
            capture.write_bytes(request_bytes)
            tools = {tool.get("name") for tool in body["tools"] if tool["type"] == "function"}
            custom = any(tool.get("name") == "apply_patch" and tool["type"] == "custom" for tool in body["tools"])
            if custom:
                item = {"type": "custom_tool_call", "id": "ctc_1", "call_id": call_id,
                        "name": "apply_patch", "input": patch, "status": "completed"}
            elif "exec_command" in tools:
                name, args = "exec_command", {"cmd": command}
            elif "shell" in tools:
                name, args = "shell", {"command": ["/bin/sh", "-c", command]}
            elif "shell_command" in tools:
                name, args = "shell_command", {"command": command}
            else:
                return self.send_error(400, "No shell tool in CLI request")
            if not custom:
                item = {"type": "function_call", "id": "fc_1", "call_id": call_id,
                        "name": name, "arguments": json.dumps(args), "status": "completed"}
            turn = 1
        else:
            results = [entry for entry in body["input"] if isinstance(entry, dict)
                       and entry.get("type") in ("function_call_output", "custom_tool_call_output") and entry.get("call_id") == call_id]
            if len(results) != 1 or "Success" not in str(results[0]["output"]) or target not in str(results[0]["output"]):
                return self.send_error(400, "CLI did not return the edit receipt")
            Path("/tmp/mb03-tool-output-request-body").write_bytes(request_bytes)
            Path("/tmp/mb03-tool-receipt").write_text(call_id)
            item = {"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": "Fixture edit complete.", "annotations": []}]}
            turn = 2

        response = {"id": "resp_fixture_" + str(turn), "object": "response", "model": body["model"],
                    "status": "completed", "output": [item], "usage": None}
        events = [
            {"type": "response.created", "response": {**response, "status": "in_progress", "output": []}},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed", "response": response},
        ]
        data = "".join("event: " + e["type"] + "\ndata: " + json.dumps(e) + "\n\n" for e in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


HTTPServer(("127.0.0.1", 18883), Fixture).serve_forever()
