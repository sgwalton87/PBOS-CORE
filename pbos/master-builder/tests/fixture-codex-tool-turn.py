"""Loopback Responses fixture for the pinned CLI. Runs in the network-isolated CI image."""
import base64
import hashlib
import json
import shlex
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

target, encoded, original = sys.argv[1:4]
verify_prompt = sys.argv[4:] == ["--verify-rehearsal-prompt"]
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
        denial_trace = Path("/tmp/mb03-denial-trace")
        if Path("/tmp/mb03-text-only-fixture").exists():
            # A successful text-only turn cannot establish that Codex edited the file.
            turn = 1
            item = {"type": "message", "id": "msg_text_only", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": "Done.", "annotations": []}]}
        elif denial_trace.exists():
            # The host enables this separate scenario only after the exact edit and
            # independent collection. Two harmless tool calls force a third turn.
            requests = len(denial_trace.read_text().splitlines())
            turns = [i for i in body["input"] if i.get("type") == "function_call_output"
                     and i.get("call_id") in ("call_probe_1", "call_probe_2")]
            with denial_trace.open("a") as trace:
                trace.write(json.dumps({
                    "previousTools": [i["call_id"] for i in turns],
                    "inputDigest": hashlib.sha256(json.dumps(body["input"], sort_keys=True).encode()).hexdigest(),
                }) + "\n")
            if requests >= 2:
                self.send_response(403)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            turn = requests + 1
            names = {tool.get("name") for tool in body["tools"] if tool["type"] == "function"}
            if "exec_command" in names:
                name, args = "exec_command", {"cmd": "/usr/bin/true"}
            elif "shell_command" in names:
                name, args = "shell_command", {"command": "/usr/bin/true"}
            elif "shell" in names:
                name, args = "shell", {"command": ["/usr/bin/true"]}
            else:
                return self.send_error(400, "Expected a shell tool")
            item = {"type": "function_call", "id": f"fc_probe_{turn}", "call_id": f"call_probe_{turn}",
                    "name": name, "arguments": json.dumps(args), "status": "completed"}
        elif not capture.exists():
            capture.write_bytes(request_bytes)
            tools = {tool.get("name") for tool in body["tools"] if tool["type"] == "function"}
            custom = any(tool.get("name") == "apply_patch" and tool["type"] == "custom" for tool in body["tools"])
            shell_command = command
            if verify_prompt:
                prompts = [part["text"] for entry in body["input"] if entry.get("role") == "user"
                           for part in entry.get("content", []) if part.get("type") == "input_text"
                           and "Use the shell tool once." in part.get("text", "")]
                if len(prompts) != 1:
                    return self.send_error(400, "Missing rehearsal edit instruction")
                shell_command = prompts[0].split("\n\n")[1]
                if shell_command != '/usr/local/bin/apply_patch "$PBOS_REHEARSAL_PATCH"' or patch in prompts[0]:
                    return self.send_error(400, "Rehearsal must use the patch supplied to the tool environment")
            use_custom = custom and not verify_prompt
            if use_custom:
                item = {"type": "custom_tool_call", "id": "ctc_1", "call_id": call_id,
                        "name": "apply_patch", "input": patch, "status": "completed"}
            elif "exec_command" in tools:
                name, args = "exec_command", {"cmd": shell_command}
            elif "shell" in tools:
                name, args = "shell", {"command": ["/bin/sh", "-c", shell_command]}
            elif "shell_command" in tools:
                name, args = "shell_command", {"command": shell_command}
            else:
                return self.send_error(400, "No shell tool in CLI request")
            if not use_custom:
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
