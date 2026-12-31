#!/usr/bin/env python3
"""
Fast concurrent Weather Underground PWS rainfall downloader & updater.

Uses the official Weather Company / Weather Underground PWS API v2
(https://api.weather.com/v2/pws/) with concurrent requests across the 10
closest stations in Capistrano Beach / Dana Point (92624), then automatically runs
calibrate.py to recompute anomaly flags, bias correction multipliers,
IDW weights, and web dashboard data files.

Requirements:
  - Python 3.9+ (standard library only, no pip packages required)
  - A free Weather Underground PWS API key (available to any WU account
    with a registered PWS at https://www.wunderground.com/member/api-keys)

Usage:
  # Set API key once in .env (WU_API_KEY=your_key) or environment variable:
  python3 scripts/update_rainfall.py                   # Fast incremental update (last 7d hourly + current)
  python3 scripts/update_rainfall.py --backfill-hourly # Backfill hourly data for ALL past rainy days
  python3 scripts/update_rainfall.py --full-season     # Sync entire Water Year (Oct 1 -> today)
  python3 scripts/update_rainfall.py --start 2026-12-01 --end 2026-12-31 --hourly
  python3 scripts/update_rainfall.py --recalibrate-only
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

# Allow importing calibrate.py from the same directory
SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

import calibrate  # noqa: E402

RAW_PATH = ROOT / "data" / "raw_collected.json"
ENV_PATH = ROOT / ".env"
API_BASE = "https://api.weather.com/v2/pws"


def load_api_key(cli_key: str | None) -> str | None:
    if cli_key:
        return cli_key.strip()
    if os.environ.get("WU_API_KEY"):
        return os.environ["WU_API_KEY"].strip()
    if ENV_PATH.exists():
        for line in ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == "WU_API_KEY":
                return v.strip().strip('"').strip("'")
    return None


def http_get_json(url: str, timeout: int = 20) -> dict[str, Any] | None:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "CapoBeachRainfallTracker/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 204:
                return None
            body = resp.read().decode("utf-8")
            return json.loads(body) if body.strip() else None
    except urllib.error.HTTPError as e:
        if e.code == 204:
            return None
        if e.code in (401, 403):
            raise RuntimeError(
                f"WU API authentication failed (HTTP {e.code}). Check your WU_API_KEY."
            ) from e
        raise RuntimeError(f"HTTP {e.code} for {url.split('apiKey=')[0]}...") from e


def date_chunks(start: dt.date, end: dt.date, max_days: int = 30) -> list[tuple[dt.date, dt.date]]:
    """Split a date range into <=31-day chunks accepted by api.weather.com/v2/pws/history/*."""
    chunks = []
    cur = start
    while cur <= end:
        chunk_end = min(end, cur + dt.timedelta(days=max_days))
        chunks.append((cur, chunk_end))
        cur = chunk_end + dt.timedelta(days=1)
    return chunks


def extract_hourly_deltas(observations: list[dict[str, Any]]) -> dict[str, dict[str, float]]:
    """
    Convert WU hourly/all observations into per-day, per-hour incremental rainfall (inches).

    WU's `imperial.precipTotal` is a running daily cumulative sum that normally resets
    at local midnight. We compute positive consecutive deltas within each local day,
    guarding against rolling-24h / delayed midnight resets.
    """
    by_day: dict[str, list[tuple[int, int, float, float]]] = {}
    for obs in observations:
        ts_local = obs.get("obsTimeLocal")  # e.g., "2026-12-31 09:59:14"
        if not ts_local or len(ts_local) < 16:
            continue
        day_str = ts_local[:10]
        hour = int(ts_local[11:13])
        minute = int(ts_local[14:16])
        imp = obs.get("imperial") or {}
        pt = imp.get("precipTotal")
        pr = imp.get("precipRate")
        if pt is None:
            continue
        by_day.setdefault(day_str, []).append(
            (hour, minute, float(pt), float(pr) if pr is not None else 0.0)
        )

    result: dict[str, dict[str, float]] = {}
    for day_str, rows in by_day.items():
        rows.sort(key=lambda r: (r[0], r[1]))
        # Guard against delayed midnight reset: if first reading is > 0.05 in with rate == 0
        # right after midnight, start baseline at that reading so we don't credit yesterday's rain
        first_h, first_m, first_pt, first_pr = rows[0]
        prev_pt = first_pt if (first_h == 0 and first_m <= 20 and first_pt > 0.05 and first_pr == 0.0) else 0.0

        hour_buckets: dict[str, float] = {}
        for h, _m, pt, _pr in rows:
            if pt < prev_pt - 0.01:
                # Midnight reset or counter reset occurred
                prev_pt = 0.0
            delta = pt - prev_pt
            if delta > 0.0005:
                hh = f"{h:02d}"
                hour_buckets[hh] = round(hour_buckets.get(hh, 0.0) + delta, 3)
            prev_pt = pt

        result[day_str] = hour_buckets
    return result


def fetch_station_daily(station_id: str, start: dt.date, end: dt.date, api_key: str) -> tuple[dict[str, float], set[str]]:
    """Fetch daily totals for a station across start..end. Returns (daily_vals, present_dates)."""
    daily_vals: dict[str, float] = {}
    present_dates: set[str] = set()
    for c_start, c_end in date_chunks(start, end, max_days=30):
        params = urllib.parse.urlencode({
            "stationId": station_id,
            "format": "json",
            "units": "e",
            "startDate": c_start.strftime("%Y%m%d"),
            "endDate": c_end.strftime("%Y%m%d"),
            "numericPrecision": "decimal",
            "apiKey": api_key,
        })
        data = http_get_json(f"{API_BASE}/history/daily?{params}")
        if not data:
            continue
        for obs in data.get("observations") or []:
            ts_local = obs.get("obsTimeLocal")
            if not ts_local:
                continue
            day_str = ts_local[:10]
            imp = obs.get("imperial") or {}
            pt = imp.get("precipTotal")
            if pt is not None:
                present_dates.add(day_str)
                daily_vals[day_str] = round(float(pt), 3)
    return daily_vals, present_dates


def fetch_station_hourly_range(station_id: str, start: dt.date, end: dt.date, api_key: str) -> dict[str, dict[str, float]]:
    """Fetch historical hourly rainfall for start..end in <=31-day chunks."""
    all_obs: list[dict[str, Any]] = []
    for c_start, c_end in date_chunks(start, end, max_days=30):
        params = urllib.parse.urlencode({
            "stationId": station_id,
            "format": "json",
            "units": "e",
            "startDate": c_start.strftime("%Y%m%d"),
            "endDate": c_end.strftime("%Y%m%d"),
            "numericPrecision": "decimal",
            "apiKey": api_key,
        })
        data = http_get_json(f"{API_BASE}/history/hourly?{params}")
        if data and data.get("observations"):
            all_obs.extend(data["observations"])
    return extract_hourly_deltas(all_obs)


def fetch_station_recent_7d(station_id: str, api_key: str) -> tuple[dict[str, float], dict[str, dict[str, float]], str | None]:
    """
    Fastest incremental update: 1 request for last 7 days hourly + 1 request for today's
    current/1day observations. Returns (daily_totals, hourly_by_day, status_str).
    """
    p7 = urllib.parse.urlencode({
        "stationId": station_id,
        "format": "json",
        "units": "e",
        "numericPrecision": "decimal",
        "apiKey": api_key,
    })
    obs_list: list[dict[str, Any]] = []
    d7 = http_get_json(f"{API_BASE}/observations/hourly/7day?{p7}")
    if d7 and d7.get("observations"):
        obs_list.extend(d7["observations"])

    d1 = http_get_json(f"{API_BASE}/observations/all/1day?{p7}")
    if d1 and d1.get("observations"):
        obs_list.extend(d1["observations"])

    hourly_by_day = extract_hourly_deltas(obs_list)

    # Also compute daily totals from the max precipTotal seen per day
    daily_totals: dict[str, float] = {}
    for day_str, hours in hourly_by_day.items():
        daily_totals[day_str] = round(sum(hours.values()), 3)

    status = "Connected" if obs_list else "Offline"
    return daily_totals, hourly_by_day, status


def merge_station_update(
    st: dict[str, Any],
    daily_vals: dict[str, float],
    present_dates: set[str],
    checked_range: tuple[dt.date, dt.date] | None,
    hourly_by_day: dict[str, dict[str, float]],
    status: str | None = None,
) -> None:
    if status:
        st["status"] = status

    rain_days: dict[str, float] = st.setdefault("rain_days", {})
    hourly: dict[str, dict[str, float]] = st.setdefault("hourly", {})

    # Expand existing missing_dates into a mutable set
    all_existing_dates = set(rain_days.keys())
    missing_set = set(st.get("missing_dates", []))

    for day_str, val in daily_vals.items():
        missing_set.discard(day_str)
        if val > 0.0:
            rain_days[day_str] = round(val, 3)
        elif day_str in rain_days:
            del rain_days[day_str]

    if checked_range:
        cur = checked_range[0]
        while cur <= checked_range[1]:
            ds = cur.isoformat()
            if ds not in present_dates and ds not in daily_vals:
                missing_set.add(ds)
            cur += dt.timedelta(days=1)

    for day_str, hmap in hourly_by_day.items():
        # Store hourly data for any rainy day (or update existing hourly day)
        if hmap or day_str in hourly or day_str in rain_days:
            hourly[day_str] = {hh: round(v, 3) for hh, v in sorted(hmap.items()) if v > 0}

    st["missing_dates"] = sorted(missing_set)
    st["rain_days"] = dict(sorted(rain_days.items()))
    st["hourly"] = dict(sorted(hourly.items()))


def update_all(
    api_key: str | None,
    mode: str = "incremental",
    start_str: str | None = None,
    end_str: str | None = None,
    include_hourly: bool = True,
) -> dict[str, Any]:
    t0 = time.time()
    raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))

    if mode == "recalibrate":
        out = calibrate.compute_dataset(raw)
        calibrate.print_summary(out)
        return out

    if not api_key:
        raise SystemExit(
            "ERROR: Missing WU_API_KEY.\n"
            "Set it in .env (WU_API_KEY=your_key), environment variable, or --api-key.\n"
            "Get a free PWS API key at: https://www.wunderground.com/member/api-keys"
        )

    today = dt.date.today()
    cur_end = dt.date.fromisoformat(raw["date_range"]["end"])
    cur_start = dt.date.fromisoformat(raw["date_range"]["start"])

    if start_str and end_str:
        req_start = dt.date.fromisoformat(start_str)
        req_end = dt.date.fromisoformat(end_str)
    elif mode == "full_season":
        # Water Year starts Oct 1
        wy_year = today.year if today.month >= 10 else today.year - 1
        req_start = dt.date(wy_year, 10, 1)
        req_end = today
    elif mode == "backfill_hourly":
        req_start = cur_start
        req_end = max(cur_end, today)
    else:
        # Incremental: fetch any gap since cur_end plus last 7 days hourly
        req_start = min(cur_end, today - dt.timedelta(days=6))
        req_end = today

    stations = raw["stations"]
    print(f"Updating {len(stations)} stations ({mode}: {req_start} -> {req_end}) concurrently...")

    def worker(st: dict[str, Any]) -> tuple[str, str]:
        sid = st["id"]
        if mode == "incremental" and (req_end - req_start).days <= 7:
            d_vals, h_vals, status = fetch_station_recent_7d(sid, api_key)
            merge_station_update(st, d_vals, set(d_vals.keys()), None, h_vals, status)
            return sid, f"OK ({len(h_vals)} days hourly)"
        elif mode == "backfill_hourly":
            # Fetch daily if needed, plus hourly across the full range
            h_vals = fetch_station_hourly_range(sid, req_start, req_end, api_key)
            d_vals, present = fetch_station_daily(sid, req_start, req_end, api_key)
            merge_station_update(st, d_vals, present, (req_start, req_end), h_vals)
            return sid, f"OK ({len(present)}d daily, {len(h_vals)}d hourly)"
        else:
            d_vals, present = fetch_station_daily(sid, req_start, req_end, api_key)
            h_vals = fetch_station_hourly_range(sid, req_start, req_end, api_key) if include_hourly else {}
            merge_station_update(st, d_vals, present, (req_start, req_end), h_vals)
            return sid, f"OK ({len(present)}d daily, {len(h_vals)}d hourly)"

    errors: list[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futs = {pool.submit(worker, st): st["id"] for st in stations}
        for fut in concurrent.futures.as_completed(futs):
            sid = futs[fut]
            try:
                _, msg = fut.result()
                print(f"  [{sid}] {msg}")
            except Exception as exc:
                errors.append(f"{sid}: {exc}")
                print(f"  [{sid}] FAILED: {exc}", file=sys.stderr)

    # Update metadata & persist raw dataset
    new_start = min(cur_start, req_start)
    new_end = max(cur_end, req_end)
    raw["date_range"] = {"start": new_start.isoformat(), "end": new_end.isoformat()}
    raw["collected_at"] = dt.datetime.now().astimezone().isoformat(timespec="seconds")
    RAW_PATH.write_text(json.dumps(raw, indent=2), encoding="utf-8")

    # Recompute anomaly flags, calibration multipliers, and dashboard artifacts
    out = calibrate.compute_dataset(raw)
    elapsed = time.time() - t0
    print(f"\nCompleted in {elapsed:.1f}s ({len(errors)} errors).")
    calibrate.print_summary(out)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Download & update Weather Underground PWS rainfall data.")
    parser.add_argument("--api-key", help="Weather Underground PWS API key (or set WU_API_KEY env/.env)")
    parser.add_argument("--backfill-hourly", action="store_true", help="Fetch hourly data for the entire date range")
    parser.add_argument("--full-season", action="store_true", help="Sync full Oct 1 -> today Water Year")
    parser.add_argument("--start", help="Custom start date YYYY-MM-DD")
    parser.add_argument("--end", help="Custom end date YYYY-MM-DD")
    parser.add_argument("--no-hourly", action="store_true", help="Skip hourly fetch on custom range")
    parser.add_argument("--recalibrate-only", action="store_true", help="Re-run calibration without network calls")
    args = parser.parse_args()

    api_key = load_api_key(args.api_key)
    if args.recalibrate_only:
        mode = "recalibrate"
    elif args.backfill_hourly:
        mode = "backfill_hourly"
    elif args.full_season:
        mode = "full_season"
    elif args.start and args.end:
        mode = "custom"
    else:
        mode = "incremental"

    update_all(
        api_key=api_key,
        mode=mode,
        start_str=args.start,
        end_str=args.end,
        include_hourly=not args.no_hourly,
    )


if __name__ == "__main__":
    main()
