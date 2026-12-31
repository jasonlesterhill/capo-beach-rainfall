#!/usr/bin/env python3
"""
Keyless NOAA NCEI (GHCN-Daily / CoCoRaHS) & NWS (api.weather.gov) rainfall fetcher.

Requires ZERO API keys and runs in ~1-2 seconds. Pulls official NOAA reference gauges
near Capistrano Beach, CA 92624 and merges them into data/raw_collected.json under
`noaa_stations`, then runs calibrate.py to regenerate all web dashboard datasets.

Stations tracked:
  - US1CAOR0111 : San Clemente 1.2 NW (CoCoRaHS 4" manual gauge, ~1.84 mi E)
  - US1CAOR0070 : San Juan Capistrano 0.9 W (CoCoRaHS 4" manual gauge, ~3.50 mi NNW)
  - US1CAOR0112 : Laguna Niguel 2.4 SSE (CoCoRaHS 4" manual gauge, ~3.62 mi NW)
  - KSNA        : John Wayne Airport ASOS (NOAA/FAA automated hourly gauge, ~19.9 mi NW)
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

import calibrate  # noqa: E402

RAW_PATH = ROOT / "data" / "raw_collected.json"

NOAA_STATIONS = [
    {
        "id": "US1CAOR0111",
        "cocorahs_id": "CA-OR-111",
        "short_id": "NOAA-SC1",
        "name": "NOAA San Clemente 1.2 NW",
        "city": "San Clemente, CA",
        "lat": 33.45868,
        "lon": -117.62630,
        "elev_ft": 318,
        "hardware": "NOAA CoCoRaHS 4\" Manual Cylinder (7–8 AM obs)",
        "network": "NOAA / CoCoRaHS Live",
        "url": "https://www.ncei.noaa.gov/cdo-web/datasets/GHCND/stations/GHCND:US1CAOR0111/detail",
        "color": "#0d9488",
        "obs_note": "Manual 4\" gauge read ~7–8 AM daily (live CoCoRaHS feed + NCEI archive; storm totals reflect 24h ending 7–8 AM).",
    },
    {
        "id": "US1CAOR0070",
        "cocorahs_id": "CA-OR-70",
        "short_id": "NOAA-SJC",
        "name": "NOAA San Juan Capistrano 0.9 W",
        "city": "San Juan Capistrano, CA",
        "lat": 33.50066,
        "lon": -117.66850,
        "elev_ft": 180,
        "hardware": "NOAA CoCoRaHS 4\" Manual Cylinder (7 AM obs)",
        "network": "NOAA / CoCoRaHS Live",
        "url": "https://www.ncei.noaa.gov/cdo-web/datasets/GHCND/stations/GHCND:US1CAOR0070/detail",
        "color": "#0369a1",
        "obs_note": "Most consistent nearby NOAA reference gauge (live CoCoRaHS feed + NCEI archive; 24h ending 7 AM daily).",
    },
    {
        "id": "US1CAOR0112",
        "cocorahs_id": "CA-OR-112",
        "short_id": "NOAA-LN",
        "name": "NOAA Laguna Niguel 2.4 SSE",
        "city": "Laguna Niguel, CA",
        "lat": 33.49372,
        "lon": -117.69324,
        "elev_ft": 390,
        "hardware": "NOAA CoCoRaHS 4\" Manual Cylinder (7 AM obs)",
        "network": "NOAA / CoCoRaHS Live",
        "url": "https://www.ncei.noaa.gov/cdo-web/datasets/GHCND/stations/GHCND:US1CAOR0112/detail",
        "color": "#4f46e5",
        "obs_note": "Manual 4\" gauge read ~7 AM daily (live CoCoRaHS feed + NCEI archive; coastal hills NW).",
    },
    {
        "id": "USW00093184",
        "short_id": "NOAA-KSNA",
        "name": "NOAA John Wayne Airport (KSNA)",
        "city": "Santa Ana, CA",
        "lat": 33.67980,
        "lon": -117.86740,
        "elev_ft": 56,
        "hardware": "NOAA/FAA ASOS Heated Tipping Bucket (Live 1h)",
        "network": "NOAA NWS / ASOS",
        "url": "https://forecast.weather.gov/data/obhistory/KSNA.html",
        "color": "#7c3aed",
        "nws_id": "KSNA",
        "obs_note": "Closest live automated NOAA hourly gauge (~20 mi NW; drier inland plain ~0.55x coastal total).",
    },
]


def http_get_json(url: str, timeout: int = 20) -> Any:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "CapoBeachRainfallTracker/1.0 (https://github.com/jasonlesterhill/capo-beach-rainfall)",
            "Accept": "application/geo+json, application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_ncei_daily(station_ids: list[str], start_str: str, end_str: str) -> dict[str, dict[str, float]]:
    params = urllib.parse.urlencode({
        "dataset": "daily-summaries",
        "stations": ",".join(station_ids),
        "startDate": start_str,
        "endDate": end_str,
        "dataTypes": "PRCP",
        "units": "standard",
        "format": "json",
    })
    url = f"https://www.ncei.noaa.gov/access/services/data/v1?{params}"
    rows = http_get_json(url, timeout=25)
    by_st: dict[str, dict[str, float]] = {sid: {} for sid in station_ids}
    for r in rows:
        sid = r.get("STATION")
        d = r.get("DATE")
        p = r.get("PRCP")
        if sid in by_st and d and p not in (None, ""):
            by_st[sid][d] = round(float(p), 3)
    return by_st


def fetch_cocorahs_live(start_str: str, end_str: str, id_map: dict[str, str]) -> dict[str, dict[str, float]]:
    """
    Fetch live zero-lag CoCoRaHS daily reports for Orange County (CA-OR) directly from
    data.cocorahs.org (bypasses NCEI's 2-3 day archive ingest lag; zero API key).
    id_map maps CoCoRaHS StationNumber (e.g. 'CA-OR-70') -> GHCND ID ('US1CAOR0070').
    """
    s_dt = dt.date.fromisoformat(start_str)
    e_dt = dt.date.fromisoformat(end_str)
    # Pull last 14 days live (or full range if <= 31 days) to stay fast and light
    live_start = max(s_dt, e_dt - dt.timedelta(days=20))
    params = urllib.parse.urlencode({
        "ReportType": "Daily",
        "dtf": "1",
        "Format": "CSV",
        "State": "CA",
        "County": "OR",
        "ReportDateType": "reportdate",
        "StartDate": live_start.strftime("%m/%d/%Y"),
        "EndDate": e_dt.strftime("%m/%d/%Y"),
        "TimesInGMT": "False",
    })
    url = f"https://data.cocorahs.org/export/exportreports.aspx?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "CapoBeachRainfallTracker/1.0"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        text = resp.read().decode("utf-8", errors="ignore")

    by_st: dict[str, dict[str, float]] = {ghcn: {} for ghcn in id_map.values()}
    reader = csv.DictReader(io.StringIO(text))
    for row in reader:
        st_num = (row.get("StationNumber") or "").strip()
        if st_num not in id_map:
            continue
        obs_date = (row.get("ObservationDate") or "").strip()
        raw_amt = (row.get("TotalPrecipAmt") or "").strip()
        if not obs_date or not raw_amt or raw_amt.upper() == "NA":
            continue
        if raw_amt.upper() == "T":
            val = 0.0
        else:
            try:
                val = round(float(raw_amt), 3)
            except ValueError:
                continue
        by_st[id_map[st_num]][obs_date] = val
    return by_st


def fetch_nws_live_hourly(nws_id: str) -> tuple[dict[str, dict[str, float]], dict[str, float]]:
    """
    Pull recent hourly precipitation from NWS api.weather.gov (last ~7 days, in mm -> inches).
    Converts UTC timestamps to America/Los_Angeles (PST UTC-8 in winter, PDT UTC-7 in summer).
    """
    url = f"https://api.weather.gov/stations/{nws_id}/observations?limit=200"
    data = http_get_json(url, timeout=20)
    hourly: dict[str, dict[str, float]] = {}

    for feat in data.get("features") or []:
        props = feat.get("properties") or {}
        ts_str = props.get("timestamp")
        p_obj = props.get("precipitationLastHour") or {}
        val_mm = p_obj.get("value")
        if not ts_str or val_mm is None:
            continue
        # Parse ISO UTC and shift to Pacific time (PST -8 for Nov-Feb, PDT -7 Apr-Oct; simple approximation)
        utc_dt = dt.datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
        offset_h = -7 if 4 <= utc_dt.month <= 10 else -8
        loc_dt = utc_dt + dt.timedelta(hours=offset_h)
        # Only take top-of-hour METAR reports (minute >= 45 or <= 5) to avoid double counting SPECI obs
        if 10 <= loc_dt.minute <= 44:
            continue
        # METAR at :53 reports precip during that hour
        day_str = loc_dt.strftime("%Y-%m-%d")
        hh = f"{loc_dt.hour:02d}"
        inches = round(float(val_mm) / 25.4, 3)
        if inches > 0:
            prev = hourly.get(day_str, {}).get(hh, 0.0)
            hourly.setdefault(day_str, {})[hh] = max(prev, inches)

    daily_from_hourly = {d: round(sum(hrs.values()), 3) for d, hrs in hourly.items()}
    return hourly, daily_from_hourly


def expand_dates(start_str: str, end_str: str) -> list[str]:
    cur = dt.date.fromisoformat(start_str)
    end = dt.date.fromisoformat(end_str)
    out = []
    while cur <= end:
        out.append(cur.isoformat())
        cur += dt.timedelta(days=1)
    return out


HIST_STATION = {
    "id": "US1CAOR0070",
    "short_id": "NOAA-SJC",
    "name": "NOAA San Juan Capistrano 0.9 W",
    "distance_mi": 3.49,
    "start_wy": 2019,  # Water Year 2018-19 (starts 2018-10-01)
}


def wy_day_index(d: dt.date) -> int:
    """Return 0-based Water Year day index (Oct 1 = 0, Dec 31 = 91, Sep 30 = 364/365)."""
    wy_start = dt.date(d.year if d.month >= 10 else d.year - 1, 10, 1)
    idx = (d - wy_start).days
    # Fold leap day (Feb 29, idx 151) cleanly onto 365-day calendar [0..364]
    if idx >= 365:
        idx = 364
    return idx


def fetch_historical_water_years(current_live_days: dict[str, float]) -> dict[str, Any]:
    """
    Pull full daily precipitation totals for US1CAOR0070 from 2018-10-01 through today
    (9 Water Years: 2018-19 through 2026-27) from NOAA NCEI, merged with today's live
    CoCoRaHS reports for the active Water Year.
    """
    today = dt.date.today()
    cur_wy = today.year + 1 if today.month >= 10 else today.year
    start_str = f"{HIST_STATION['start_wy'] - 1}-10-01"
    end_str = today.isoformat()

    print(f"Fetching multi-year daily history ({start_str} -> {end_str}) for {HIST_STATION['id']}...")
    ncei = fetch_ncei_daily([HIST_STATION["id"]], start_str, end_str).get(HIST_STATION["id"], {})

    # Merge live CoCoRaHS days for current WY
    merged = dict(ncei)
    for d_str, val in current_live_days.items():
        merged[d_str] = val

    # Bucket into Water Years with sparse daily rain arrays: {wy_day_idx: inches}
    years_map: dict[int, dict[str, Any]] = {}
    for d_str, val in sorted(merged.items()):
        d = dt.date.fromisoformat(d_str)
        wy = d.year + 1 if d.month >= 10 else d.year
        if wy < HIST_STATION["start_wy"]:
            continue
        rec = years_map.setdefault(wy, {
            "wy": wy,
            "label": f"{wy - 1}–{str(wy)[2:]}",
            "is_current": wy == cur_wy,
            "obs_days": 0,
            "daily_rain": {},
            "max_day_idx": 0,
        })
        idx = wy_day_index(d)
        rec["obs_days"] += 1
        if idx > rec["max_day_idx"]:
            rec["max_day_idx"] = idx
        if val > 0:
            rec["daily_rain"][str(idx)] = round(val, 3)

    # Compute full-year totals and season-to-date (thru current WY day index) totals
    cur_day_idx = wy_day_index(today)
    years_list = []
    for wy in sorted(years_map.keys()):
        rec = years_map[wy]
        full_tot = round(sum(rec["daily_rain"].values()), 2)
        ytd_tot = round(sum(v for k, v in rec["daily_rain"].items() if int(k) <= cur_day_idx), 2)
        rec["full_total"] = full_tot
        rec["ytd_total"] = ytd_tot
        years_list.append(rec)

    # Compute daily cumulative average, min, max across completed historical Water Years
    hist_years = [y for y in years_list if not y["is_current"] and y["obs_days"] >= 250]
    avg_cum = []
    min_cum = []
    max_cum = []
    if hist_years:
        # Build 365-day cumulative curve for each historical year
        curves = []
        for y in hist_years:
            run = 0.0
            curve = []
            for idx in range(365):
                run += y["daily_rain"].get(str(idx), 0.0)
                curve.append(round(run, 3))
            curves.append(curve)
        for idx in range(365):
            vals = [c[idx] for c in curves]
            avg_cum.append(round(sum(vals) / len(vals), 3))
            min_cum.append(round(min(vals), 3))
            max_cum.append(round(max(vals), 3))

    return {
        "station": HIST_STATION,
        "current_wy": cur_wy,
        "current_day_idx": cur_day_idx,
        "current_date": end_str,
        "historical_year_count": len(hist_years),
        "avg_ytd": round(avg_cum[cur_day_idx], 2) if avg_cum else 0.0,
        "avg_full": round(avg_cum[-1], 2) if avg_cum else 0.0,
        "years": years_list,
        "daily_avg_cum": avg_cum,
        "daily_min_cum": min_cum,
        "daily_max_cum": max_cum,
    }


def update_noaa() -> dict[str, Any]:
    raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    start_str = raw["date_range"]["start"]
    today_str = dt.date.today().isoformat()
    end_str = max(raw["date_range"]["end"], today_str)
    all_dates = expand_dates(start_str, end_str)

    sids = [s["id"] for s in NOAA_STATIONS]
    print(f"Fetching NOAA NCEI daily summaries ({start_str} -> {end_str}) for {', '.join(sids)}...")
    ncei_daily = fetch_ncei_daily(sids, start_str, end_str)

    # Overlay zero-lag live CoCoRaHS reports (fills NCEI's 2-3 day archive delay!)
    coco_map = {s["cocorahs_id"]: s["id"] for s in NOAA_STATIONS if s.get("cocorahs_id")}
    coco_live: dict[str, dict[str, float]] = {}
    if coco_map:
        try:
            print(f"Fetching live zero-lag CoCoRaHS reports ({', '.join(coco_map.keys())})...")
            coco_live = fetch_cocorahs_live(start_str, end_str, coco_map)
        except Exception as exc:
            print(f"  CoCoRaHS live warning: {exc}", file=sys.stderr)

    existing_noaa = {s["id"]: s for s in raw.get("noaa_stations", [])}
    out_noaa = []

    for cfg in NOAA_STATIONS:
        sid = cfg["id"]
        prev = existing_noaa.get(sid, {})
        daily_obs = dict(ncei_daily.get(sid, {}))
        # Merge live CoCoRaHS values on top of NCEI archive
        for d_str, val in coco_live.get(sid, {}).items():
            if start_str <= d_str <= end_str:
                daily_obs[d_str] = val
        hourly_obs = dict(prev.get("hourly", {}))

        # Supplement KSNA with live NWS hourly observations for recent days (fills NCEI 2-day lag!)
        if cfg.get("nws_id"):
            try:
                live_h, live_d = fetch_nws_live_hourly(cfg["nws_id"])
                for d_str, hmap in live_h.items():
                    if start_str <= d_str <= end_str:
                        hourly_obs[d_str] = hmap
                for d_str, val in live_d.items():
                    if start_str <= d_str <= end_str and d_str not in daily_obs:
                        daily_obs[d_str] = val
                print(f"  [{sid} / {cfg['nws_id']}] NWS live hourly fetched ({len(live_h)} recent days)")
            except Exception as exc:
                print(f"  [{sid}] NWS live warning: {exc}", file=sys.stderr)

        rain_days = {d: v for d, v in sorted(daily_obs.items()) if v > 0}
        missing_dates = [d for d in all_dates if d not in daily_obs]

        out_noaa.append({
            "id": sid,
            "short_id": cfg["short_id"],
            "name": cfg["name"],
            "city": cfg["city"],
            "lat": cfg["lat"],
            "lon": cfg["lon"],
            "elev_ft": cfg["elev_ft"],
            "hardware": cfg["hardware"],
            "network": cfg["network"],
            "status": "NOAA Active",
            "url": cfg["url"],
            "color": cfg["color"],
            "notes": cfg["obs_note"],
            "rain_days": rain_days,
            "missing_dates": missing_dates,
            "hourly": dict(sorted(hourly_obs.items())),
        })
        tot = sum(rain_days.values())
        latest = max(daily_obs.keys()) if daily_obs else "none"
        print(f"  [{sid}] {len(daily_obs)}/{len(all_dates)} days (thru {latest}) | total={tot:.2f} in")

    raw["noaa_stations"] = out_noaa
    raw["date_range"]["end"] = end_str
    raw["noaa_updated_at"] = dt.datetime.now().astimezone().isoformat(timespec="seconds")

    # Fetch 9-year daily Water Year history for historical pace comparison
    sjc_live = next((s["rain_days"] for s in out_noaa if s["id"] == HIST_STATION["id"]), {})
    try:
        raw["historical_wy"] = fetch_historical_water_years(sjc_live)
        hwy = raw["historical_wy"]
        print(
            f"  [Historical WY] {len(hwy['years'])} Water Years loaded | "
            f"YTD avg={hwy['avg_ytd']:.2f} in | Full-yr avg={hwy['avg_full']:.2f} in"
        )
    except Exception as exc:
        print(f"  [Historical WY] Warning: {exc}", file=sys.stderr)

    RAW_PATH.write_text(json.dumps(raw, indent=2), encoding="utf-8")

    out = calibrate.compute_dataset(raw)
    return out


def main() -> None:
    out = update_noaa()
    calibrate.print_summary(out)


if __name__ == "__main__":
    main()
