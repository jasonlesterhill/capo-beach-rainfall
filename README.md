# Capistrano Beach Rainfall Tracker (92624)

Interactive Weather Underground PWS rainfall tracker for the **10 closest active stations** in **Capistrano Beach / Dana Point, CA 92624** (`33.451°N, 117.657°W`).

**Live Cloud Dashboard:** https://jasonlesterhill.github.io/capo-beach-rainfall/

## Features

- **10 Closest Stations Toggle Bar**: Ranked by distance with direct links to each Weather Underground dashboard, live IDW weights, and quick presets.
- **Zoomable Hourly & Daily Rainfall Graph**: Scroll to zoom, click-and-drag to select any time window for exact period totals (down to the hour on storm days), Shift+drag or scrub the overview minimap to pan, and switch between Combined, Cumulative, and House Only views.
- **Automatic Anomaly Exclusion & Chronic Bias Correction**: Automatically flags and excludes faulty gauges (dry-day spikes, rolling-24h reset bugs, abrupt drift, incomplete history) and calibrates stations that chronically over- or under-report against the clean anchor cluster.
- **Daily Rainfall Totals Sheet**: Sticky header/footer summary table with rain-day/selection filters, raw vs. corrected toggle, CSV export, and click-a-row to zoom the chart.

## Cloud Auto-Updates (GitHub Actions)

This repository includes [`.github/workflows/update-rainfall.yml`](.github/workflows/update-rainfall.yml), which runs every 3 hours (and on manual trigger) to pull fresh hourly/daily Weather Underground observations and update the live GitHub Pages site automatically.

To enable automated cloud updates:
1. Get a free Weather Underground PWS API key at [wunderground.com/member/api-keys](https://www.wunderground.com/member/api-keys).
2. In this GitHub repository, go to **Settings → Secrets and variables → Actions → New repository secret**.
3. Create a secret named `WU_API_KEY` with your key.
4. *(Optional)* Trigger **Actions → Update Rainfall Data → Run workflow** with `mode: backfill_hourly` once to populate hourly data for all historical Oct–Dec storm days.

## Running Locally

```bash
python3 scripts/serve.py
```

Open **http://127.0.0.1:8787/** (or open `index.html` directly — zero build step or pip packages required).

### Local Python Update Commands

Save `WU_API_KEY=your_key` in `.env` (gitignored), then run:

```bash
# Fast incremental update (last 7 days hourly + live today, ~2–4 sec)
python3 scripts/update_rainfall.py

# Backfill hourly resolution for EVERY past rainy day
python3 scripts/update_rainfall.py --backfill-hourly

# Sync entire Water Year (Oct 1 -> today)
python3 scripts/update_rainfall.py --full-season

# Re-run calibration & anomaly detection only (no network)
python3 scripts/calibrate.py
```
