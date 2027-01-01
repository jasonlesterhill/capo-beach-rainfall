#!/usr/bin/env python3
"""
Calibration, anomaly detection, and spatial weighting engine for the
Capistrano Beach / Dana Point (92624) rainfall tracker.

Reads data/raw_collected.json, computes:
  - Haversine distance & compass bearing from home
  - Inverse-distance spatial weights (IDW)
  - Objective anomaly diagnostics:
      * Dry-day false rain count & volume
      * Midnight-reset / rolling-24h rollover carry-over artifacts
      * Coverage completeness
      * Temporal regime drift (early-season vs late-season ratio shift)
      * Pairwise correlation (R^2) against consensus
  - Robust chronic bias factor & calibration multiplier for every station
  - Clean daily & hourly datasets for the web app (data/rainfall_data.json & .js)
  - Summary CSV (data/daily_totals.csv)
"""

from __future__ import annotations

import csv
import datetime as dt
import json
import math
import statistics
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_PATH = DATA_DIR / "raw_collected.json"
OUT_JSON = DATA_DIR / "rainfall_data.json"
OUT_JS = DATA_DIR / "rainfall_data.js"
OUT_CSV = DATA_DIR / "daily_totals.csv"

# Distinct colorblind-friendly palette for the 10 stations
STATION_COLORS = [
    "#0ea5e9",  # KCASANCL8 - sky
    "#10b981",  # KCACAPIS62 - emerald
    "#ef4444",  # KCASANCL234 - red (anomalous)
    "#6366f1",  # KCASANCL97 - indigo
    "#14b8a6",  # KCACAPIS66 - teal
    "#f59e0b",  # KCADANAP75 - amber
    "#8b5cf6",  # KCADANAP62 - violet
    "#ec4899",  # KCASANCL214 - pink
    "#f97316",  # KCASANCL296 - orange (anomalous)
    "#64748b",  # KCASANCL81 - slate (incomplete/anomalous)
]


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 3958.7613
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def compass_bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> str:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    deg = (math.degrees(math.atan2(y, x)) + 360) % 360
    dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
            "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    return dirs[int((deg + 11.25) // 22.5) % 16]


def expand_date_range(start_str: str, end_str: str) -> list[str]:
    start = dt.date.fromisoformat(start_str)
    end = dt.date.fromisoformat(end_str)
    days = []
    cur = start
    while cur <= end:
        days.append(cur.isoformat())
        cur += dt.timedelta(days=1)
    return days


def expand_missing_dates(missing_spec: list[str], all_dates: list[str]) -> set[str]:
    missing: set[str] = set()
    for item in missing_spec:
        if item.endswith("-ALL"):
            prefix = item[:-4]  # YYYY-MM
            for d in all_dates:
                if d.startswith(prefix):
                    missing.add(d)
        else:
            missing.add(item)
    return missing


def pearson_r2(xs: list[float], ys: list[float]) -> float:
    if len(xs) < 3:
        return 0.0
    mx = sum(xs) / len(xs)
    my = sum(ys) / len(ys)
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx == 0 or dy == 0:
        return 0.0
    r = num / (dx * dy)
    return max(0.0, min(1.0, r * r))


