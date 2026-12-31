#!/usr/bin/env python3
"""
Local web server for the Capistrano Beach Rainfall Tracker.

Serves the dashboard on http://127.0.0.1:8765 and exposes:
  - GET  /api/status  -> checks if WU_API_KEY is configured + last update time
  - POST /api/refresh -> runs update_rainfall.py live and returns updated dataset

Usage:
  python3 scripts/serve.py
  python3 scripts/serve.py --port 8765
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

import update_noaa  # noqa: E402
import update_rainfall  # noqa: E402


class RainfallHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, code: int, payload: dict) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.path == "/api/status":
            has_key = bool(update_rainfall.load_api_key(None))
            raw = json.loads((ROOT / "data" / "raw_collected.json").read_text(encoding="utf-8"))
            self._send_json(200, {
                "ok": True,
                "server": True,
                "has_api_key": has_key,
                "collected_at": raw.get("collected_at"),
                "date_range": raw.get("date_range"),
            })
            return
        super().do_GET()

    def do_POST(self) -> None:
        if self.path == "/api/refresh":
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            try:
                req_json = json.loads(body) if body.strip() else {}
            except json.JSONDecodeError:
                req_json = {}

            mode = req_json.get("mode", "incremental")
            if mode == "noaa":
                try:
                    dataset = update_noaa.update_noaa()
                    self._send_json(200, {"ok": True, "data": dataset})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            api_key = update_rainfall.load_api_key(req_json.get("apiKey"))
            if not api_key and mode != "recalibrate":
                self._send_json(400, {
                    "ok": False,
                    "error": "No WU_API_KEY found. Add WU_API_KEY=... to .env or pass an API key in the Refresh dialog.",
                })
                return

            try:
                dataset = update_rainfall.update_all(api_key=api_key, mode=mode)
                self._send_json(200, {"ok": True, "data": dataset})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve the Capistrano Beach Rainfall Tracker web app.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()

    handler = functools.partial(RainfallHandler, directory=str(ROOT))
    server = http.server.ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Capistrano Beach Rainfall Tracker running at http://{args.host}:{args.port}/")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        server.server_close()


if __name__ == "__main__":
    main()
