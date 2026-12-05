"""Zero-dependency local preview & CORS proxy server (supports streaming SSE)."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WWW_DIR = Path(__file__).resolve().parent / "www"


class AppHandler(SimpleHTTPRequestHandler):
    def do_POST(self) -> None:
        if self.path == "/api/proxy":
            self._handle_proxy()
            return
        if self.path == "/api/proxy-stream":
            self._handle_proxy_stream()
            return
        self.send_error(404)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _handle_proxy(self) -> None:
        try:
            payload = self._read_json_body()
            url = payload["url"]
            method = payload.get("method", "GET").upper()
            headers = payload.get("headers") or {}
            body_str = payload.get("body") or ""
            data = body_str.encode("utf-8") if body_str and method != "GET" else None

            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            with urllib.request.urlopen(req, timeout=120) as resp:
                resp_text = resp.read().decode("utf-8", errors="replace")
                out = {"status": resp.status, "text": resp_text}
        except urllib.error.HTTPError as e:
            out = {
                "status": e.code,
                "text": e.read().decode("utf-8", errors="replace"),
            }
        except Exception as exc:
            out = {"status": 0, "error": str(exc)}

        encoded = json.dumps(out, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _handle_proxy_stream(self) -> None:
        try:
            payload = self._read_json_body()
            url = payload["url"]
            method = payload.get("method", "POST").upper()
            headers = payload.get("headers") or {}
            body_str = payload.get("body") or ""
            data = body_str.encode("utf-8") if body_str and method != "GET" else None
            req = urllib.request.Request(url, data=data, headers=headers, method=method)

            with urllib.request.urlopen(req, timeout=120) as resp:
                self.send_response(resp.status)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    self.wfile.write(line)
                    self.wfile.flush()
        except urllib.error.HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(err_body)
        except Exception as exc:
            self.send_response(500)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(str(exc).encode("utf-8"))


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    handler = partial(AppHandler, directory=str(WWW_DIR))
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    print(f"MaiMemo CET-4 Reader preview running at http://127.0.0.1:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