def compute_dataset(raw: dict[str, Any]) -> dict[str, Any]:
    home = raw["home"]
    all_dates = expand_date_range(raw["date_range"]["start"], raw["date_range"]["end"])
    n_days = len(all_dates)

    # 1. Enrich stations with distance, bearing, full daily map (None = missing, float = inches)
    stations = []
    for idx, st in enumerate(raw["stations"]):
        dist = haversine_miles(home["lat"], home["lon"], st["lat"], st["lon"])
        bearing = compass_bearing(home["lat"], home["lon"], st["lat"], st["lon"])
        missing_set = expand_missing_dates(st.get("missing_dates", []), all_dates)
        rain_days = st.get("rain_days", {})

        daily: dict[str, float | None] = {}
        for d in all_dates:
            if d in missing_set:
                daily[d] = None
            else:
                daily[d] = round(float(rain_days.get(d, 0.0)), 3)

        present_days = sum(1 for v in daily.values() if v is not None)
        coverage = present_days / n_days if n_days else 0.0

        # Smooth IDW base spatial weight: 1 / (d + 0.25)^1.5
        spatial_weight = 1.0 / ((dist + 0.25) ** 1.5)

        stations.append({
            **st,
            "source": "WU",
            "short_id": st["id"],
            "color": STATION_COLORS[idx % len(STATION_COLORS)],
            "distance_mi": round(dist, 2),
            "bearing": bearing,
            "url": f"https://www.wunderground.com/dashboard/pws/{st['id']}",
            "spatial_weight_raw": round(spatial_weight, 4),
            "coverage_pct": round(coverage * 100, 1),
            "present_days": present_days,
            "total_days": n_days,
            "daily_map": daily,
        })

    # Sort strictly by distance from home
    stations.sort(key=lambda s: s["distance_mi"])
    for rank, st in enumerate(stations, start=1):
        st["rank"] = rank

    # 2. Pass 1: Cross-station daily median (initial consensus across stations with >= 80% coverage)
    full_cov_stations = [s for s in stations if s["coverage_pct"] >= 80.0]
    rough_consensus: dict[str, float] = {}
    for d in all_dates:
        vals = [s["daily_map"][d] for s in full_cov_stations if s["daily_map"][d] is not None]
        rough_consensus[d] = statistics.median(vals) if vals else 0.0

    # Identify significant consensus rain days (>= 0.05 in) and dry days (<= 0.005 in)
    sig_rain_days = [d for d in all_dates if rough_consensus[d] >= 0.05]
    dry_days = [d for d in all_dates if rough_consensus[d] <= 0.005]

    # 3. Compute objective anomaly diagnostics for each station
    for st in stations:
        daily = st["daily_map"]

        # (a) False dry-day rain events (station >= 0.02 in when consensus is 0.00)
        false_rain_dates = []
        false_rain_total = 0.0
        for d in dry_days:
            v = daily[d]
            if v is not None and v >= 0.02:
                false_rain_dates.append({"date": d, "inches": round(v, 2)})
                false_rain_total += v

        # (a2) Scrub isolated 1-day maintenance/hose wash spikes (e.g., 5.12" on a sunny day when
        #      all neighbors read 0.00") on otherwise clean stations (<= 2 dry-day spikes across full year)
        scrubbed_spikes = []
        if len(false_rain_dates) <= 2:
            for sp in false_rain_dates:
                if sp["inches"] >= 0.25:
                    scrubbed_spikes.append(sp)
                    daily[sp["date"]] = 0.0  # replace isolated garden-hose spike with dry-day 0.00

        # (b) Rollover / carry-over artifact check: days after a big rain day (>= 0.15 in)
        # where consensus is dry/trace (<= 0.04 in) OR drops by >75%, yet station reads
        # >= 0.15 in and >= 3.5x consensus (classic rolling-24h / missed midnight-reset bug)
        rollover_dates = []
        for i in range(1, len(all_dates)):
            d_prev, d_cur = all_dates[i - 1], all_dates[i]
            v_cur = daily[d_cur]
            c_prev, c_cur = rough_consensus[d_prev], rough_consensus[d_cur]
            if v_cur is not None and c_prev >= 0.15 and v_cur >= 0.15:
                if (c_cur <= 0.04) or (c_cur < 0.25 * c_prev and v_cur >= 3.5 * c_cur):
                    rollover_dates.append({"date": d_cur, "inches": round(v_cur, 2), "consensus": round(c_cur, 2)})

        # (c) Correlation (R^2) on all days present (after isolated hose-spike scrub)
        xs, ys = [], []
        for d in all_dates:
            v = daily[d]
            if v is not None:
                xs.append(rough_consensus[d])
                ys.append(v)
        r2 = pearson_r2(xs, ys)

        # (d) Temporal stability / regime drift: compare ratio on earlier 2026 storms vs Dec 21–31
        present_rain_days = [d for d in sig_rain_days if daily[d] is not None]
        early_days = [d for d in present_rain_days if d < "2026-12-15"]
        late_days = [d for d in present_rain_days if d >= "2026-12-15"]

        early_ratio = None
        late_ratio = None
        drift_pct = 0.0
        if early_days and late_days:
            e_sum_c = sum(rough_consensus[d] for d in early_days)
            e_sum_s = sum(daily[d] for d in early_days)  # type: ignore
            l_sum_c = sum(rough_consensus[d] for d in late_days)
            l_sum_s = sum(daily[d] for d in late_days)  # type: ignore
            if e_sum_c > 0 and l_sum_c > 0:
                early_ratio = e_sum_s / e_sum_c
                late_ratio = l_sum_s / l_sum_c
                if early_ratio > 0:
                    drift_pct = abs(late_ratio - early_ratio) / early_ratio * 100.0

        # Classify chronic anomalies (exclude from default weighted average)
        unscrubbed_false = [sp for sp in false_rain_dates if sp not in scrubbed_spikes]
        unscrubbed_false_tot = sum(sp["inches"] for sp in unscrubbed_false)
        anomaly_reasons = []
        if st["coverage_pct"] < 80.0:
            anomaly_reasons.append(f"Incomplete record ({st['present_days']}/{st['total_days']} days)")
        if len(unscrubbed_false) >= 3 or unscrubbed_false_tot >= 0.30:
            anomaly_reasons.append(
                f"{len(unscrubbed_false)} false dry-day spikes (+{unscrubbed_false_tot:.2f} in)"
            )
        if len(rollover_dates) >= 2:
            anomaly_reasons.append(
                f"Rolling-24h / reset carry-over bug ({len(rollover_dates)} double-counted days)"
            )
        if drift_pct >= 55.0 and early_ratio is not None and late_ratio is not None:
            anomaly_reasons.append(
                f"Abrupt gauge drift ({early_ratio:.2f}x earlier -> {late_ratio:.2f}x late Dec)"
            )
        if r2 < 0.80 and len(present_rain_days) >= 6:
            anomaly_reasons.append(f"Low storm correlation (R² = {r2:.2f})")

        is_anomalous = len(anomaly_reasons) > 0

        if scrubbed_spikes:
            sp_txt = ", ".join(f"{s['date']} ({s['inches']:.2f}\")" for s in scrubbed_spikes)
            if "Scrubbed isolated dry-day spike" not in st.get("notes", ""):
                st["notes"] = st.get("notes", "") + f" Scrubbed isolated dry-day spike: {sp_txt}."

        st["diagnostics"] = {
            "r2": round(r2, 3),
            "false_rain_dates": false_rain_dates,
            "false_rain_total": round(false_rain_total, 2),
            "scrubbed_spikes": scrubbed_spikes,
            "rollover_dates": rollover_dates,
            "early_ratio": round(early_ratio, 3) if early_ratio is not None else None,
            "late_ratio": round(late_ratio, 3) if late_ratio is not None else None,
            "drift_pct": round(drift_pct, 1),
            "is_anomalous": is_anomalous,
            "anomaly_reasons": anomaly_reasons,
        }

    # 4. Pass 2: Build clean reference anchor from non-anomalous, non-extreme stations
    non_anomalous = [s for s in stations if not s["diagnostics"]["is_anomalous"]]
    prelim_totals = {
        s["id"]: sum(s["daily_map"][d] or 0.0 for d in sig_rain_days)
        for s in non_anomalous
    }
    med_total = statistics.median(prelim_totals.values()) if prelim_totals else 1.0

    # Anchor consensus = stations within +/- 20% of the clean median (excludes chronic
    # over/under-reporters like KCADANAP75 (+45%) and KCACAPIS66 (-29%) from biasing the anchor)
    anchor_stations = [
        s for s in non_anomalous
        if 0.80 * med_total <= prelim_totals[s["id"]] <= 1.20 * med_total
    ]
    if not anchor_stations:
        anchor_stations = non_anomalous

    # Use trimmed median of clean anchors as the daily benchmark
    anchor_consensus: dict[str, float] = {}
    for d in all_dates:
        vals = [s["daily_map"][d] for s in anchor_stations if s["daily_map"][d] is not None]
        anchor_consensus[d] = statistics.median(vals) if vals else 0.0

    # 5. Compute chronic bias ratio & best-guess calibration multiplier for EVERY station
    for st in stations:
        daily = st["daily_map"]
        # Evaluate on meaningful storm days (>= 0.10 in anchor) where station is present
        eval_days = [d for d in all_dates if anchor_consensus[d] >= 0.10 and daily[d] is not None]
        if eval_days:
            # Storm-volume weighted ratio (sum_station / sum_anchor) is physically faithful to total rainfall,
            # blended gently (85/15) with median storm-day ratio to dampen single-day convective outliers
            sum_st = sum(daily[d] for d in eval_days)  # type: ignore
            sum_anc = sum(anchor_consensus[d] for d in eval_days)
            total_ratio = sum_st / sum_anc if sum_anc > 0 else 1.0

            day_ratios = [daily[d] / anchor_consensus[d] for d in eval_days if daily[d] is not None]  # type: ignore
            med_ratio = statistics.median(day_ratios) if day_ratios else total_ratio

            est_bias_ratio = 0.85 * total_ratio + 0.15 * med_ratio
        else:
            est_bias_ratio = 1.0

        # Best-guess multiplicative correction factor = 1 / est_bias_ratio
        # Clamped to [0.50, 2.50]; within +/-6% of 1.00 snaps to 1.00 (within natural microclimate spread)
        if st["diagnostics"]["is_anomalous"] and st["diagnostics"]["rollover_dates"]:
            recommended_mult = 1.0
            bias_label = "Faulty (Rollover Bug)"
            bias_category = "anomalous"
        elif st["diagnostics"]["is_anomalous"] and st["diagnostics"]["drift_pct"] >= 55.0:
            recommended_mult = 1.0
            bias_label = "Faulty (Sensor Drift)"
            bias_category = "anomalous"
        else:
            raw_mult = 1.0 / est_bias_ratio if est_bias_ratio > 0.15 else 1.0
            raw_mult = max(0.50, min(2.50, raw_mult))
            bias_pct = (est_bias_ratio - 1.0) * 100.0
            if abs(bias_pct) <= 6.0:
                recommended_mult = 1.0
                bias_label = "Well-Calibrated"
                bias_category = "clean"
            elif bias_pct > 18.0:
                recommended_mult = round(raw_mult, 2)
                bias_label = f"Chronic Over (+{bias_pct:.0f}%)"
                bias_category = "over"
            elif bias_pct < -18.0:
                recommended_mult = round(raw_mult, 2)
                bias_label = f"Chronic Under ({bias_pct:.0f}%)"
                bias_category = "under"
            elif bias_pct > 6.0:
                recommended_mult = round(raw_mult, 2)
                bias_label = f"Slight High (+{bias_pct:.0f}%)"
                bias_category = "slight_high"
            else:
                recommended_mult = round(raw_mult, 2)
                bias_label = f"Slight Low ({bias_pct:.0f}%)"
                bias_category = "slight_low"

            if st["diagnostics"]["is_anomalous"]:
                bias_category = "anomalous"
                bias_label = f"Incomplete / Low ({bias_pct:+.0f}%)"

        # Default toggle state: include all 7 non-anomalous stations (bias correction brings
        # chronic over/under stations cleanly into alignment, while anomalous 3 are auto-excluded!)
        default_included = not st["diagnostics"]["is_anomalous"]
        is_anchor = st["id"] in {a["id"] for a in anchor_stations}

        st["calibration"] = {
            "is_anchor": is_anchor,
            "est_bias_ratio": round(est_bias_ratio, 3),
            "bias_pct": round((est_bias_ratio - 1.0) * 100.0, 1),
            "correction_multiplier": round(recommended_mult, 2),
            "bias_label": bias_label,
            "bias_category": bias_category,
            "default_included": default_included,
            "season_raw_total": round(sum(v for v in daily.values() if v is not None), 2),
            "season_corrected_total": round(
                sum(v * recommended_mult for v in daily.values() if v is not None), 2
            ),
        }

    # 5b. Process NOAA / NWS reference stations (kept separate from local WU IDW weights,
    #     compared storm-by-storm against the clean WU anchor consensus)
    # Identify contiguous storm windows (anchor consensus >= 0.02 in, buffered +1 day for 7 AM CoCoRaHS reads)
    storm_windows: list[list[str]] = []
    cur_win: list[str] = []
    for i, d in enumerate(all_dates):
        if anchor_consensus[d] >= 0.02:
            cur_win.append(d)
        else:
            if cur_win:
                # Include +1 trailing day for 7 AM manual CoCoRaHS attribution
                cur_win.append(d)
                storm_windows.append(cur_win)
                cur_win = []
    if cur_win:
        storm_windows.append(cur_win)

    noaa_out_list = []
    for st in raw.get("noaa_stations", []):
        dist = haversine_miles(home["lat"], home["lon"], st["lat"], st["lon"])
        bearing = compass_bearing(home["lat"], home["lon"], st["lat"], st["lon"])
        missing_set = expand_missing_dates(st.get("missing_dates", []), all_dates)
        rain_days = st.get("rain_days", {})

        daily_n: dict[str, float | None] = {}
        for d in all_dates:
            if d in missing_set:
                daily_n[d] = None
            else:
                daily_n[d] = round(float(rain_days.get(d, 0.0)), 3)

        present_days = sum(1 for v in daily_n.values() if v is not None)
        coverage = present_days / n_days if n_days else 0.0
        latest_date = max((d for d, v in daily_n.items() if v is not None), default=None)

        # Storm-level R^2 and ratio vs WU anchor consensus
        s_xs, s_ys = [], []
        for win in storm_windows:
            present_vals = [daily_n[d] for d in win if daily_n[d] is not None]
            if len(present_vals) >= max(1, len(win) - 1):
                wu_sum = sum(anchor_consensus[d] for d in win)
                noaa_sum = sum(present_vals)
                if wu_sum >= 0.10:
                    s_xs.append(wu_sum)
                    s_ys.append(noaa_sum)

        storm_r2 = pearson_r2(s_xs, s_ys) if len(s_xs) >= 3 else 0.0
        ratio_vs_wu = (sum(s_ys) / sum(s_xs)) if sum(s_xs) > 0 else 1.0
        bias_pct = (ratio_vs_wu - 1.0) * 100.0
        raw_total = round(sum(v for v in daily_n.values() if v is not None), 2)

        noaa_out_list.append({
            **st,
            "source": "NOAA",
            "is_reference": True,
            "distance_mi": round(dist, 2),
            "bearing": bearing,
            "spatial_weight_raw": 0.0,
            "coverage_pct": round(coverage * 100, 1),
            "present_days": present_days,
            "total_days": n_days,
            "latest_date": latest_date,
            "daily_map": daily_n,
            "diagnostics": {
                "r2": round(storm_r2, 3),
                "storms_matched": len(s_xs),
                "false_rain_dates": [],
                "false_rain_total": 0.0,
                "rollover_dates": [],
                "early_ratio": None,
                "late_ratio": None,
                "drift_pct": 0.0,
                "is_anomalous": False,
                "anomaly_reasons": [],
            },
            "calibration": {
                "is_anchor": False,
                "est_bias_ratio": round(ratio_vs_wu, 3),
                "bias_pct": round(bias_pct, 1),
                "correction_multiplier": 1.0,
                "bias_label": f"NOAA Ref ({bias_pct:+.0f}% vs WU)",
                "bias_category": "noaa",
                "default_included": st["id"] == "US1CAOR0070",
                "season_raw_total": raw_total,
                "season_corrected_total": raw_total,
            },
        })

    noaa_out_list.sort(key=lambda s: s["distance_mi"])
    for idx, st in enumerate(noaa_out_list, start=1):
        st["rank"] = len(stations) + idx

    all_stations_combined = stations + noaa_out_list

    # 6. Build compact output structure for web app
    hourly_dates = sorted({
        d for st in all_stations_combined for d in st.get("hourly", {}).keys()
    })

    # Clean daily records list
    daily_rows = []
    for d in all_dates:
        row_vals = {st["id"]: st["daily_map"][d] for st in all_stations_combined}
        has_hourly = d in hourly_dates
        daily_rows.append({
            "date": d,
            "has_hourly": has_hourly,
            "values": row_vals,
        })

    # Build hourly records for every date that has hourly data (24h per date, up to latest hour on final date)
    hourly_rows = []
    for d in hourly_dates:
        if d == raw["date_range"]["end"]:
            max_h = max(
                (int(hh) for st in all_stations_combined for hh in st.get("hourly", {}).get(d, {}).keys()),
                default=12,
            )
        else:
            max_h = 23
        for h in range(max_h + 1):
            hh = f"{h:02d}"
            ts = f"{d}T{hh}:00:00"
            vals: dict[str, float | None] = {}
            for st in all_stations_combined:
                st_h = st.get("hourly", {}).get(d)
                if st_h is None:
                    vals[st["id"]] = None
                else:
                    vals[st["id"]] = round(float(st_h.get(hh, 0.0)), 3)
            hourly_rows.append({
                "ts": ts,
                "date": d,
                "hour": h,
                "values": vals,
            })

    # Strip internal daily_map before JSON serialization
    stations_out = []
    for st in all_stations_combined:
        s_copy = {k: v for k, v in st.items() if k not in ("daily_map", "rain_days", "hourly", "subhourly_15m", "subhourly_last_slot")}
        stations_out.append(s_copy)

    # Build 15-minute sub-hourly records strictly for data < 5 days old (end_date - 4 days .. end_date)
    end_dt = dt.date.fromisoformat(raw["date_range"]["end"])
    sub_cutoff = (end_dt - dt.timedelta(days=4)).isoformat()
    subhourly_dates = sorted({
        d
        for st in all_stations_combined
        for d in st.get("subhourly_15m", {}).keys()
        if d >= sub_cutoff
    })
    subhourly_rows = []
    sub_last_slot_by_st: dict[str, str] = {}
    for st in all_stations_combined:
        if st.get("subhourly_last_slot"):
            sub_last_slot_by_st[st["id"]] = st["subhourly_last_slot"]

    for d in subhourly_dates:
        if d == raw["date_range"]["end"]:
            max_slot_min = 0
            for st in all_stations_combined:
                dmap = st.get("subhourly_15m", {}).get(d, {})
                for hhmm in dmap.keys():
                    hh, mm = hhmm.split(":")
                    max_slot_min = max(max_slot_min, int(hh) * 60 + int(mm))
                last_s = sub_last_slot_by_st.get(st["id"], "")
                if last_s.startswith(d + "T"):
                    hh, mm = last_s[11:16].split(":")
                    max_slot_min = max(max_slot_min, int(hh) * 60 + int(mm))
            max_idx = max_slot_min // 15
        else:
            max_idx = 95
        for idx in range(max_idx + 1):
            tot_m = idx * 15
            hh, mm = divmod(tot_m, 60)
            hhmm = f"{hh:02d}:{mm:02d}"
            ts = f"{d}T{hhmm}:00"
            vals: dict[str, float | None] = {}
            for st in all_stations_combined:
                dmap = st.get("subhourly_15m", {}).get(d)
                if dmap is None:
                    vals[st["id"]] = None
                else:
                    last_s = sub_last_slot_by_st.get(st["id"])
                    if d == raw["date_range"]["end"] and last_s and ts > last_s:
                        vals[st["id"]] = None
                    else:
                        vals[st["id"]] = round(float(dmap.get(hhmm, 0.0)), 3)
            subhourly_rows.append({
                "ts": ts,
                "date": d,
                "values": vals,
            })

    # Compute default weighted daily series for CSV export (WU stations only)
    default_ids = [s["id"] for s in stations if s["calibration"]["default_included"]]
    weights = {s["id"]: s["spatial_weight_raw"] for s in stations}
    mults = {s["id"]: s["calibration"]["correction_multiplier"] for s in stations}

    output = {
        "home": home,
        "collected_at": raw["collected_at"],
        "noaa_updated_at": raw.get("noaa_updated_at"),
        "date_range": raw["date_range"],
        "hourly_dates": hourly_dates,
        "subhourly_interval_min": 15,
        "subhourly_dates": subhourly_dates,
        "anchor_station_ids": [a["id"] for a in anchor_stations],
        "idw_params": {"power": 1.5, "smoothing_mi": 0.25},
        "stations": stations_out,
        "daily": daily_rows,
        "hourly": hourly_rows,
        "subhourly": subhourly_rows,
        "historical_wy": raw.get("historical_wy"),
    }

    # Write JSON & JS bundle (so file:// works with zero CORS issues)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(output, indent=2), encoding="utf-8")
    OUT_JS.write_text(
        "window.RAINFALL_DATA = " + json.dumps(output, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )

    # Write CSV of daily totals
    with OUT_CSV.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        header = ["date", "has_hourly", "house_est_corrected_in", "house_est_raw_in"] + [
            s["id"] for s in stations_out
        ]
        writer.writerow(header)
        for row in daily_rows:
            raw_num = raw_den = corr_num = corr_den = 0.0
            for sid in default_ids:
                v = row["values"].get(sid)
                if v is not None:
                    w = weights[sid]
                    raw_num += w * v
                    raw_den += w
                    corr_num += w * v * mults[sid]
                    corr_den += w
            raw_est = round(raw_num / raw_den, 3) if raw_den > 0 else ""
            corr_est = round(corr_num / corr_den, 3) if corr_den > 0 else ""
            writer.writerow(
                [row["date"], row["has_hourly"], corr_est, raw_est]
                + ["" if row["values"][s["id"]] is None else row["values"][s["id"]] for s in stations_out]
            )

    return output


def print_summary(out: dict[str, Any]) -> None:
    print(f"Home: {out['home']['address']} ({out['home']['lat']}, {out['home']['lon']})")
    print(f"Period: {out['date_range']['start']} to {out['date_range']['end']} | Hourly dates: {', '.join(out['hourly_dates'])}")
    print(f"Anchor stations: {', '.join(out['anchor_station_ids'])}\n")
    print(f"{'#':<3} {'ID':<12} {'Dist':>6} {'Dir':<4} {'Cov%':>5} {'R2':>5} {'Bias%':>7} {'Mult':>5} {'Raw':>6} {'Corr':>6} {'Def':<4} {'Status'}")
    print("-" * 105)
    for s in out["stations"]:
        d = s["diagnostics"]
        c = s["calibration"]
        flag = "YES" if c["default_included"] else "NO"
        print(
            f"{s['rank']:<3} {s['id']:<12} {s['distance_mi']:>5.2f}m {s['bearing']:<4} "
            f"{s['coverage_pct']:>5.1f} {d['r2']:>5.3f} {c['bias_pct']:>+6.1f}% "
            f"{c['correction_multiplier']:>5.2f} {c['season_raw_total']:>6.2f} "
            f"{c['season_corrected_total']:>6.2f} {flag:<4} {c['bias_label']}"
        )
        if d["anomaly_reasons"]:
            print(f"    -> Excluded reasons: {'; '.join(d['anomaly_reasons'])}")


def main() -> None:
    raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    out = compute_dataset(raw)
    print_summary(out)
    print(f"\nWrote:\n  {OUT_JSON}\n  {OUT_JS}\n  {OUT_CSV}")


if __name__ == "__main__":
    main()
