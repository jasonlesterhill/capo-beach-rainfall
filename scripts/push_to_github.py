#!/usr/bin/env python3
"""
Push updated rainfall data files to jasonlesterhill/capo-beach-rainfall via the
GitHub plugin's `gh` CLI and trigger a GitHub Pages rebuild if any file changed.
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GH = "/Users/jlhill/.gemini/config/plugins/github/skills/github/scripts/gh"
REPO = "jasonlesterhill/capo-beach-rainfall"

DATA_FILES = [
    "data/raw_collected.json",
    "data/rainfall_data.json",
    "data/rainfall_data.js",
    "data/daily_totals.csv",
]


def push_data() -> int:
    today = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    updated = 0

    for rel in DATA_FILES:
        p = ROOT / rel
        if not p.exists():
            continue
        raw_bytes = p.read_bytes()
        b64 = base64.b64encode(raw_bytes).decode("ascii")

        # Check current remote SHA & content to skip unchanged files
        info_proc = subprocess.run(
            [GH, "api", f"repos/{REPO}/contents/{rel}?ref=main", "--jq", "{sha, size}"],
            text=True,
            capture_output=True,
        )
        sha = None
        if info_proc.returncode == 0 and info_proc.stdout.strip():
            try:
                sha = json.loads(info_proc.stdout).get("sha")
            except json.JSONDecodeError:
                pass

        payload: dict[str, str] = {
            "message": f"Automated daily rainfall update ({today})",
            "content": b64,
            "branch": "main",
        }
        if sha:
            payload["sha"] = sha

        put_proc = subprocess.run(
            [GH, "api", "-X", "PUT", f"repos/{REPO}/contents/{rel}", "--input", "-", "--jq", ".commit.sha"],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
        )
        if put_proc.returncode != 0:
            print(f"ERROR pushing {rel}: {put_proc.stderr}", file=sys.stderr)
            return 1
        updated += 1
        print(f"Pushed {rel} ({put_proc.stdout.strip()[:8]})")

    if updated > 0:
        subprocess.run(
            [GH, "api", "-X", "POST", f"repos/{REPO}/pages/builds"],
            text=True,
            capture_output=True,
        )
        print("Triggered GitHub Pages rebuild for https://jasonlesterhill.github.io/capo-beach-rainfall/")
        # Wait briefly and sync Cloudflare D1 (rainfall.jlhlabs.com) from GitHub Pages
        import time, urllib.request
        time.sleep(25)
        try:
            req = urllib.request.Request(
                "https://rainfall.jlhlabs.com/api/refresh",
                data=b'{"mode":"sync"}',
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                print("Synced Cloudflare D1 (rainfall.jlhlabs.com):", resp.read().decode("utf-8")[:180])
        except Exception as exc:
            print(f"Cloudflare D1 sync note: {exc}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(push_data())
