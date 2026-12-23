"""Capture the JSON body Codex sends to a custom Responses API provider.

Starts a tiny local HTTP server, points an isolated CODEX_HOME at it,
runs one ephemeral `codex exec` turn, and saves what arrives on the wire.
"""

from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parent
WORKSPACE = ROOT.parent
CAPTURE_HOME = WORKSPACE / ".codex-probe-capture"
EXE = (
    Path(os.environ["APPDATA"])
    / "npm"
    / "node_modules"
    / "@openai"
    / "codex"
    / "node_modules"
    / "@openai"
    / "codex-win32-x64"
    / "vendor"
    / "x86_64-pc-windows-msvc"
    / "bin"
    / "codex.exe"
)

captured: list[dict] = []
stop = threading.Event()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # keep stdout clean
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw)
        except Exception:
            body = None
        captured.append(
            {
                "path": self.path,
                "headers": dict(self.headers),
                "json": body,
                "text": raw.decode("utf-8", "replace"),
            }
        )
        if len(captured) == 1:
            (ROOT / "captured_request.json").write_text(
                json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            (ROOT / "captured_request_headers.json").write_text(
                json.dumps(dict(self.headers), ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            (ROOT / "captured_request_meta.json").write_text(
                json.dumps(
                    {
                        "method": self.command,
                        "path": self.path,
                        "request_bytes": length,
                        "input_items": len(body.get("input", [])) if isinstance(body, dict) else None,
                        "top_level_keys": list(body) if isinstance(body, dict) else None,
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )

        response_id = f"resp_capture_{len(captured)}"
        message = {
            "id": f"msg_capture_{len(captured)}",
            "type": "message",
            "status": "completed",
            "role": "assistant",
            "content": [{"type": "output_text", "text": "OK", "annotations": []}],
        }
        base_response = {
            "id": response_id,
            "object": "response",
            "created_at": int(time.time()),
            "status": "in_progress",
            "model": "gpt-6.2-sol",
            "output": [],
            "usage": None,
            "parallel_tool_calls": True,
            "tool_choice": "auto",
            "tools": [],
        }
        events = [
            ("response.created", {"type": "response.created", "response": base_response}),
            (
                "response.output_item.added",
                {
                    "type": "response.output_item.added",
                    "output_index": 0,
                    "item": {
                        "id": message["id"],
                        "type": "message",
                        "status": "in_progress",
                        "role": "assistant",
                        "content": [],
                    },
                },
            ),
            (
                "response.output_text.delta",
                {
                    "type": "response.output_text.delta",
                    "item_id": message["id"],
                    "output_index": 0,
                    "content_index": 0,
                    "delta": "OK",
                },
            ),
            (
                "response.output_item.done",
                {
                    "type": "response.output_item.done",
                    "output_index": 0,
                    "item": message,
                },
            ),
        ]
        done_response = dict(base_response)
        done_response.update(
            {
                "status": "completed",
                "output": [message],
                "usage": {
                    "input_tokens": 1,
                    "input_tokens_details": {"cached_tokens": 0},
                    "output_tokens": 1,
                    "output_tokens_details": {"reasoning_tokens": 0},
                    "total_tokens": 2,
                },
            }
        )
        events.append(("response.completed", {"type": "response.completed", "response": done_response}))

        payload = b"".join(
            f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")
            for name, data in events
        ) + b"data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(payload)
        self.wfile.flush()


def main():
    CAPTURE_HOME.mkdir(exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (CAPTURE_HOME / "config.toml").write_text(
        "\n".join(
            [
                'model = "gpt-6.2-sol"',
                'model_provider = "localcap"',
                'model_reasoning_effort = "low"',
                "approval_policy = \"never\"",
                "sandbox_mode = \"read-only\"",
                "",
                "[model_providers.localcap]",
                'name = "Local Capture"',
                f'base_url = "http://127.0.0.1:{port}/v1"',
                'env_key = "LOCAL_CODEX_KEY"',
                'wire_api = "responses"',
                "request_max_retries = 0",
                "stream_max_retries = 0",
                "requires_openai_auth = false",
                "",
            ]
        ),
        encoding="utf-8",
    )
    env = os.environ.copy()
    env["CODEX_HOME"] = str(CAPTURE_HOME)
    env["LOCAL_CODEX_KEY"] = "dummy-key-for-capture"
    argv = [
        str(EXE),
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--json",
        "-C",
        str(WORKSPACE),
        "Reply with exactly OK.",
    ]
    try:
        proc = subprocess.run(
            argv,
            cwd=str(WORKSPACE),
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=120,
        )
    except subprocess.TimeoutExpired as error:
        print("TIMEOUT", error)
        proc = None
    server.shutdown()
    if proc is not None:
        (ROOT / "capture_stdout.txt").write_bytes(proc.stdout)
        (ROOT / "capture_stderr.txt").write_bytes(proc.stderr)
        print("exit", proc.returncode, "requests", len(captured))
        print("stdout:", proc.stdout.decode("utf-8", "replace")[-1500:])
        print("stderr:", proc.stderr.decode("utf-8", "replace")[-1500:])
    if captured:
        keys = list(captured[0]["json"] or {})
        print("request keys:", keys)


if __name__ == "__main__":
    main()
