"""Loopback Responses fixture for the pinned CLI. Runs in the network-isolated CI image."""
import json
import shlex
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

target, encoded = sys.argv[1:]
call_id = "call_mb03_fixture"
sentinel = "mb03-fixture-edit-completed"
command = (
    "printf %s " + shlex.quote(encoded) + " | base64 -d > " + shlex.quote(target)
    + " && printf %s " + shlex.quote(sentinel)
)


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        if self.path != "/v1/responses" or not 0 < size <= 1048576:
            return self.send_error(400)

        body = json.loads(self.rfile.read(size))
        capture = Path("/tmp/mb03-request-body")
        if not capture.exists():
            capture.write_text(json.dumps(body))
            tools = {tool.get("name") for tool in body["tools"] if tool["type"] == "function"}
            if "exec_command" in tools:
                name, args = "exec_command", {"cmd": command}
            elif "shell" in tools:
                name, args = "shell", {"command": ["/bin/sh", "-c", command]}
            elif "shell_command" in tools:
                name, args = "shell_command", {"command": command}
            else:
                return self.send_error(400, "No shell tool in CLI request")
            item = {"type": "function_call", "id": "fc_1", "call_id": call_id,
                    "name": name, "arguments": json.dumps(args), "status": "completed"}
            turn = 1
        else:
            results = [entry for entry in body["input"] if isinstance(entry, dict)
                       and entry.get("type") == "function_call_output" and entry.get("call_id") == call_id]
            if len(results) != 1 or sentinel not in str(results[0]["output"]):
                return self.send_error(400, "CLI did not return the edit receipt")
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
