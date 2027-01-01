(() => {
  "use strict";

  const MIN15_MS = 15 * 60 * 1000;
  const HOUR_MS = 3600 * 1000;
  const DAY_MS = 24 * HOUR_MS;

  // Parse local YYYY-MM-DD or YYYY-MM-DDTHH:MM:00 cleanly without timezone drift
  function parseLocalDate(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  }

  function parseLocalHour(tsStr) {
    const [datePart, timePart] = tsStr.split("T");
    const [y, m, d] = datePart.split("-").map(Number);
    const [h, min] = timePart.split(":").map(Number);
    return new Date(y, m - 1, d, h, min || 0, 0, 0).getTime();
  }

  const fmtMonthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
  const fmtDateFull = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
  const fmtDateYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
  const fmtHourShort = new Intl.DateTimeFormat("en-US", { hour: "numeric" });
  const fmtTimeMin = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
  const fmtDateTime = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  function fmtIn(val, digits = 2) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    return `${val.toFixed(digits)} in`;
  }

  function fmtNum(val, digits = 2) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    return val.toFixed(digits);
  }

  // Application State
  const state = {
    data: null,
    selectedIds: new Set(),
    biasCorrection: true,
    autoExcludeFaulty: true,
    customMultipliers: {}, // stationId -> number override
    resolutionMode: "auto", // "auto" | "hourly" | "daily"
    displayMode: "combined", // "combined" | "cumulative" | "house"
    showHistAvgInCum: true,
    tableFilter: "rain", // "rain" | "all" | "selection"
    cellMode: "raw", // "raw" | "corrected"
    showAllCols: false,
    tableSort: { key: "date", dir: "desc" },
    // Viewport in ms (inclusive start, exclusive end)
    minTime: 0,
    maxTime: 0,
    viewStart: 0,
    viewEnd: 0,
    // Drag-selected time range [startMs, endMs] or null
    selection: null,
    hoverBucket: null,
    // Internal pre-indexed arrays
    dailyBuckets: [],
    hourlyBuckets: [],
    subhourlyBuckets: [],
    subhourlyIntervalMin: 15,
    subhourlyDateSet: new Set(),
    hourlyDateSet: new Set(),
    stationById: new Map(),
    // Water Year comparison panel state
    wySpan: "full", // "full" (Oct-Sep) | "ytd" (Oct-Today)
    wyEnabledYears: new Set([2027, 2026, 2025, 2024, 2023]),
    wyHoverIdx: null,
    // Storm Size Distribution & Grade 1-5 panel state
    stormFilter: "all", // "all" | "multiday" | "hourly"
    stormGradeFilter: null, // null or 1..5
    stormSort: { key: "date", dir: "desc" },
  };

  // DOM References
  const el = {
    homeAddress: document.getElementById("home-address"),
    homeCoords: document.getElementById("home-coords"),
    lastUpdated: document.getElementById("last-updated"),
    toggleBias: document.getElementById("toggle-bias-correction"),
    toggleExclude: document.getElementById("toggle-auto-exclude"),
    wrapHistAvg: document.getElementById("wrap-hist-avg"),
    toggleHistAvg: document.getElementById("toggle-hist-avg"),
    stationGrid: document.getElementById("station-grid"),
    noaaGrid: document.getElementById("noaa-grid"),
    kpiToday: document.getElementById("kpi-today"),
    kpiTodaySub: document.getElementById("kpi-today-sub"),
    kpiStorm: document.getElementById("kpi-storm"),
    kpiStormSub: document.getElementById("kpi-storm-sub"),
    kpiDec: document.getElementById("kpi-dec"),
    kpiDecSub: document.getElementById("kpi-dec-sub"),
    kpiSeason: document.getElementById("kpi-season"),
    kpiSeasonSub: document.getElementById("kpi-season-sub"),
    chartStage: document.getElementById("chart-stage"),
    mainCanvas: document.getElementById("main-chart"),
    tooltip: document.getElementById("chart-tooltip"),
    minimapStage: document.getElementById("minimap-stage"),
    minimapCanvas: document.getElementById("minimap-chart"),
    legendResBadge: document.getElementById("legend-resolution-badge"),
    selPanel: document.getElementById("selection-panel"),
    selEmpty: document.getElementById("selection-empty-msg"),
    selActive: document.getElementById("selection-active"),
    selRangeLabel: document.getElementById("sel-range-label"),
    selDurationLabel: document.getElementById("sel-duration-label"),
    selResNote: document.getElementById("sel-res-note"),
    selHouseCorr: document.getElementById("sel-house-corr"),
    selHouseRaw: document.getElementById("sel-house-raw"),
    selBiasDelta: document.getElementById("sel-bias-delta"),
    selPeak: document.getElementById("sel-peak"),
    selBreakdown: document.getElementById("sel-station-breakdown"),
    btnFilterSelection: document.getElementById("btn-filter-selection"),
    dailyThead: document.getElementById("daily-thead"),
    dailyTbody: document.getElementById("daily-tbody"),
    dailyTfoot: document.getElementById("daily-tfoot"),
    toggleAllCols: document.getElementById("toggle-all-cols"),
    diagDialog: document.getElementById("dialog-diagnostics"),
    diagAnchors: document.getElementById("diag-anchors"),
    diagTbody: document.getElementById("diag-tbody"),
    refreshDialog: document.getElementById("dialog-refresh"),
    refreshStatusText: document.getElementById("refresh-status-text"),
    refreshLiveControls: document.getElementById("refresh-live-controls"),
    inputApiKey: document.getElementById("input-api-key"),
    refreshResult: document.getElementById("refresh-result"),
    wyPanel: document.getElementById("wy-panel"),
    wyKpis: document.getElementById("wy-kpis"),
    wyYearChips: document.getElementById("wy-year-chips"),
    wyStage: document.getElementById("wy-chart-stage"),
    wyCanvas: document.getElementById("wy-chart"),
    wyTooltip: document.getElementById("wy-tooltip"),
    stormDistGrid: document.getElementById("storm-dist-grid"),
    stormFilterBar: document.getElementById("storm-filter-bar"),
    stormFilterLabel: document.getElementById("storm-filter-label"),
    stormThead: document.getElementById("storm-thead"),
    stormTbody: document.getElementById("storm-tbody"),
    stormTfoot: document.getElementById("storm-tfoot"),
    btnStormAll: document.getElementById("btn-storm-all"),
    btnStormMulti: document.getElementById("btn-storm-multi"),
    btnStormHourly: document.getElementById("btn-storm-hourly"),
  };

  // --- Weighting & Calibration Math ---
  function getMultiplier(st) {
    if (!state.biasCorrection) return 1.0;
    if (Object.prototype.hasOwnProperty.call(state.customMultipliers, st.id)) {
      return state.customMultipliers[st.id];
    }
    return st.calibration.correction_multiplier;
  }

  function isStationExcludedFromAvg(st) {
    if (st.is_reference) return true;
    return state.autoExcludeFaulty && st.diagnostics.is_anomalous;
  }

  function getContributingStations() {
    return state.data.stations.filter(
      (st) => !st.is_reference && state.selectedIds.has(st.id) && !isStationExcludedFromAvg(st)
    );
  }

  function getNormalizedWeights() {
    const active = getContributingStations();
    const sumW = active.reduce((acc, s) => acc + s.spatial_weight_raw, 0);
    const map = new Map();
    for (const st of state.data.stations) {
      if (state.selectedIds.has(st.id) && !isStationExcludedFromAvg(st) && sumW > 0) {
        map.set(st.id, st.spatial_weight_raw / sumW);
      } else {
        map.set(st.id, 0);
      }
    }
    return map;
  }

  // Compute raw IDW and bias-corrected IDW for a single bucket's values map
  function computeWeightedBucket(valuesMap) {
    const active = getContributingStations();
    let rawNum = 0, rawDen = 0, corrNum = 0, corrDen = 0;
    let contributors = 0;

    for (const st of active) {
      const v = valuesMap[st.id];
      if (v === null || v === undefined) continue;
      const w = st.spatial_weight_raw;
      const m = getMultiplier(st);
      rawNum += w * v;
      rawDen += w;
      corrNum += w * (v * m);
      corrDen += w;
      contributors++;
    }

    return {
      raw: rawDen > 0 ? rawNum / rawDen : null,
      corrected: corrDen > 0 ? corrNum / corrDen : null,
      contributors,
    };
  }

  // Build hybrid resolution index (daily buckets + unified hourly/daily buckets)
  function ingestDataset(dataset, preserveSelection = false) {
    state.data = dataset;
    state.stationById = new Map(dataset.stations.map((s) => [s.id, s]));
    state.hourlyDateSet = new Set(dataset.hourly_dates || []);

    if (!preserveSelection) {
      state.selectedIds = new Set(
        dataset.stations.filter((s) => s.calibration.default_included).map((s) => s.id)
      );
    }

    // Build daily buckets
    state.dailyBuckets = dataset.daily.map((row) => {
      const startMs = parseLocalDate(row.date);
      return {
        kind: "daily",
        key: row.date,
        date: row.date,
        hasHourly: Boolean(row.has_hourly),
        startMs,
        endMs: startMs + DAY_MS,
        values: row.values,
      };
    });

    // Build hourly-capable timeline: true 1-hour buckets on hourly dates, daily fallback on earlier dates
    const hourlyByDate = new Map();
    for (const hrow of dataset.hourly || []) {
      if (!hourlyByDate.has(hrow.date)) hourlyByDate.set(hrow.date, []);
      hourlyByDate.get(hrow.date).push(hrow);
    }

    const hybrid = [];
    for (const dRow of state.dailyBuckets) {
      const hrs = hourlyByDate.get(dRow.date);
      if (hrs && hrs.length > 0) {
        for (const hr of hrs) {
          const sMs = parseLocalHour(hr.ts);
          hybrid.push({
            kind: "hourly",
            key: hr.ts,
            date: hr.date,
            hour: hr.hour,
            startMs: sMs,
            endMs: sMs + HOUR_MS,
            values: hr.values,
          });
        }
      } else {
        hybrid.push({
          kind: "daily-fallback",
          key: dRow.date,
          date: dRow.date,
          startMs: dRow.startMs,
          endMs: dRow.endMs,
          values: dRow.values,
        });
      }
    }
    state.hourlyBuckets = hybrid;

    // Build sub-hourly timeline (15-min native WU cadence for data < 5 days old; hourly/daily fallback earlier)
    state.subhourlyIntervalMin = dataset.subhourly_interval_min || 15;
    const subStepMs = state.subhourlyIntervalMin * 60 * 1000;
    state.subhourlyDateSet = new Set(dataset.subhourly_dates || []);
    const subByDate = new Map();
    for (const srow of dataset.subhourly || []) {
      if (!subByDate.has(srow.date)) subByDate.set(srow.date, []);
      subByDate.get(srow.date).push(srow);
    }
    const subHybrid = [];
    for (const dRow of state.dailyBuckets) {
      const subs = subByDate.get(dRow.date);
      if (subs && subs.length > 0) {
        for (const sr of subs) {
          const sMs = parseLocalHour(sr.ts);
          subHybrid.push({
            kind: "subhourly",
            key: sr.ts,
            date: sr.date,
            startMs: sMs,
            endMs: sMs + subStepMs,
            values: sr.values,
          });
        }
      } else {
        const hrs = hourlyByDate.get(dRow.date);
        if (hrs && hrs.length > 0) {
          for (const hr of hrs) {
            const sMs = parseLocalHour(hr.ts);
            subHybrid.push({
              kind: "hourly",
              key: hr.ts,
              date: hr.date,
              hour: hr.hour,
              startMs: sMs,
              endMs: sMs + HOUR_MS,
              values: hr.values,
            });
          }
        } else {
          subHybrid.push({
            kind: "daily-fallback",
            key: dRow.date,
            date: dRow.date,
            startMs: dRow.startMs,
            endMs: dRow.endMs,
            values: dRow.values,
          });
        }
      }
    }
    state.subhourlyBuckets = subHybrid;

    state.minTime = state.dailyBuckets[0].startMs;
    const lastHourly = hybrid[hybrid.length - 1];
    const lastSub = subHybrid[subHybrid.length - 1];
    state.maxTime = Math.max(
      state.dailyBuckets[state.dailyBuckets.length - 1].endMs,
      lastHourly ? lastHourly.endMs : 0,
      lastSub ? lastSub.endMs : 0
    );

    // Header metadata
    el.homeAddress.textContent = dataset.home.address;
    el.homeCoords.textContent = `${dataset.home.lat.toFixed(4)}°N, ${Math.abs(dataset.home.lon).toFixed(4)}°W`;
    const dtCollected = new Date(dataset.collected_at);
    el.lastUpdated.textContent = Number.isNaN(dtCollected.getTime())
      ? dataset.collected_at
      : fmtDateTime.format(dtCollected);

    if (!preserveSelection) {
      applyRangePreset("30d", false);
    }
    const allDaysBtn = document.getElementById("btn-filter-all-days");
    if (allDaysBtn) allDaysBtn.textContent = `All Days (${state.dailyBuckets.length})`;
    renderAll();
  }

  function getActiveResolution() {
    if (state.resolutionMode === "daily") return "daily";
    if (state.resolutionMode === "hourly") return "hourly";
    if (state.resolutionMode === "subhourly") return "subhourly";
    const spanHours = (state.viewEnd - state.viewStart) / HOUR_MS;
    if (spanHours <= 36.5) {
      const hasSubInView = state.subhourlyBuckets.some(
        (b) => b.kind === "subhourly" && b.endMs > state.viewStart && b.startMs < state.viewEnd
      );
      if (hasSubInView) return "subhourly";
    }
    const spanDays = spanHours / 24;
    if (spanDays <= 8.5) {
      const hasHourlyInView = state.hourlyBuckets.some(
        (b) => b.kind === "hourly" && b.endMs > state.viewStart && b.startMs < state.viewEnd
      );
      if (hasHourlyInView) return "hourly";
    }
    return "daily";
  }

  function applyRangePreset(preset, shouldRender = true) {
    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.range === preset);
    });

    const endMs = state.maxTime;
    const lastHourly = [...state.hourlyBuckets].reverse().find((b) => b.kind === "hourly");
    const lastSub = [...state.subhourlyBuckets].reverse().find((b) => b.kind === "subhourly");
    const hourlyEndMs = lastHourly ? lastHourly.endMs : endMs;
    const subEndMs = lastSub ? lastSub.endMs : hourlyEndMs;
    if (preset === "30d") {
      state.viewStart = Math.max(state.minTime, endMs - 30 * DAY_MS);
      state.viewEnd = endMs;
    } else if (preset === "last-24h") {
      state.viewStart = Math.max(state.minTime, subEndMs - 24 * HOUR_MS);
      state.viewEnd = subEndMs;
    } else if (preset === "storm-current") {
      state.viewStart = Math.max(state.minTime, hourlyEndMs - 4 * DAY_MS);
      state.viewEnd = hourlyEndMs;
    } else if (preset === "water-year") {
      const endDate = new Date(endMs - 1000);
      const wyYear = endDate.getMonth() >= 9 ? endDate.getFullYear() : endDate.getFullYear() - 1;
      state.viewStart = Math.max(state.minTime, parseLocalDate(`${wyYear}-10-01`));
      state.viewEnd = endMs;
    } else {
      state.viewStart = state.minTime;
      state.viewEnd = endMs;
    }
    if (shouldRender) renderChartAndMinimap();
  }

  // --- Period Total Aggregation (Exact 15-Min, Hour, or Day Precision) ---
  function computePeriodTotals(startMs, endMs) {
    const activeRes = getActiveResolution();
    const useSub = activeRes === "subhourly" && state.subhourlyBuckets.some(
      (b) => b.kind === "subhourly" && b.endMs > startMs && b.startMs < endMs
    );
    const source = useSub ? state.subhourlyBuckets : state.hourlyBuckets;
    const buckets = source.filter((b) => b.endMs > startMs && b.startMs < endMs);
    let houseCorr = 0;
    let houseRaw = 0;
    let peakVal = 0;
    let peakLabel = "—";
    let subhourlyCount = 0;
    let hourlyCount = 0;
    let dailyFallbackCount = 0;

    const perStationRaw = new Map(state.data.stations.map((s) => [s.id, 0]));
    const perStationObs = new Map(state.data.stations.map((s) => [s.id, 0]));

    for (const b of buckets) {
      if (b.kind === "subhourly") subhourlyCount++;
      else if (b.kind === "hourly") hourlyCount++;
      else dailyFallbackCount++;

      const w = computeWeightedBucket(b.values);
      if (w.corrected !== null) {
        houseCorr += w.corrected;
        if (b.kind === "subhourly") {
          const rateHr = w.corrected * (60 / state.subhourlyIntervalMin);
          if (rateHr > peakVal) {
            peakVal = rateHr;
            peakLabel = `${w.corrected.toFixed(2)}"/15m (${rateHr.toFixed(2)} in/hr)`;
          }
        } else {
          const unit = b.kind === "hourly" ? "in/hr" : "in/day";
          if (w.corrected > peakVal) {
            peakVal = w.corrected;
            peakLabel = `${w.corrected.toFixed(2)} ${unit}`;
          }
        }
      }
      if (w.raw !== null) houseRaw += w.raw;

      for (const st of state.data.stations) {
        const v = b.values[st.id];
        if (v !== null && v !== undefined) {
          perStationRaw.set(st.id, perStationRaw.get(st.id) + v);
          perStationObs.set(st.id, perStationObs.get(st.id) + 1);
        }
      }
    }

    return {
      houseCorr,
      houseRaw,
      peakVal,
      peakLabel,
      subhourlyCount,
      hourlyCount,
      dailyFallbackCount,
      perStationRaw,
      perStationObs,
      bucketCount: buckets.length,
    };
  }

  // --- Render KPI Strip (100% dynamic based on latest date in dataset) ---
  function renderKPIs() {
    // Find latest date that has WU observations (in case NOAA extended 1 day ahead of WU)
    const activeWu = getContributingStations();
    let latestWuBucket = state.dailyBuckets[state.dailyBuckets.length - 1];
    for (let i = state.dailyBuckets.length - 1; i >= 0; i--) {
      const b = state.dailyBuckets[i];
      if (activeWu.some((s) => b.values[s.id] !== null && b.values[s.id] !== undefined)) {
        latestWuBucket = b;
        break;
      }
    }
    const todayStart = latestWuBucket.startMs;
    const todayEnd = latestWuBucket.endMs;
    const todayLbl = fmtMonthDay.format(new Date(todayStart));

    const stormStart = Math.max(state.minTime, todayStart - 6 * DAY_MS);
    const stormLbl = `${fmtMonthDay.format(new Date(stormStart))}–${todayLbl}`;

    const tDate = new Date(todayStart);
    const wyStartYear = tDate.getMonth() >= 9 ? tDate.getFullYear() : tDate.getFullYear() - 1;
    const wyStart = parseLocalDate(`${wyStartYear}-10-01`);
    const wyLabel = `${wyStartYear}–${String(wyStartYear + 1).slice(2)}`;
    const yearStart = Math.max(state.minTime, todayEnd - 365 * DAY_MS);

    const kToday = computePeriodTotals(todayStart, todayEnd);
    const kStorm = computePeriodTotals(stormStart, todayEnd);
    const kWy = computePeriodTotals(wyStart, todayEnd);
    const kYear = computePeriodTotals(yearStart, todayEnd);

    const activeCount = activeWu.length;
    const modeTag = state.biasCorrection ? "Bias-corrected IDW" : "Raw IDW";

    const lblToday = document.getElementById("kpi-today-label");
    const lblStorm = document.getElementById("kpi-storm-label");
    const lblWy = document.getElementById("kpi-wy-label");
    const lblYear = document.getElementById("kpi-year-label");
    if (lblToday) lblToday.textContent = `Latest Day (${todayLbl})`;
    if (lblStorm) lblStorm.textContent = `Last 7 Days (${stormLbl})`;
    if (lblWy) lblWy.textContent = `Water Year ${wyLabel} (Oct 1–${todayLbl})`;
    if (lblYear) lblYear.textContent = `Past 12 Months`;

    el.kpiToday.textContent = fmtIn(kToday.houseCorr);
    el.kpiTodaySub.textContent = state.biasCorrection
      ? `Raw IDW: ${fmtIn(kToday.houseRaw)} · ${activeCount} stns`
      : `${modeTag} · ${activeCount} stns`;

    el.kpiStorm.textContent = fmtIn(kStorm.houseCorr);
    el.kpiStormSub.textContent = `Raw IDW: ${fmtIn(kStorm.houseRaw)} · Peak ${kStorm.peakLabel}`;

    el.kpiDec.textContent = fmtIn(kWy.houseCorr);
    el.kpiDecSub.textContent = `Raw WY IDW: ${fmtIn(kWy.houseRaw)}`;

    el.kpiSeason.textContent = fmtIn(kYear.houseCorr);
    el.kpiSeasonSub.textContent = `Raw IDW: ${fmtIn(kYear.houseRaw)} · ${fmtMonthDay.format(new Date(yearStart))}–${todayLbl}`;
  }

  // --- Render Station Toggle Cards (WU + NOAA Reference Benchmarks) ---
  function buildStationCard(st, normWeights) {
    const selected = state.selectedIds.has(st.id);
    const isRef = Boolean(st.is_reference);
    const excluded = !isRef && isStationExcludedFromAvg(st);
    const mult = getMultiplier(st);
    const wt = normWeights.get(st.id) || 0;

    const card = document.createElement("div");
    card.className = [
      "station-card",
      selected ? "is-selected" : "",
      isRef ? "is-noaa" : "",
      st.diagnostics.is_anomalous ? "is-anomalous" : "",
      excluded ? "is-excluded" : "",
    ].filter(Boolean).join(" ");
    card.style.setProperty("--st-color", st.color);
    card.dataset.stationId = st.id;

    const reasons = st.diagnostics.anomaly_reasons;
    if (reasons.length > 0) {
      card.title = `${st.id} (${st.name}) — ${reasons.join(" · ")}`;
    } else if (isRef) {
      card.title = `${st.id} (${st.name}) · ${st.hardware} · Storm R²=${st.diagnostics.r2} · ${st.notes}`;
    } else {
      card.title = `${st.id} (${st.name}) · ${st.hardware} · R²=${st.diagnostics.r2}`;
    }

    let badgeClass = "badge-good";
    if (isRef) badgeClass = "badge-blue";
    else if (st.diagnostics.is_anomalous) badgeClass = "badge-bad";
    else if (st.calibration.bias_category === "over" || st.calibration.bias_category === "under") badgeClass = "badge-warn";
    else if (st.calibration.bias_category === "slight_high" || st.calibration.bias_category === "slight_low") badgeClass = "badge-blue";

    let weightText = "off";
    if (isRef) weightText = selected ? "ref" : "off";
    else if (selected && excluded) weightText = "excl.";
    else if (selected) weightText = `${Math.round(wt * 100)}%`;

    const seasonCorr = st.calibration.season_raw_total * mult;
    const rightTag = isRef
      ? `R² ${st.diagnostics.r2.toFixed(2)}`
      : (state.biasCorrection && mult !== 1 ? `×${mult.toFixed(2)}` : "×1.00");
    const seasonStr = !isRef && state.biasCorrection && mult !== 1 && !excluded
      ? `${st.calibration.season_raw_total.toFixed(1)}→${seasonCorr.toFixed(1)}"`
      : `${st.calibration.season_raw_total.toFixed(2)}"`;
    const displayId = st.short_id || st.id;
    const metaLeft = isRef
      ? `${st.distance_mi.toFixed(1)} mi ${st.bearing} · thru ${(st.latest_date || "—").slice(5)}`
      : `${st.distance_mi.toFixed(2)} mi ${st.bearing} · ${st.elev_ft}ft`;

    card.innerHTML = `
      <div class="station-top">
        <div class="station-id-wrap">
          <input type="checkbox" class="station-check" ${selected ? "checked" : ""} aria-label="Toggle ${displayId}">
          <span class="station-dot"></span>
          <a class="station-link" href="${st.url}" target="_blank" rel="noopener" title="Open ${st.id} source page">${displayId} ↗</a>
        </div>
        <span class="station-weight">${weightText}</span>
      </div>
      <div class="station-name">${st.name}</div>
      <div class="station-meta">
        <span>${metaLeft}</span>
        <strong>${seasonStr}</strong>
      </div>
      <div class="station-badges">
        <span class="badge ${badgeClass}">${st.calibration.bias_label}</span>
        <span class="mult-tag mono">${rightTag}</span>
      </div>
    `;

    card.addEventListener("click", (ev) => {
      if (ev.target.closest("a.station-link")) return;
      if (ev.target.classList.contains("station-check")) {
        if (ev.target.checked) state.selectedIds.add(st.id);
        else state.selectedIds.delete(st.id);
      } else {
        if (state.selectedIds.has(st.id)) state.selectedIds.delete(st.id);
        else state.selectedIds.add(st.id);
      }
      if (!isRef) clearPresetActive();
      renderAll();
    });

    return card;
  }

  function renderStationGrid() {
    const normWeights = getNormalizedWeights();
    el.stationGrid.innerHTML = "";
    el.noaaGrid.innerHTML = "";

    for (const st of state.data.stations) {
      const card = buildStationCard(st, normWeights);
      if (st.is_reference) el.noaaGrid.appendChild(card);
      else el.stationGrid.appendChild(card);
    }

    const zipSt = document.getElementById("zippie-stations-summary");
    if (zipSt) {
      const wuActive = getContributingStations().length;
      const noaaSel = state.data.stations.filter((s) => s.is_reference && state.selectedIds.has(s.id)).length;
      zipSt.textContent = `${wuActive} WU${noaaSel > 0 ? ` + ${noaaSel} NOAA` : ""} active`;
    }
  }

  function clearPresetActive() {
    document.querySelectorAll("[data-station-preset]").forEach((b) => b.classList.remove("active"));
  }

  // --- Interactive HiDPI Canvas Chart ---
  const PAD = { top: 20, right: 20, bottom: 38, left: 54 };

  function getCSSVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(40, Math.floor(rect.height));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function getVisibleSeries() {
    const res = getActiveResolution();
    const source = res === "subhourly"
      ? state.subhourlyBuckets
      : (res === "hourly" ? state.hourlyBuckets : state.dailyBuckets);
    const visible = source.filter((b) => b.endMs > state.viewStart && b.startMs < state.viewEnd);

    // Compute house weighted values per bucket
    const points = visible.map((b) => {
      const w = computeWeightedBucket(b.values);
      return { ...b, houseCorr: w.corrected ?? 0, houseRaw: w.raw ?? 0, hasHouse: w.corrected !== null };
    });

    if (state.displayMode === "cumulative") {
      let runCorr = 0, runRaw = 0;
      const runSt = new Map(state.data.stations.map((s) => [s.id, 0]));
      const hwy = state.data.historical_wy;
      const avgCumArr = hwy && hwy.daily_avg_cum ? hwy.daily_avg_cum : null;

      // Compute daily historical normal increment for any calendar date using Water Year day index (Oct 1 = 0)
      const histDailyAvgForMs = (ms) => {
        if (!avgCumArr || !avgCumArr.length) return null;
        const d = new Date(ms);
        const wyStart = new Date(d.getMonth() >= 9 ? d.getFullYear() : d.getFullYear() - 1, 9, 1);
        const idx = Math.min(avgCumArr.length - 1, Math.max(0, Math.round((d - wyStart) / DAY_MS)));
        return avgCumArr[idx] - (idx > 0 ? avgCumArr[idx - 1] : 0);
      };
      let runHist = 0;

      return {
        res,
        points: points.map((p) => {
          runCorr += p.houseCorr;
          runRaw += p.houseRaw;
          const cumVals = {};
          for (const st of state.data.stations) {
            const v = p.values[st.id];
            if (v !== null && v !== undefined) {
              const m = getMultiplier(st);
              runSt.set(st.id, runSt.get(st.id) + v * m);
              cumVals[st.id] = runSt.get(st.id);
            } else {
              cumVals[st.id] = null;
            }
          }
          const hDay = histDailyAvgForMs(p.startMs);
          if (hDay !== null) {
            const fracOfDay = Math.min(1, (p.endMs - p.startMs) / DAY_MS);
            runHist += hDay * fracOfDay;
          }
          return {
            ...p,
            plotHouseCorr: runCorr,
            plotHouseRaw: runRaw,
            plotHistAvg: hDay !== null ? runHist : null,
            plotValues: cumVals,
          };
        }),
      };
    }

    return {
      res,
      points: points.map((p) => {
        const plotValues = {};
        for (const st of state.data.stations) {
          const v = p.values[st.id];
          if (v === null || v === undefined) {
            plotValues[st.id] = null;
          } else {
            plotValues[st.id] = v * getMultiplier(st);
          }
        }
        return {
          ...p,
          plotHouseCorr: p.houseCorr,
          plotHouseRaw: p.houseRaw,
          plotValues,
        };
      }),
    };
  }

  function timeToX(ms, plotW) {
    return PAD.left + ((ms - state.viewStart) / (state.viewEnd - state.viewStart)) * plotW;
  }

  function xToTime(x, plotW) {
    return state.viewStart + ((x - PAD.left) / plotW) * (state.viewEnd - state.viewStart);
  }

  function niceMaxY(maxVal) {
    if (maxVal <= 0.05) return 0.1;
    const mag = Math.pow(10, Math.floor(Math.log10(maxVal)));
    const norm = maxVal / mag;
    let nice;
    if (norm <= 1.2) nice = 1.2;
    else if (norm <= 1.5) nice = 1.5;
    else if (norm <= 2) nice = 2;
    else if (norm <= 2.5) nice = 2.5;
    else if (norm <= 3) nice = 3;
    else if (norm <= 4) nice = 4;
    else if (norm <= 5) nice = 5;
    else if (norm <= 6) nice = 6;
    else if (norm <= 8) nice = 8;
    else nice = 10;
    return nice * mag;
  }

  function renderMainChart() {
    const { ctx, w, h } = setupCanvas(el.mainCanvas);
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    ctx.clearRect(0, 0, w, h);

    const { res, points } = getVisibleSeries();
    const hasSubPts = points.some((p) => p.kind === "subhourly");
    const hasHourlyPts = points.some((p) => p.kind === "hourly");
    const hasFallbackPts = points.some((p) => p.kind === "daily-fallback");

    // Update resolution badge
    if (res === "subhourly" && hasSubPts) {
      el.legendResBadge.innerHTML = `<span class="badge badge-blue">15-Min Resolution (&lt; 5d)</span>`;
    } else if (res === "hourly" && hasHourlyPts && !hasFallbackPts) {
      el.legendResBadge.innerHTML = `<span class="badge badge-blue">1-Hour Resolution</span>`;
    } else if (res === "hourly" && hasHourlyPts && hasFallbackPts) {
      el.legendResBadge.innerHTML = `<span class="badge badge-blue">1-Hour Rain Resolution (${state.hourlyDateSet.size} storm days)</span>`;
    } else {
      el.legendResBadge.innerHTML = `<span class="badge badge-good">Daily Totals</span>`;
    }

    // Determine Y max across house estimate + selected stations
    let maxY = 0.08;
    const selectedStations = state.data.stations.filter((s) => state.selectedIds.has(s.id));
    for (const p of points) {
      // For daily-fallback in hourly intensity mode, scale daily bar visually to daily value
      if (p.plotHouseCorr > maxY) maxY = p.plotHouseCorr;
      if (p.plotHouseRaw > maxY) maxY = p.plotHouseRaw;
      if (state.displayMode === "cumulative" && state.showHistAvgInCum && p.plotHistAvg !== null && p.plotHistAvg !== undefined) {
        if (p.plotHistAvg > maxY) maxY = p.plotHistAvg;
      }
      if (state.displayMode !== "house") {
        for (const st of selectedStations) {
          const v = p.plotValues[st.id];
          if (v !== null && v > maxY) maxY = v;
        }
      }
    }
    const yMax = niceMaxY(maxY * 1.12);
    const valToY = (v) => PAD.top + plotH - (v / yMax) * plotH;

    const gridColor = getCSSVar("--chart-grid");
    const axisColor = getCSSVar("--chart-axis");
    const barColor = getCSSVar("--chart-bar");
    const barDailyColor = getCSSVar("--chart-bar-daily");
    const rawLineColor = getCSSVar("--chart-raw-line");
    const selBandColor = getCSSVar("--accent-band");
    const accentColor = getCSSVar("--accent");

    // 1. Horizontal gridlines & Y-axis labels
    const yTicks = 5;
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= yTicks; i++) {
      const val = (yMax / yTicks) * i;
      const y = valToY(val);
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(PAD.left + plotW, y);
      ctx.stroke();

      ctx.fillStyle = axisColor;
      ctx.fillText(`${val.toFixed(yMax < 1 ? 2 : 1)}"`, PAD.left - 8, y);
    }

    // 2. X-axis vertical gridlines & smart date/hour labels
    const spanMs = state.viewEnd - state.viewStart;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    if (spanMs > 100 * DAY_MS) {
      // Monthly ticks for full-year view so labels stay crisp and never collide
      const sDt = new Date(state.viewStart);
      let y = sDt.getFullYear(), m = sDt.getMonth();
      while (true) {
        const t = new Date(y, m, 1).getTime();
        if (t > state.viewEnd) break;
        if (t >= state.viewStart) {
          const x = timeToX(t, plotW);
          ctx.strokeStyle = gridColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, PAD.top);
          ctx.lineTo(x, PAD.top + plotH);
          ctx.stroke();
          ctx.fillStyle = axisColor;
          ctx.fillText(new Date(t).toLocaleString("en-US", { month: "short" }), x, PAD.top + plotH + 10);
        }
        m++;
        if (m > 11) { m = 0; y++; }
      }
    } else {
      let stepMs;
      if (spanMs <= 6 * HOUR_MS) stepMs = 30 * 60 * 1000;
      else if (spanMs <= 12 * HOUR_MS) stepMs = HOUR_MS;
      else if (spanMs <= 18 * HOUR_MS) stepMs = 2 * HOUR_MS;
      else if (spanMs <= 36 * HOUR_MS) stepMs = 4 * HOUR_MS;
      else if (spanMs <= 4 * DAY_MS) stepMs = 12 * HOUR_MS;
      else if (spanMs <= 12 * DAY_MS) stepMs = DAY_MS;
      else if (spanMs <= 35 * DAY_MS) stepMs = 3 * DAY_MS;
      else stepMs = 7 * DAY_MS;

      const startDt = new Date(state.viewStart);
      if (stepMs < HOUR_MS) {
        startDt.setMinutes(Math.floor(startDt.getMinutes() / 30) * 30, 0, 0);
      } else {
        startDt.setMinutes(0, 0, 0);
        if (stepMs >= DAY_MS) startDt.setHours(0);
        else startDt.setHours(Math.floor(startDt.getHours() / (stepMs / HOUR_MS)) * (stepMs / HOUR_MS));
      }

      for (let t = startDt.getTime(); t <= state.viewEnd; t += stepMs) {
        if (t < state.viewStart) continue;
        const x = timeToX(t, plotW);
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, PAD.top);
        ctx.lineTo(x, PAD.top + plotH);
        ctx.stroke();

        const d = new Date(t);
        const label = stepMs < HOUR_MS
          ? fmtTimeMin.format(d)
          : (stepMs < DAY_MS
            ? (d.getHours() === 0 ? fmtMonthDay.format(d) : fmtHourShort.format(d))
            : fmtMonthDay.format(d));
        ctx.fillStyle = axisColor;
        ctx.fillText(label, x, PAD.top + plotH + 10);
      }
    }

    // 3. Clip to plot area for data series
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    // Draw dragged selection highlight band behind series
    if (state.selection) {
      const x1 = timeToX(state.selection[0], plotW);
      const x2 = timeToX(state.selection[1], plotW);
      ctx.fillStyle = selBandColor;
      ctx.fillRect(x1, PAD.top, x2 - x1, plotH);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, PAD.top);
      ctx.lineTo(x1, PAD.top + plotH);
      ctx.moveTo(x2, PAD.top);
      ctx.lineTo(x2, PAD.top + plotH);
      ctx.stroke();
    }

    // 4. Plot House Estimate (bars in intensity mode, area+line in cumulative mode)
    if (state.displayMode === "cumulative") {
      // Shaded area under house corrected cumulative curve
      if (points.length > 0) {
        ctx.beginPath();
        points.forEach((p, i) => {
          const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
          const cy = valToY(p.plotHouseCorr);
          if (i === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        });
        const lastX = timeToX((points[points.length - 1].startMs + points[points.length - 1].endMs) / 2, plotW);
        const firstX = timeToX((points[0].startMs + points[0].endMs) / 2, plotW);
        ctx.lineTo(lastX, PAD.top + plotH);
        ctx.lineTo(firstX, PAD.top + plotH);
        ctx.closePath();
        ctx.fillStyle = getCSSVar("--accent-soft");
        ctx.fill();
      }
    } else {
      // Draw bars for house corrected weighted average
      for (const p of points) {
        if (p.plotHouseCorr <= 0) continue;
        const x1 = timeToX(p.startMs, plotW);
        const x2 = timeToX(p.endMs, plotW);
        const rawW = x2 - x1;
        const gap = Math.min(2, rawW * 0.14);
        const bx = x1 + gap / 2;
        const bw = Math.max(1.5, rawW - gap);
        const by = valToY(p.plotHouseCorr);
        const bh = PAD.top + plotH - by;

        ctx.fillStyle = p.kind === "daily-fallback" ? barDailyColor : barColor;
        ctx.fillRect(bx, by, bw, bh);

        if (p.kind === "daily-fallback") {
          ctx.strokeStyle = barColor;
          ctx.lineWidth = 1;
          ctx.strokeRect(bx, by, bw, bh);
        }
      }
    }

    // 5. Plot selected individual stations (lines + subtle dots) in Combined or Cumulative mode
    if (state.displayMode !== "house") {
      for (const st of selectedStations) {
        const isRef = Boolean(st.is_reference);
        const excluded = !isRef && isStationExcludedFromAvg(st);
        ctx.save();
        ctx.strokeStyle = st.color;
        ctx.lineWidth = isRef ? 2.1 : (excluded ? 1.4 : 1.75);
        ctx.globalAlpha = excluded ? 0.55 : 0.9;
        if (excluded) ctx.setLineDash([4, 3]);
        else if (isRef) ctx.setLineDash([7, 3]);

        ctx.beginPath();
        let started = false;
        for (const p of points) {
          const v = p.plotValues[st.id];
          if (v === null || v === undefined) {
            started = false;
            continue;
          }
          const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
          const cy = valToY(v);
          if (!started) {
            ctx.moveTo(cx, cy);
            started = true;
          } else {
            ctx.lineTo(cx, cy);
          }
        }
        ctx.stroke();

        // Draw small dots when points are reasonably spaced
        if (points.length <= 96) {
          ctx.setLineDash([]);
          ctx.fillStyle = st.color;
          for (const p of points) {
            const v = p.plotValues[st.id];
            if (v === null || v === undefined || (state.displayMode !== "cumulative" && v <= 0)) continue;
            const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
            const cy = valToY(v);
            ctx.beginPath();
            ctx.arc(cx, cy, 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // 6. Plot House Corrected Bold Line (in cumulative) & Raw IDW Dashed Reference Line
    if (state.displayMode === "cumulative" && points.length > 0) {
      ctx.save();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 3;
      ctx.beginPath();
      points.forEach((p, i) => {
        const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
        const cy = valToY(p.plotHouseCorr);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (state.displayMode === "cumulative" && state.showHistAvgInCum && points.length > 0 && points[0].plotHistAvg !== null && points[0].plotHistAvg !== undefined) {
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      points.forEach((p, i) => {
        const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
        const cy = valToY(p.plotHistAvg);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (state.biasCorrection && points.length > 0) {
      ctx.save();
      ctx.strokeStyle = rawLineColor;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      points.forEach((p, i) => {
        const cx = timeToX((p.startMs + p.endMs) / 2, plotW);
        const cy = valToY(p.plotHouseRaw);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 7. Hover crosshair
    if (state.hoverBucket) {
      const hx = timeToX((state.hoverBucket.startMs + state.hoverBucket.endMs) / 2, plotW);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, PAD.top);
      ctx.lineTo(hx, PAD.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    // Baseline axis stroke
    ctx.strokeStyle = getCSSVar("--border-strong");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, PAD.top + plotH);
    ctx.lineTo(PAD.left + plotW, PAD.top + plotH);
    ctx.stroke();
  }

  // --- Minimap Overview Sparkline + Viewport Brush ---
  function renderMinimap() {
    const { ctx, w, h } = setupCanvas(el.minimapCanvas);
    ctx.clearRect(0, 0, w, h);

    const padX = 8;
    const plotW = w - padX * 2;
    const plotH = h - 16;
    const totalSpan = state.maxTime - state.minTime;

    const mx = (ms) => padX + ((ms - state.minTime) / totalSpan) * plotW;

    let maxD = 0.1;
    const dailyVals = state.dailyBuckets.map((b) => {
      const c = computeWeightedBucket(b.values).corrected ?? 0;
      if (c > maxD) maxD = c;
      return { ...b, val: c };
    });

    // Mini bars for full season
    const barCol = getCSSVar("--chart-bar");
    for (const d of dailyVals) {
      if (d.val <= 0) continue;
      const x1 = mx(d.startMs);
      const x2 = mx(d.endMs);
      const bh = Math.max(2, (d.val / maxD) * plotH);
      ctx.fillStyle = barCol;
      ctx.fillRect(x1, 6 + plotH - bh, Math.max(2, x2 - x1 - 1), bh);
    }

    // Dimmed regions outside current viewport
    const vx1 = mx(state.viewStart);
    const vx2 = mx(state.viewEnd);
    ctx.fillStyle = "rgba(15, 23, 42, 0.18)";
    ctx.fillRect(padX, 0, Math.max(0, vx1 - padX), h);
    ctx.fillRect(vx2, 0, Math.max(0, padX + plotW - vx2), h);

    // Viewport frame
    const accent = getCSSVar("--accent");
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(vx1, 1, Math.max(8, vx2 - vx1), h - 2);

    // Month labels across full timeline on minimap
    ctx.fillStyle = getCSSVar("--chart-axis");
    ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const sMin = new Date(state.minTime);
    let my = sMin.getFullYear(), mm = sMin.getMonth();
    while (true) {
      const t = new Date(my, mm, 1).getTime();
      if (t > state.maxTime) break;
      if (t >= state.minTime) {
        const label = new Date(t).toLocaleString("en-US", { month: "short" });
        ctx.fillText(label, mx(t) + 3, h - 2);
      }
      mm++;
      if (mm > 11) { mm = 0; my++; }
    }
  }

  function renderChartAndMinimap() {
    renderMainChart();
    renderMinimap();
  }

  // --- Hover Tooltip ---
  function updateTooltip(clientX, clientY) {
    const rect = el.mainCanvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const plotW = rect.width - PAD.left - PAD.right;

    if (x < PAD.left || x > rect.width - PAD.right || y < PAD.top || y > rect.height - PAD.bottom) {
      state.hoverBucket = null;
      el.tooltip.hidden = true;
      renderMainChart();
      return;
    }

    const t = xToTime(x, plotW);
    const { points } = getVisibleSeries();
    let hit = points.find((p) => t >= p.startMs && t < p.endMs);
    if (!hit && points.length > 0) {
      // Nearest bucket
      let bestDist = Infinity;
      for (const p of points) {
        const dist = Math.abs((p.startMs + p.endMs) / 2 - t);
        if (dist < bestDist) {
          bestDist = dist;
          hit = p;
        }
      }
    }

    if (!hit) {
      state.hoverBucket = null;
      el.tooltip.hidden = true;
      return;
    }

    state.hoverBucket = hit;
    renderMainChart();

    const startDt = new Date(hit.startMs);
    let titleStr, unitStr, rateStr = "";
    if (hit.kind === "subhourly") {
      const endDt = new Date(hit.endMs);
      titleStr = `${fmtMonthDay.format(startDt)} · ${fmtTimeMin.format(startDt)}–${fmtTimeMin.format(endDt)}`;
      unitStr = state.displayMode === "cumulative" ? "cumul." : `${state.subhourlyIntervalMin}-min`;
      if (state.displayMode !== "cumulative" && hit.plotHouseCorr > 0) {
        const rateHr = hit.plotHouseCorr * (60 / state.subhourlyIntervalMin);
        rateStr = ` <span style="opacity:0.75">(${rateHr.toFixed(2)} in/hr)</span>`;
      }
    } else if (hit.kind === "hourly") {
      const endDt = new Date(hit.endMs);
      titleStr = `${fmtMonthDay.format(startDt)} · ${fmtHourShort.format(startDt)}–${fmtHourShort.format(endDt)}`;
      unitStr = state.displayMode === "cumulative" ? "cumul." : "hourly";
    } else {
      titleStr = fmtDateFull.format(startDt);
      unitStr = state.displayMode === "cumulative" ? "cumul." : "daily";
    }

    const selectedStations = state.data.stations.filter((s) => state.selectedIds.has(s.id));
    const rows = selectedStations.map((st) => {
      const rawV = hit.values[st.id];
      const plotV = hit.plotValues[st.id];
      const mult = getMultiplier(st);
      const excl = !st.is_reference && isStationExcludedFromAvg(st);
      let valTxt = "—";
      if (rawV !== null && rawV !== undefined) {
        if (state.biasCorrection && mult !== 1 && state.displayMode !== "cumulative") {
          valTxt = `${plotV.toFixed(2)}" <span style="opacity:0.65">(raw ${rawV.toFixed(2)}")</span>`;
        } else {
          valTxt = `${plotV.toFixed(2)}"`;
        }
      }
      const tag = st.is_reference ? " (NOAA)" : (excl ? " (excl)" : "");
      return `
        <div class="tt-row" style="${excl ? "opacity:0.6" : ""}">
          <span class="tt-name"><span class="tt-dot" style="background:${st.color}"></span>${st.short_id || st.id}${tag}</span>
          <span>${valTxt}</span>
        </div>
      `;
    }).join("");

    const fallbackNote = hit.kind === "daily-fallback"
      ? `<div class="tt-note">Daily total only — run <code>update_rainfall.py --backfill-hourly</code> for hourly bars on this date.</div>`
      : "";

    el.tooltip.innerHTML = `
      <div class="tt-title"><span>${titleStr}</span><span style="opacity:0.7">${unitStr}</span></div>
      <div class="tt-row tt-hero"><span>House Est. (${state.biasCorrection ? "Corrected" : "Raw"})</span><span>${hit.plotHouseCorr.toFixed(2)}"${rateStr}</span></div>
      ${state.biasCorrection ? `<div class="tt-row"><span>Raw Weighted Avg</span><span>${hit.plotHouseRaw.toFixed(2)}"</span></div>` : ""}
      ${state.displayMode === "cumulative" && state.showHistAvgInCum && hit.plotHistAvg !== null && hit.plotHistAvg !== undefined ? `<div class="tt-row" style="color:#fbbf24;font-weight:700"><span>8-Yr Hist. Avg (NOAA)</span><span>${hit.plotHistAvg.toFixed(2)}"</span></div>` : ""}
      ${rows ? `<div class="tt-divider"></div>${rows}` : ""}
      ${fallbackNote}
    `;
    el.tooltip.hidden = false;

    // Position tooltip cleanly inside stage bounds
    const ttW = el.tooltip.offsetWidth;
    const ttH = el.tooltip.offsetHeight;
    let left = x + 16;
    if (left + ttW > rect.width - 10) left = x - ttW - 16;
    left = Math.max(8, left);
    let top = Math.min(Math.max(8, y - 20), rect.height - ttH - 8);
    el.tooltip.style.left = `${left}px`;
    el.tooltip.style.top = `${top}px`;
  }

  // --- Selection Period Summary Panel ---
  function renderSelectionPanel() {
    if (!state.selection) {
      el.selPanel.classList.add("is-empty");
      el.selEmpty.hidden = false;
      el.selActive.hidden = true;
      el.btnFilterSelection.disabled = true;
      if (state.tableFilter === "selection") {
        state.tableFilter = "rain";
        updateTableFilterButtons();
      }
      return;
    }

    el.selPanel.classList.remove("is-empty");
    el.selEmpty.hidden = true;
    el.selActive.hidden = false;
    el.btnFilterSelection.disabled = false;

    const [sMs, eMs] = state.selection;
    const totals = computePeriodTotals(sMs, eMs);
    const mins = Math.max(15, Math.round((eMs - sMs) / (60 * 1000)));
    const hours = Math.max(1, Math.round((eMs - sMs) / HOUR_MS));
    const days = (eMs - sMs) / DAY_MS;

    const isSubDaily = hours <= 96 && (totals.subhourlyCount > 0 || totals.hourlyCount > 0);
    el.selRangeLabel.textContent = isSubDaily
      ? `${fmtDateTime.format(new Date(sMs))} → ${fmtDateTime.format(new Date(eMs))}`
      : `${fmtDateYear.format(new Date(sMs))} → ${fmtDateYear.format(new Date(eMs - 1000))}`;

    if (totals.subhourlyCount > 0 && mins < 48 * 60) {
      const hPart = Math.floor(mins / 60);
      const mPart = mins % 60;
      el.selDurationLabel.textContent = hPart > 0
        ? `(${hPart}h${mPart > 0 ? ` ${mPart}m` : ""})`
        : `(${mPart}m)`;
    } else {
      el.selDurationLabel.textContent = isSubDaily
        ? `(${hours} hr${hours === 1 ? "" : "s"})`
        : `(${Math.max(1, Math.round(days))} day${Math.round(days) === 1 ? "" : "s"})`;
    }

    el.selResNote.textContent = totals.subhourlyCount > 0
      ? "· 15-min precision"
      : (totals.hourlyCount > 0 && totals.dailyFallbackCount > 0
        ? "· mixed hourly + daily"
        : totals.hourlyCount > 0 ? "· hourly precision" : "· daily precision");

    el.selHouseCorr.textContent = fmtIn(totals.houseCorr);
    el.selHouseRaw.textContent = fmtIn(totals.houseRaw);
    const delta = totals.houseCorr - totals.houseRaw;
    el.selBiasDelta.textContent = `${delta >= 0 ? "+" : ""}${delta.toFixed(2)} in`;
    el.selPeak.textContent = totals.peakLabel;

    const normWeights = getNormalizedWeights();
    const selectedStations = state.data.stations.filter((s) => state.selectedIds.has(s.id));
    el.selBreakdown.innerHTML = selectedStations.map((st) => {
      const obs = totals.perStationObs.get(st.id) || 0;
      const raw = totals.perStationRaw.get(st.id) || 0;
      const mult = getMultiplier(st);
      const corr = raw * mult;
      const isRef = Boolean(st.is_reference);
      const excl = !isRef && isStationExcludedFromAvg(st);
      const wt = Math.round((normWeights.get(st.id) || 0) * 100);
      const valStr = obs === 0
        ? "no data"
        : (state.biasCorrection && mult !== 1 ? `${corr.toFixed(2)}" (raw ${raw.toFixed(2)}")` : `${raw.toFixed(2)}"`);
      const roleStr = isRef ? "NOAA ref" : (excl ? "excl." : `${wt}% wt`);

      return `
        <div class="sel-st-pill ${excl ? "is-excluded" : ""}">
          <span class="station-dot" style="background:${st.color}"></span>
          <strong>${st.short_id || st.id}</strong>
          <span>${valStr}</span>
          <span class="muted">${roleStr}</span>
        </div>
      `;
    }).join("");
  }

  // --- Daily Totals Sheet ---
  function updateTableFilterButtons() {
    document.querySelectorAll("[data-table-filter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.tableFilter === state.tableFilter);
    });
  }

  function getFilteredDailyRows() {
    let rows = state.dailyBuckets.map((b) => {
      const w = computeWeightedBucket(b.values);
      return { ...b, houseCorr: w.corrected ?? 0, houseRaw: w.raw ?? 0 };
    });

    if (state.tableFilter === "rain") {
      rows = rows.filter((r) => {
        if (r.houseCorr > 0 || r.houseRaw > 0) return true;
        return state.data.stations.some((s) => (r.values[s.id] ?? 0) > 0);
      });
    } else if (state.tableFilter === "selection" && state.selection) {
      const [sMs, eMs] = state.selection;
      rows = rows.filter((r) => r.endMs > sMs && r.startMs < eMs);
    }

    const { key, dir } = state.tableSort;
    const sign = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (key === "date") return a.date.localeCompare(b.date) * sign;
      if (key === "houseCorr") return (a.houseCorr - b.houseCorr) * sign;
      if (key === "houseRaw") return (a.houseRaw - b.houseRaw) * sign;
      const va = a.values[key] ?? -1;
      const vb = b.values[key] ?? -1;
      return (va - vb) * sign;
    });

    return rows;
  }

  function getVisibleTableStations() {
    if (state.showAllCols) return state.data.stations;
    const sel = state.data.stations.filter((s) => state.selectedIds.has(s.id));
    return sel.length > 0 ? sel : state.data.stations;
  }

  function renderDailyTable() {
    const cols = getVisibleTableStations();
    const rows = getFilteredDailyRows();
    const normWeights = getNormalizedWeights();

    const zipTblSum = document.getElementById("zippie-table-summary");
    if (zipTblSum) {
      const hrDays = state.hourlyDateSet ? state.hourlyDateSet.size : 0;
      zipTblSum.textContent = `${rows.length} ${state.tableFilter === "rain" ? "rain " : ""}days · ${hrDays} hourly`;
    }

    const sortArrow = (k) => (state.tableSort.key === k ? (state.tableSort.dir === "asc" ? " ▲" : " ▼") : "");

    // Header
    el.dailyThead.innerHTML = `
      <tr>
        <th class="th-sortable" data-sort="date">Date${sortArrow("date")}</th>
        <th class="th-sortable col-house" data-sort="houseCorr">
          House Est.${sortArrow("houseCorr")}
          <span class="th-sub">${state.biasCorrection ? "Corrected IDW" : "Raw IDW"}</span>
        </th>
        <th class="th-sortable" data-sort="houseRaw">
          Raw IDW${sortArrow("houseRaw")}
          <span class="th-sub">unadjusted</span>
        </th>
        ${cols.map((st) => {
          const isRef = Boolean(st.is_reference);
          const excl = !isRef && isStationExcludedFromAvg(st);
          const wt = Math.round((normWeights.get(st.id) || 0) * 100);
          const m = getMultiplier(st);
          const sub = isRef ? "NOAA ref" : (excl ? "excluded" : `${wt}% · ×${m.toFixed(2)}`);
          return `
            <th class="th-sortable ${excl ? "col-excluded" : ""}" data-sort="${st.id}" title="${st.name} (${st.distance_mi} mi ${st.bearing})">
              <span class="tt-dot" style="display:inline-block;background:${st.color};margin-right:4px"></span>${st.short_id || st.id}${sortArrow(st.id)}
              <span class="th-sub">${sub}</span>
            </th>
          `;
        }).join("")}
      </tr>
    `;

    // Bind sort clicks
    el.dailyThead.querySelectorAll("[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.sort;
        if (state.tableSort.key === k) {
          state.tableSort.dir = state.tableSort.dir === "desc" ? "asc" : "desc";
        } else {
          state.tableSort = { key: k, dir: "desc" };
        }
        renderDailyTable();
      });
    });

    // Body
    let sumHouseCorr = 0;
    let sumHouseRaw = 0;
    const sumStations = new Map(cols.map((s) => [s.id, 0]));

    el.dailyTbody.innerHTML = rows.map((r) => {
      sumHouseCorr += r.houseCorr;
      sumHouseRaw += r.houseRaw;

      const inSel = state.selection && r.endMs > state.selection[0] && r.startMs < state.selection[1];
      const dLabel = fmtDateFull.format(new Date(r.startMs));
      const hPill = r.hasHourly ? `<span class="hourly-pill">1h</span>` : "";

      const cells = cols.map((st) => {
        const rawV = r.values[st.id];
        const excl = !st.is_reference && isStationExcludedFromAvg(st);
        if (rawV === null || rawV === undefined) {
          return `<td class="num cell-missing ${excl ? "col-excluded" : ""}">—</td>`;
        }
        const m = getMultiplier(st);
        const val = state.cellMode === "corrected" ? rawV * m : rawV;
        sumStations.set(st.id, sumStations.get(st.id) + val);

        const cls = [
          "num",
          val === 0 ? "cell-zero" : "",
          val >= 0.5 ? "cell-heavy" : "",
          excl ? "col-excluded" : "",
        ].filter(Boolean).join(" ");
        const tip = state.biasCorrection && m !== 1
          ? ` title="Raw: ${rawV.toFixed(2)} in · Corrected (×${m.toFixed(2)}): ${(rawV * m).toFixed(2)} in"`
          : "";
        return `<td class="${cls}"${tip}>${fmtNum(val)}</td>`;
      }).join("");

      return `
        <tr data-date="${r.date}" class="${inSel ? "is-in-selection" : ""}">
          <td><strong>${r.date}</strong> <span class="muted">${dLabel}</span>${hPill}</td>
          <td class="num col-house ${r.houseCorr === 0 ? "cell-zero" : ""}">${fmtNum(r.houseCorr)}</td>
          <td class="num ${r.houseRaw === 0 ? "cell-zero" : ""}">${fmtNum(r.houseRaw)}</td>
          ${cells}
        </tr>
      `;
    }).join("");

    // Clicking a date row zooms & selects that day on the chart
    el.dailyTbody.querySelectorAll("tr[data-date]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const dStr = tr.dataset.date;
        const dStart = parseLocalDate(dStr);
        const dEnd = dStart + DAY_MS;
        if (state.hourlyDateSet.has(dStr)) {
          state.viewStart = Math.max(state.minTime, dStart - 2 * HOUR_MS);
          state.viewEnd = Math.min(state.maxTime, dEnd + 2 * HOUR_MS);
        } else {
          state.viewStart = Math.max(state.minTime, dStart - 3 * DAY_MS);
          state.viewEnd = Math.min(state.maxTime, dEnd + 3 * DAY_MS);
        }
        state.selection = [dStart, Math.min(dEnd, state.maxTime)];
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
        renderAll();
        el.chartStage.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    // Footer Totals
    el.dailyTfoot.innerHTML = `
      <tr>
        <td>Total (${rows.length} day${rows.length === 1 ? "" : "s"})</td>
        <td class="num col-house">${fmtNum(sumHouseCorr)} in</td>
        <td class="num">${fmtNum(sumHouseRaw)} in</td>
        ${cols.map((st) => {
          const excl = !st.is_reference && isStationExcludedFromAvg(st);
          return `<td class="num ${excl ? "col-excluded" : ""}">${fmtNum(sumStations.get(st.id))}</td>`;
        }).join("")}
      </tr>
    `;
  }

  // --- Historical Water Year Daily Cumulative Comparison ---
  const WY_COLORS = {
    2027: "#0d9488", // Current NOAA SJC (bold teal)
    2026: "#f59e0b", // 2025-26 (amber - prev Oct-Dec high)
    2025: "#ef4444", // 2024-25 (red - bone-dry fall)
    2024: "#8b5cf6", // 2023-24 (violet)
    2023: "#2563eb", // 2022-23 (royal blue - monster 26.7" winter)
    2022: "#ec4899", // 2021-22 (pink)
    2021: "#94a3b8", // 2020-21 (slate)
    2020: "#10b981", // 2019-20 (emerald)
    2019: "#f97316", // 2018-19 (orange)
  };

  function wyDayToCalendarLabel(idx) {
    // Use non-leap reference Water Year (2026-10-01 + idx days)
    const d = new Date(2026, 9, 1 + idx);
    return fmtMonthDay.format(d);
  }

  function buildHouseWYCumulativeCurve() {
    // Map current Water Year daily house estimate onto Water Year day index (Oct 1 = 0)
    const hwy = state.data.historical_wy;
    if (!hwy) return [];
    const wyStartStr = `${hwy.current_wy - 1}-10-01`;
    const wyStartMs = parseLocalDate(wyStartStr);
    const byIdx = new Map();
    let maxIdx = 0;
    for (const b of state.dailyBuckets) {
      if (b.startMs < wyStartMs) continue;
      const idx = Math.min(364, Math.round((b.startMs - wyStartMs) / DAY_MS));
      const w = computeWeightedBucket(b.values).corrected ?? 0;
      byIdx.set(idx, (byIdx.get(idx) || 0) + w);
      if (idx > maxIdx) maxIdx = idx;
    }
    const curve = [];
    let run = 0;
    for (let i = 0; i <= maxIdx; i++) {
      run += byIdx.get(i) || 0;
      curve.push(run);
    }
    return curve;
  }

  function buildYearCumulativeCurve(yrObj, maxLen) {
    const curve = [];
    let run = 0;
    const limit = yrObj.is_current ? Math.min(maxLen, (yrObj.max_day_idx ?? 0) + 1) : maxLen;
    for (let i = 0; i < limit; i++) {
      run += yrObj.daily_rain[String(i)] || 0;
      curve.push(run);
    }
    return curve;
  }

  function renderWaterYearPanel() {
    const hwy = state.data.historical_wy;
    if (!hwy || !hwy.years || hwy.years.length === 0) {
      el.wyPanel.hidden = true;
      return;
    }
    el.wyPanel.hidden = false;

    const curYr = hwy.years.find((y) => y.is_current);
    const histYears = hwy.years.filter((y) => !y.is_current);
    const houseCurve = buildHouseWYCumulativeCurve();
    const houseTotal = houseCurve.length ? houseCurve[houseCurve.length - 1] : 0;
    const sjcYtd = curYr ? curYr.ytd_total : 0;
    const avgYtd = hwy.avg_ytd || 0.01;
    const pctAvg = Math.round((sjcYtd / avgYtd) * 100);
    const deltaAvg = sjcYtd - avgYtd;
    const pctFull = hwy.avg_full > 0 ? Math.round((sjcYtd / hwy.avg_full) * 100) : 0;

    // Compute rank among all years for Oct 1 -> today
    const sortedYtd = [...hwy.years].sort((a, b) => b.ytd_total - a.ytd_total);
    const rankIdx = sortedYtd.findIndex((y) => y.is_current) + 1;
    const prevBest = histYears.reduce((best, y) => (!best || y.ytd_total > best.ytd_total ? y : best), null);
    const todayCal = wyDayToCalendarLabel(hwy.current_day_idx);

    el.wyKpis.innerHTML = `
      <div class="wy-kpi is-accent">
        <div class="wy-kpi-label">Pace vs. Normal (Oct 1–${todayCal})</div>
        <div class="wy-kpi-val">${pctAvg}% of avg</div>
        <div class="wy-kpi-sub">NOAA SJC: ${sjcYtd.toFixed(2)}" vs ${avgYtd.toFixed(2)}" avg (${deltaAvg >= 0 ? "+" : ""}${deltaAvg.toFixed(2)}")</div>
      </div>
      <div class="wy-kpi">
        <div class="wy-kpi-label">Your House Est. (WU)</div>
        <div class="wy-kpi-val">${houseTotal.toFixed(2)} in</div>
        <div class="wy-kpi-sub">${state.biasCorrection ? "Bias-corrected IDW" : "Raw IDW"} thru ${todayCal}</div>
      </div>
      <div class="wy-kpi">
        <div class="wy-kpi-label">Rank (Past ${hwy.years.length} Years)</div>
        <div class="wy-kpi-val">#${rankIdx} Wettest</div>
        <div class="wy-kpi-sub">Prev high: ${prevBest ? `${prevBest.ytd_total.toFixed(2)}" (${prevBest.label})` : "—"}</div>
      </div>
      <div class="wy-kpi">
        <div class="wy-kpi-label">Share of Normal Full Year</div>
        <div class="wy-kpi-val">${pctFull}%</div>
        <div class="wy-kpi-sub">of ${hwy.avg_full.toFixed(2)}" full-yr avg (Oct–Sep)</div>
      </div>
    `;

    // Chips: House WU + 8-Yr Avg + every Water Year
    const accent = getCSSVar("--accent") || "#0284c7";
    const avgCol = getCSSVar("--chart-raw-line") || "#475569";
    const yearChipsHtml = [...hwy.years].reverse().map((y) => {
      const col = WY_COLORS[y.wy] || "#64748b";
      const active = state.wyEnabledYears.has(y.wy);
      const valTxt = y.is_current ? `${y.ytd_total.toFixed(2)}"` : `${y.ytd_total.toFixed(1)}" / ${y.full_total.toFixed(1)}"`;
      return `
        <button type="button" class="wy-chip ${active ? "is-active" : ""}" data-wy-year="${y.wy}" style="--wy-col:${col}" title="${y.label}: ${y.ytd_total.toFixed(2)} in thru ${todayCal}${y.is_current ? "" : `, ${y.full_total.toFixed(2)} in full Water Year`}">
          <span class="wy-chip-line"></span>
          <span>${y.label}${y.is_current ? " NOAA" : ""}</span>
          <span class="muted">${valTxt}</span>
        </button>
      `;
    }).join("");

    el.wyYearChips.innerHTML = `
      <span class="wy-chip is-active" style="--wy-col:${accent};cursor:default">
        <span class="wy-chip-line"></span>
        <span>2026–27 House (WU)</span>
        <span class="muted">${houseTotal.toFixed(2)}"</span>
      </span>
      <span class="wy-chip is-active" style="--wy-col:${avgCol};cursor:default">
        <span class="wy-chip-line is-dashed"></span>
        <span>${hwy.historical_year_count}-Yr Avg</span>
        <span class="muted">${hwy.avg_ytd.toFixed(1)}" / ${hwy.avg_full.toFixed(1)}"</span>
      </span>
      ${yearChipsHtml}
    `;

    el.wyYearChips.querySelectorAll("[data-wy-year]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wy = Number(btn.dataset.wyYear);
        if (state.wyEnabledYears.has(wy)) state.wyEnabledYears.delete(wy);
        else state.wyEnabledYears.add(wy);
        document.querySelectorAll("[data-wy-preset]").forEach((b) => b.classList.remove("active"));
        renderWaterYearPanel();
      });
    });

    renderWaterYearChart(houseCurve);
  }

  function renderWaterYearChart(houseCurve) {
    const hwy = state.data.historical_wy;
    if (!hwy) return;
    const { ctx, w, h } = setupCanvas(el.wyCanvas);
    const pad = { top: 18, right: 20, bottom: 32, left: 50 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    ctx.clearRect(0, 0, w, h);

    const maxDay = state.wySpan === "ytd" ? Math.max(30, hwy.current_day_idx) : 364;
    const xForDay = (idx) => pad.left + (idx / maxDay) * plotW;

    // Build visible curves
    const activeYears = hwy.years.filter((y) => state.wyEnabledYears.has(y.wy));
    const curvesByWy = new Map();
    let maxY = 1.0;

    for (const v of houseCurve.slice(0, maxDay + 1)) {
      if (v > maxY) maxY = v;
    }
    if (hwy.daily_max_cum.length) {
      for (let i = 0; i <= maxDay; i++) {
        if (hwy.daily_max_cum[i] > maxY) maxY = hwy.daily_max_cum[i];
      }
    }
    for (const y of activeYears) {
      const c = buildYearCumulativeCurve(y, maxDay + 1);
      curvesByWy.set(y.wy, c);
      const last = c.length ? c[c.length - 1] : 0;
      if (last > maxY) maxY = last;
    }

    const yMax = niceMaxY(maxY * 1.1);
    const yForVal = (v) => pad.top + plotH - (v / yMax) * plotH;

    const gridColor = getCSSVar("--chart-grid");
    const axisColor = getCSSVar("--chart-axis");
    const accent = getCSSVar("--accent");
    const avgCol = getCSSVar("--chart-raw-line");

    // 1. Horizontal gridlines & Y labels
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= 5; i++) {
      const val = (yMax / 5) * i;
      const y = yForVal(val);
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillStyle = axisColor;
      ctx.fillText(`${val.toFixed(yMax < 4 ? 1 : 0)}"`, pad.left - 8, y);
    }

    // 2. Month boundary gridlines & labels (Oct=0, Nov=31, Dec=61, Jan=92, ...)
    const monthStarts = [
      { idx: 0, lbl: "Oct" }, { idx: 31, lbl: "Nov" }, { idx: 61, lbl: "Dec" },
      { idx: 92, lbl: "Jan" }, { idx: 123, lbl: "Feb" }, { idx: 151, lbl: "Mar" },
      { idx: 182, lbl: "Apr" }, { idx: 212, lbl: "May" }, { idx: 243, lbl: "Jun" },
      { idx: 273, lbl: "Jul" }, { idx: 304, lbl: "Aug" }, { idx: 335, lbl: "Sep" },
    ];
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (const m of monthStarts) {
      if (m.idx > maxDay) continue;
      const x = xForDay(m.idx);
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, pad.top + plotH);
      ctx.stroke();
      ctx.fillStyle = axisColor;
      ctx.fillText(m.lbl, x + 4, pad.top + plotH + 8);
    }

    // 3. Historical min–max shaded envelope
    if (hwy.daily_min_cum.length && hwy.daily_max_cum.length) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= maxDay; i++) {
        const x = xForDay(i), y = yForVal(hwy.daily_max_cum[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let i = maxDay; i >= 0; i--) {
        ctx.lineTo(xForDay(i), yForVal(hwy.daily_min_cum[i]));
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(148, 163, 184, 0.13)";
      ctx.fill();
      ctx.restore();
    }

    // 4. Today vertical marker in full-year view
    if (state.wySpan === "full" && hwy.current_day_idx <= maxDay) {
      const tx = xForDay(hwy.current_day_idx);
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(tx, pad.top);
      ctx.lineTo(tx, pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.9;
      ctx.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(`Today (${wyDayToCalendarLabel(hwy.current_day_idx)})`, tx + 5, pad.top + 4);
      ctx.restore();
    }

    // 5. Historical past year curves
    for (const y of activeYears) {
      if (y.is_current) continue;
      const c = curvesByWy.get(y.wy) || [];
      if (!c.length) continue;
      ctx.save();
      ctx.strokeStyle = WY_COLORS[y.wy] || "#64748b";
      ctx.lineWidth = 1.65;
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      c.forEach((v, i) => {
        const x = xForDay(i), py = yForVal(v);
        if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 6. 8-Year Average dashed curve
    if (hwy.daily_avg_cum.length) {
      ctx.save();
      ctx.strokeStyle = avgCol;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (let i = 0; i <= maxDay; i++) {
        const x = xForDay(i), py = yForVal(hwy.daily_avg_cum[i]);
        if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 7. Current 2026-27 NOAA SJC bold teal curve
    const curYr = activeYears.find((y) => y.is_current);
    if (curYr) {
      const c = curvesByWy.get(curYr.wy) || [];
      if (c.length) {
        ctx.save();
        ctx.strokeStyle = WY_COLORS[curYr.wy] || "#0d9488";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        c.forEach((v, i) => {
          const x = xForDay(i), py = yForVal(v);
          if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
        });
        ctx.stroke();
        const lx = xForDay(c.length - 1), ly = yForVal(c[c.length - 1]);
        ctx.fillStyle = WY_COLORS[curYr.wy] || "#0d9488";
        ctx.beginPath();
        ctx.arc(lx, ly, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 8. Current 2026-27 Your House (WU) bold accent curve
    if (houseCurve.length) {
      const lim = Math.min(houseCurve.length, maxDay + 1);
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < lim; i++) {
        const x = xForDay(i), py = yForVal(houseCurve[i]);
        if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
      }
      ctx.stroke();
      const lx = xForDay(lim - 1), ly = yForVal(houseCurve[lim - 1]);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 9. Hover crosshair
    if (state.wyHoverIdx !== null && state.wyHoverIdx <= maxDay) {
      const hx = xForDay(state.wyHoverIdx);
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Baseline
    ctx.strokeStyle = getCSSVar("--border-strong");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top + plotH);
    ctx.lineTo(pad.left + plotW, pad.top + plotH);
    ctx.stroke();
  }

  function bindWaterYearInteractions() {
    el.wyCanvas.addEventListener("pointermove", (ev) => {
      const hwy = state.data && state.data.historical_wy;
      if (!hwy) return;
      const rect = el.wyCanvas.getBoundingClientRect();
      const pad = { top: 18, right: 20, bottom: 32, left: 50 };
      const plotW = rect.width - pad.left - pad.right;
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      if (x < pad.left || x > rect.width - pad.right || y < pad.top || y > rect.height - pad.bottom) {
        state.wyHoverIdx = null;
        el.wyTooltip.hidden = true;
        renderWaterYearChart(buildHouseWYCumulativeCurve());
        return;
      }

      const maxDay = state.wySpan === "ytd" ? Math.max(30, hwy.current_day_idx) : 364;
      const dayIdx = Math.max(0, Math.min(maxDay, Math.round(((x - pad.left) / plotW) * maxDay)));
      state.wyHoverIdx = dayIdx;
      const houseCurve = buildHouseWYCumulativeCurve();
      renderWaterYearChart(houseCurve);

      const calLbl = wyDayToCalendarLabel(dayIdx);
      const avgV = hwy.daily_avg_cum[dayIdx] ?? 0;
      const houseV = dayIdx < houseCurve.length ? houseCurve[dayIdx] : null;
      const activeYears = [...hwy.years].reverse().filter((yr) => state.wyEnabledYears.has(yr.wy));

      const rows = activeYears.map((yr) => {
        const c = buildYearCumulativeCurve(yr, dayIdx + 1);
        const v = dayIdx < c.length ? c[dayIdx] : null;
        if (v === null) return "";
        const col = WY_COLORS[yr.wy] || "#64748b";
        const pct = yr.is_current && avgV > 0.05 ? ` (${Math.round((v / avgV) * 100)}%)` : "";
        return `
          <div class="tt-row" style="${yr.is_current ? "font-weight:700" : ""}">
            <span class="tt-name"><span class="tt-dot" style="background:${col}"></span>${yr.label}${yr.is_current ? " NOAA" : ""}</span>
            <span>${v.toFixed(2)}"${pct}</span>
          </div>
        `;
      }).join("");

      el.wyTooltip.innerHTML = `
        <div class="tt-title"><span>Thru ${calLbl}</span><span style="opacity:0.7">Day ${dayIdx + 1}</span></div>
        ${houseV !== null ? `<div class="tt-row tt-hero"><span>2026–27 House (WU)</span><span>${houseV.toFixed(2)}"</span></div>` : ""}
        <div class="tt-row"><span>${hwy.historical_year_count}-Yr Average</span><span>${avgV.toFixed(2)}"</span></div>
        ${rows ? `<div class="tt-divider"></div>${rows}` : ""}
      `;
      el.wyTooltip.hidden = false;

      const ttW = el.wyTooltip.offsetWidth;
      const ttH = el.wyTooltip.offsetHeight;
      let left = x + 16;
      if (left + ttW > rect.width - 10) left = x - ttW - 16;
      left = Math.max(8, left);
      const top = Math.min(Math.max(8, y - 20), rect.height - ttH - 8);
      el.wyTooltip.style.left = `${left}px`;
      el.wyTooltip.style.top = `${top}px`;
    });

    el.wyCanvas.addEventListener("pointerleave", () => {
      state.wyHoverIdx = null;
      el.wyTooltip.hidden = true;
      renderWaterYearChart(buildHouseWYCumulativeCurve());
    });

    document.querySelectorAll("[data-wy-span]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.wySpan = btn.dataset.wySpan;
        document.querySelectorAll("[data-wy-span]").forEach((b) => b.classList.toggle("active", b === btn));
        renderWaterYearPanel();
      });
    });

    document.querySelectorAll("[data-wy-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hwy = state.data && state.data.historical_wy;
        if (!hwy) return;
        document.querySelectorAll("[data-wy-preset]").forEach((b) => b.classList.toggle("active", b === btn));
        if (btn.dataset.wyPreset === "all") {
          state.wyEnabledYears = new Set(hwy.years.map((y) => y.wy));
        } else {
          state.wyEnabledYears = new Set([hwy.current_wy, 2026, 2025, 2024, 2023]);
        }
        renderWaterYearPanel();
      });
    });
  }

  // --- Diagnostics Modal ---
  function renderDiagnosticsModal() {
    el.diagAnchors.textContent = state.data.anchor_station_ids.join(", ");
    el.diagTbody.innerHTML = state.data.stations.map((st) => {
      const d = st.diagnostics;
      const c = st.calibration;
      const curMult = Object.prototype.hasOwnProperty.call(state.customMultipliers, st.id)
        ? state.customMultipliers[st.id]
        : c.correction_multiplier;
      const corrTotal = c.season_raw_total * curMult;

      const reasonHtml = st.is_reference
        ? `<span class="badge badge-blue">NOAA Ref</span> ${st.notes}`
        : (d.anomaly_reasons.length > 0
          ? `<span class="badge badge-bad">Excluded</span> ${d.anomaly_reasons.join("; ")}`
          : `<span class="badge badge-good">Clean</span> ${st.notes}`);

      return `
        <tr>
          <td>
            <span class="tt-dot" style="display:inline-block;background:${st.color};margin-right:6px"></span>
            <a class="station-link" href="${st.url}" target="_blank" rel="noopener">${st.id}</a>
            <div class="muted" style="font-size:0.72rem">${st.name}</div>
          </td>
          <td class="num">${st.distance_mi.toFixed(2)} mi ${st.bearing}</td>
          <td style="white-space:normal;max-width:170px">${st.hardware}</td>
          <td class="num">${st.coverage_pct.toFixed(0)}%</td>
          <td class="num">${d.r2.toFixed(3)}</td>
          <td class="num">${c.bias_pct >= 0 ? "+" : ""}${c.bias_pct.toFixed(1)}%</td>
          <td class="num">
            <input type="number" class="mult-input" data-mult-id="${st.id}" min="0.25" max="3.00" step="0.01" value="${curMult.toFixed(2)}">
          </td>
          <td class="num">${c.season_raw_total.toFixed(2)}"</td>
          <td class="num"><strong>${corrTotal.toFixed(2)}"</strong></td>
          <td style="white-space:normal;min-width:180px;font-size:0.74rem">${reasonHtml}</td>
        </tr>
      `;
    }).join("");

    el.diagTbody.querySelectorAll("input[data-mult-id]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const v = parseFloat(inp.value);
        if (!Number.isNaN(v) && v >= 0.25 && v <= 3.0) {
          state.customMultipliers[inp.dataset.multId] = v;
          renderAll();
          renderDiagnosticsModal();
        }
      });
    });
  }

  // --- CSV Export ---
  function exportCurrentCSV() {
    const cols = getVisibleTableStations();
    const rows = getFilteredDailyRows();
    const header = ["date", "house_est_corrected_in", "house_est_raw_in", ...cols.map((s) => `${s.id}_${state.cellMode}`)];
    const lines = [header.join(",")];
    for (const r of rows) {
      const vals = cols.map((st) => {
        const v = r.values[st.id];
        if (v === null || v === undefined) return "";
        const m = getMultiplier(st);
        return (state.cellMode === "corrected" ? v * m : v).toFixed(3);
      });
      lines.push([r.date, r.houseCorr.toFixed(3), r.houseRaw.toFixed(3), ...vals].join(","));
    }
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `capo-beach-rainfall-${state.tableFilter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- Zoom & Pan & Drag-Selection Interactions ---
  function clampViewport(s, e) {
    const minSpan = 2 * HOUR_MS;
    const totalSpan = state.maxTime - state.minTime;
    let span = Math.max(minSpan, Math.min(totalSpan, e - s));
    let ns = s;
    let ne = s + span;
    if (ns < state.minTime) {
      ns = state.minTime;
      ne = ns + span;
    }
    if (ne > state.maxTime) {
      ne = state.maxTime;
      ns = Math.max(state.minTime, ne - span);
    }
    state.viewStart = ns;
    state.viewEnd = ne;
  }

  function zoomAround(factor, anchorMs) {
    const leftSpan = anchorMs - state.viewStart;
    const rightSpan = state.viewEnd - anchorMs;
    clampViewport(anchorMs - leftSpan * factor, anchorMs + rightSpan * factor);
    document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
    renderChartAndMinimap();
  }

  function snapSelectionTime(ms, isEnd) {
    const res = getActiveResolution();
    if (res === "subhourly") {
      const step = state.subhourlyIntervalMin * 60 * 1000;
      const floored = Math.floor(ms / step) * step;
      return isEnd ? floored + step : floored;
    }
    if (res === "hourly") {
      const d = new Date(ms);
      d.setMinutes(0, 0, 0);
      return isEnd ? d.getTime() + HOUR_MS : d.getTime();
    }
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return isEnd ? d.getTime() + DAY_MS : d.getTime();
  }

  function bindChartInteractions() {
    let dragMode = null; // "select" | "pan"
    let dragStartX = 0;
    let dragStartTime = 0;
    let panInitStart = 0;
    let panInitEnd = 0;
    let moved = false;

    el.mainCanvas.addEventListener("pointerdown", (ev) => {
      const rect = el.mainCanvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const plotW = rect.width - PAD.left - PAD.right;
      if (x < PAD.left || x > rect.width - PAD.right) return;

      el.mainCanvas.setPointerCapture(ev.pointerId);
      dragStartX = x;
      dragStartTime = xToTime(x, plotW);
      moved = false;

      if (ev.shiftKey || ev.button === 1) {
        dragMode = "pan";
        panInitStart = state.viewStart;
        panInitEnd = state.viewEnd;
        el.chartStage.classList.add("is-panning");
      } else {
        dragMode = "select";
      }
    });

    el.mainCanvas.addEventListener("pointermove", (ev) => {
      const rect = el.mainCanvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const plotW = rect.width - PAD.left - PAD.right;

      if (!dragMode) {
        updateTooltip(ev.clientX, ev.clientY);
        return;
      }

      if (Math.abs(x - dragStartX) > 4) moved = true;
      el.tooltip.hidden = true;

      if (dragMode === "pan") {
        const dtMs = ((dragStartX - x) / plotW) * (panInitEnd - panInitStart);
        clampViewport(panInitStart + dtMs, panInitEnd + dtMs);
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
        renderChartAndMinimap();
      } else if (dragMode === "select" && moved) {
        const curTime = xToTime(Math.max(PAD.left, Math.min(rect.width - PAD.right, x)), plotW);
        const rawStart = Math.min(dragStartTime, curTime);
        const rawEnd = Math.max(dragStartTime, curTime);
        const sSnap = Math.max(state.minTime, snapSelectionTime(rawStart, false));
        const eSnap = Math.min(state.maxTime, snapSelectionTime(rawEnd, true));
        state.selection = [sSnap, Math.max(sSnap + HOUR_MS, eSnap)];
        renderMainChart();
        renderSelectionPanel();
      }
    });

    const endDrag = () => {
      if (!dragMode) return;
      if (dragMode === "select" && !moved && state.selection) {
        // Simple click clears selection
        state.selection = null;
        renderAll();
      } else if (dragMode === "select" && moved) {
        renderDailyTable();
      }
      dragMode = null;
      el.chartStage.classList.remove("is-panning");
    };

    el.mainCanvas.addEventListener("pointerup", endDrag);
    el.mainCanvas.addEventListener("pointercancel", endDrag);
    el.mainCanvas.addEventListener("pointerleave", () => {
      if (!dragMode) {
        state.hoverBucket = null;
        el.tooltip.hidden = true;
        renderMainChart();
      }
    });

    // Minimap scrub/pan
    let mmDrag = null; // "move" | "left" | "right"
    let mmStartX = 0;
    let mmInitStart = 0;
    let mmInitEnd = 0;

    el.minimapCanvas.addEventListener("pointerdown", (ev) => {
      const rect = el.minimapCanvas.getBoundingClientRect();
      const padX = 8;
      const plotW = rect.width - padX * 2;
      const x = ev.clientX - rect.left;
      const totalSpan = state.maxTime - state.minTime;
      const vx1 = padX + ((state.viewStart - state.minTime) / totalSpan) * plotW;
      const vx2 = padX + ((state.viewEnd - state.minTime) / totalSpan) * plotW;

      el.minimapCanvas.setPointerCapture(ev.pointerId);
      mmStartX = x;
      mmInitStart = state.viewStart;
      mmInitEnd = state.viewEnd;

      if (Math.abs(x - vx1) < 10) mmDrag = "left";
      else if (Math.abs(x - vx2) < 10) mmDrag = "right";
      else if (x >= vx1 && x <= vx2) mmDrag = "move";
      else {
        // Click outside viewport jumps viewport centered on click
        const clickMs = state.minTime + ((x - padX) / plotW) * totalSpan;
        const half = (state.viewEnd - state.viewStart) / 2;
        clampViewport(clickMs - half, clickMs + half);
        mmDrag = "move";
        mmInitStart = state.viewStart;
        mmInitEnd = state.viewEnd;
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
        renderChartAndMinimap();
      }
    });

    el.minimapCanvas.addEventListener("pointermove", (ev) => {
      if (!mmDrag) return;
      const rect = el.minimapCanvas.getBoundingClientRect();
      const plotW = rect.width - 16;
      const dxMs = ((ev.clientX - rect.left - mmStartX) / plotW) * (state.maxTime - state.minTime);

      if (mmDrag === "move") {
        clampViewport(mmInitStart + dxMs, mmInitEnd + dxMs);
      } else if (mmDrag === "left") {
        const ns = Math.min(mmInitEnd - 6 * HOUR_MS, Math.max(state.minTime, mmInitStart + dxMs));
        state.viewStart = ns;
      } else if (mmDrag === "right") {
        const ne = Math.max(mmInitStart + 6 * HOUR_MS, Math.min(state.maxTime, mmInitEnd + dxMs));
        state.viewEnd = ne;
      }
      document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
      renderChartAndMinimap();
    });

    el.minimapCanvas.addEventListener("pointerup", () => { mmDrag = null; });
    el.minimapCanvas.addEventListener("pointercancel", () => { mmDrag = null; });
  }

  // --- Refresh Server Integration ---
  async function checkRefreshServer() {
    if (window.location.protocol === "file:") {
      el.refreshStatusText.textContent = "Opened as a static local file. Start the local Python server (python3 scripts/serve.py) to enable 1-click live refreshes.";
      el.refreshLiveControls.hidden = true;
      return;
    }
    try {
      const resp = await fetch("/api/status");
      if (!resp.ok) throw new Error("No API");
      const info = await resp.json();
      el.refreshLiveControls.hidden = false;
      el.refreshStatusText.textContent = info.has_api_key
        ? "Local server connected · WU_API_KEY detected in .env/environment."
        : "Local server connected · Enter your WU PWS API key below (or save WU_API_KEY in .env).";
    } catch {
      el.refreshStatusText.textContent = "Static server detected. Run python3 scripts/serve.py to enable live API refreshes.";
      el.refreshLiveControls.hidden = true;
    }
  }

  async function triggerLiveRefresh(mode) {
    el.refreshResult.hidden = false;
    el.refreshResult.className = "refresh-result";
    el.refreshResult.textContent = mode === "backfill_hourly"
      ? "Downloading full-season hourly history for all 10 stations…"
      : "Downloading latest 7-day hourly + live observations for all 10 stations…";

    try {
      const resp = await fetch("/api/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          apiKey: el.inputApiKey.value.trim() || undefined,
        }),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${resp.status}`);
      }
      ingestDataset(json.data, true);
      el.refreshResult.className = "refresh-result is-ok";
      el.refreshResult.textContent = "Updated all 10 stations and recalculated calibration successfully!";
    } catch (err) {
      el.refreshResult.className = "refresh-result is-err";
      el.refreshResult.textContent = err.message;
    }
  }

  // --- Global UI Event Bindings ---
  function bindControls() {
    el.toggleBias.addEventListener("change", () => {
      state.biasCorrection = el.toggleBias.checked;
      renderAll();
    });

    el.toggleExclude.addEventListener("change", () => {
      state.autoExcludeFaulty = el.toggleExclude.checked;
      renderAll();
    });

    // Station presets (preserve NOAA selection state)
    document.querySelectorAll("[data-station-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.stationPreset;
        document.querySelectorAll("[data-station-preset]").forEach((b) => b.classList.toggle("active", b === btn));
        const wuStations = state.data.stations.filter((s) => !s.is_reference);
        const keptNoaa = state.data.stations.filter((s) => s.is_reference && state.selectedIds.has(s.id)).map((s) => s.id);
        let picked = [];
        if (p === "recommended") {
          picked = wuStations.filter((s) => s.calibration.default_included).map((s) => s.id);
        } else if (p === "anchors") {
          picked = state.data.anchor_station_ids;
        } else if (p === "davis") {
          picked = ["KCACAPIS62", "KCASANCL97", "KCADANAP62"];
        } else if (p === "all") {
          picked = wuStations.map((s) => s.id);
        } else if (p === "none") {
          picked = [];
        }
        state.selectedIds = new Set([...picked, ...keptNoaa]);
        renderAll();
      });
    });

    document.getElementById("btn-noaa-all").addEventListener("click", () => {
      state.data.stations.filter((s) => s.is_reference).forEach((s) => state.selectedIds.add(s.id));
      renderAll();
    });

    document.getElementById("btn-noaa-none").addEventListener("click", () => {
      state.data.stations.filter((s) => s.is_reference).forEach((s) => state.selectedIds.delete(s.id));
      renderAll();
    });

    // Range presets
    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => applyRangePreset(btn.dataset.range));
    });

    // Resolution toggles
    document.querySelectorAll("[data-res]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.resolutionMode = btn.dataset.res;
        document.querySelectorAll("[data-res]").forEach((b) => b.classList.toggle("active", b === btn));
        if (state.resolutionMode === "subhourly") {
          const hasSubInView = state.subhourlyBuckets.some(
            (b) => b.kind === "subhourly" && b.endMs > state.viewStart && b.startMs < state.viewEnd
          );
          if (!hasSubInView || (state.viewEnd - state.viewStart) > 48 * HOUR_MS) {
            applyRangePreset("last-24h", false);
          }
        }
        renderChartAndMinimap();
      });
    });

    // Display mode toggles
    document.querySelectorAll("[data-display]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.displayMode = btn.dataset.display;
        document.querySelectorAll("[data-display]").forEach((b) => b.classList.toggle("active", b === btn));
        el.wrapHistAvg.hidden = state.displayMode !== "cumulative";
        renderChartAndMinimap();
      });
    });

    el.toggleHistAvg.addEventListener("change", () => {
      state.showHistAvgInCum = el.toggleHistAvg.checked;
      renderChartAndMinimap();
    });

    // Zoom buttons
    document.getElementById("btn-zoom-in").addEventListener("click", () => {
      zoomAround(0.6, (state.viewStart + state.viewEnd) / 2);
    });
    document.getElementById("btn-zoom-out").addEventListener("click", () => {
      zoomAround(1.65, (state.viewStart + state.viewEnd) / 2);
    });
    document.getElementById("btn-zoom-reset").addEventListener("click", () => applyRangePreset("year"));

    // Selection actions
    document.getElementById("btn-sel-zoom").addEventListener("click", () => {
      if (!state.selection) return;
      const pad = Math.max(HOUR_MS, (state.selection[1] - state.selection[0]) * 0.08);
      clampViewport(state.selection[0] - pad, state.selection[1] + pad);
      document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
      renderChartAndMinimap();
    });

    document.getElementById("btn-sel-filter-table").addEventListener("click", () => {
      if (!state.selection) return;
      state.tableFilter = "selection";
      updateTableFilterButtons();
      renderDailyTable();
      const zipTbl = document.getElementById("zippie-daily-table");
      if (zipTbl) zipTbl.open = true;
      document.getElementById("daily-table").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    document.getElementById("btn-sel-clear").addEventListener("click", () => {
      state.selection = null;
      renderAll();
    });

    // Table controls
    document.querySelectorAll("[data-table-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tableFilter = btn.dataset.tableFilter;
        updateTableFilterButtons();
        renderDailyTable();
      });
    });

    document.querySelectorAll("[data-cell-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.cellMode = btn.dataset.cellMode;
        document.querySelectorAll("[data-cell-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderDailyTable();
      });
    });

    el.toggleAllCols.addEventListener("change", () => {
      state.showAllCols = el.toggleAllCols.checked;
      renderDailyTable();
    });

    document.getElementById("btn-export-csv").addEventListener("click", exportCurrentCSV);

    // Storm Size Distribution controls
    document.querySelectorAll("[data-storm-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.stormFilter = btn.dataset.stormFilter;
        document.querySelectorAll("[data-storm-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderStormPanel();
      });
    });

    const btnClearGrade = document.getElementById("btn-clear-storm-grade");
    if (btnClearGrade) {
      btnClearGrade.addEventListener("click", () => {
        state.stormGradeFilter = null;
        renderStormPanel();
      });
    }

    const btnExportStorms = document.getElementById("btn-export-storms-csv");
    if (btnExportStorms) {
      btnExportStorms.addEventListener("click", exportStormsCSV);
    }

    // Modals
    document.getElementById("btn-diagnostics").addEventListener("click", () => {
      renderDiagnosticsModal();
      el.diagDialog.showModal();
    });

    document.getElementById("btn-reset-multipliers").addEventListener("click", () => {
      state.customMultipliers = {};
      renderAll();
      renderDiagnosticsModal();
    });

    document.getElementById("btn-refresh").addEventListener("click", () => {
      el.refreshResult.hidden = true;
      checkRefreshServer();
      el.refreshDialog.showModal();
    });

    document.getElementById("btn-run-noaa").addEventListener("click", () => triggerLiveRefresh("noaa"));
    document.getElementById("btn-run-incremental").addEventListener("click", () => triggerLiveRefresh("incremental"));
    document.getElementById("btn-run-backfill").addEventListener("click", () => triggerLiveRefresh("backfill_hourly"));

    document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById(btn.dataset.closeDialog).close();
      });
    });

    // Close modals on backdrop click
    [el.diagDialog, el.refreshDialog].forEach((dlg) => {
      dlg.addEventListener("click", (ev) => {
        if (ev.target === dlg) dlg.close();
      });
    });

    // Theme toggle
    document.getElementById("btn-theme").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("capo-rain-theme", next);
      renderChartAndMinimap();
      renderWaterYearPanel();
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && state.selection && !el.diagDialog.open && !el.refreshDialog.open) {
        state.selection = null;
        renderAll();
      }
    });

    // Responsive chart redraw
    const ro = new ResizeObserver(() => {
      if (!state.data) return;
      renderChartAndMinimap();
      if (state.data.historical_wy) {
        renderWaterYearChart(buildHouseWYCumulativeCurve());
      }
    });
    ro.observe(el.chartStage);
    ro.observe(el.minimapStage);
    ro.observe(el.wyStage);
  }

  // --- Storm Size Distribution & Grade 1-5 Catalog ---
  const STORM_GRADES = [
    { grade: 1, name: "Trace / Sprinkle", shortName: "Trace", range: "< 0.25\"", min: 0.0, max: 0.25, color: "#64748b", desc: "Brief coastal shower or light drizzle" },
    { grade: 2, name: "Light Storm", shortName: "Light", range: "0.25–0.74\"", min: 0.25, max: 0.75, color: "#14b8a6", desc: "Passing frontal band; wets soil" },
    { grade: 3, name: "Moderate Storm", shortName: "Moderate", range: "0.75–1.49\"", min: 0.75, max: 1.50, color: "#38bdf8", desc: "Classic SoCal 1–3 day rainstorm" },
    { grade: 4, name: "Heavy Storm", shortName: "Heavy", range: "1.50–2.99\"", min: 1.50, max: 3.00, color: "#f59e0b", desc: "Strong Pacific storm; runoff & ponding" },
    { grade: 5, name: "Major / AR", shortName: "Major / AR", range: "≥ 3.00\"", min: 3.00, max: Infinity, color: "#f43f5e", desc: "Atmospheric River / multi-day deluge" },
  ];

  function classifyStormGrade(totalIn) {
    const rounded = Math.round(totalIn * 100) / 100;
    for (let i = STORM_GRADES.length - 1; i >= 0; i--) {
      if (rounded >= STORM_GRADES[i].min) return STORM_GRADES[i];
    }
    return STORM_GRADES[0];
  }

  function computeNoaaClimatologyDist(multiDayOnly) {
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const compCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let total = 0;
    let compYears = 0;
    const hwy = state.data && state.data.historical_wy;
    if (!hwy || !hwy.years) return { counts, total, compCounts, compYears: 1 };
    for (const yr of hwy.years) {
      const isCompleted = !yr.is_current;
      if (isCompleted) compYears++;
      const dr = yr.daily_rain || {};
      let runDays = 0;
      let runSum = 0;
      for (let dIdx = 0; dIdx <= 366; dIdx++) {
        const v = Number(dr[String(dIdx)] || 0);
        if (v >= 0.02) {
          runDays++;
          runSum += v;
        } else if (runDays > 0) {
          if (!multiDayOnly || runDays >= 2) {
            const g = classifyStormGrade(runSum).grade;
            counts[g]++;
            if (isCompleted) compCounts[g]++;
            total++;
          }
          runDays = 0;
          runSum = 0;
        }
      }
      if (runDays > 0 && (!multiDayOnly || runDays >= 2)) {
        const g = classifyStormGrade(runSum).grade;
        counts[g]++;
        if (isCompleted) compCounts[g]++;
        total++;
      }
    }
    return { counts, total, compCounts, compYears: Math.max(1, compYears) };
  }

  function detectStormEvents() {
    if (!state.data || !state.dailyBuckets.length) return [];
    const hourlyByDate = new Map();
    for (const hb of state.hourlyBuckets) {
      if (hb.kind !== "hourly") continue;
      const est = computeWeightedBucket(hb.values);
      if (!hourlyByDate.has(hb.date)) hourlyByDate.set(hb.date, []);
      hourlyByDate.get(hb.date).push({ ...hb, ts: hb.key, houseCorr: est.corrected || 0, houseRaw: est.raw || 0 });
    }

    const runs = [];
    let cur = [];
    for (const db of state.dailyBuckets) {
      const est = computeWeightedBucket(db.values);
      const hc = est.corrected || 0;
      const hr = est.raw || 0;
      const dayRec = { ...db, houseCorr: hc, houseRaw: hr };
      if (hc >= 0.02) {
        cur.push(dayRec);
      } else if (cur.length > 0) {
        runs.push(cur);
        cur = [];
      }
    }
    if (cur.length > 0) runs.push(cur);

    return runs.map((days) => {
      const first = days[0];
      const last = days[days.length - 1];
      let totalCorr = 0;
      let totalRaw = 0;
      let peakDayIn = 0;
      let peakDayDate = first.date;
      let noaaSum = 0;
      let noaaObs = 0;
      let allHourly = true;
      let elapsedHours = 0;
      const stormHours = [];

      for (const d of days) {
        totalCorr += d.houseCorr;
        totalRaw += d.houseRaw;
        if (d.houseCorr > peakDayIn) {
          peakDayIn = d.houseCorr;
          peakDayDate = d.date;
        }
        const nv = d.values ? d.values["US1CAOR0070"] : null;
        if (nv !== null && nv !== undefined) {
          noaaSum += nv;
          noaaObs++;
        }
        const hrs = hourlyByDate.get(d.date) || [];
        if (d.hasHourly && hrs.length > 0) {
          elapsedHours += hrs.length;
          stormHours.push(...hrs);
        } else {
          allHourly = false;
          elapsedHours += 24;
        }
      }

      const wetHoursList = stormHours.filter((h) => h.houseCorr >= 0.005);
      const wetHours = allHourly ? wetHoursList.length : 0;
      let peakHourIn = 0;
      let peakHourTs = null;
      for (const h of stormHours) {
        if (h.houseCorr > peakHourIn) {
          peakHourIn = h.houseCorr;
          peakHourTs = h.ts;
        }
      }

      const avgWetInHr = allHourly && wetHours > 0 ? totalCorr / wetHours : null;
      const avgSpanInHr = elapsedHours > 0 ? totalCorr / elapsedHours : 0;
      const lastHrs = hourlyByDate.get(last.date) || [];
      const endMs = allHourly && lastHrs.length > 0 && last.date === state.data.date_range.end
        ? lastHrs[lastHrs.length - 1].endMs
        : last.endMs;
      const gradeInfo = classifyStormGrade(totalCorr);

      return {
        startDate: first.date,
        endDate: last.date,
        startMs: first.startMs,
        endMs,
        daysCount: days.length,
        totalCorr,
        totalRaw,
        peakDayIn,
        peakDayDate,
        hasHourly: allHourly,
        wetHours,
        elapsedHours,
        avgWetInHr,
        avgSpanInHr,
        avgSortVal: avgWetInHr !== null ? avgWetInHr : avgSpanInHr,
        peakHourIn: allHourly ? peakHourIn : null,
        peakHourTs,
        noaaSjcIn: noaaObs > 0 ? noaaSum : null,
        grade: gradeInfo.grade,
        gradeInfo,
      };
    });
  }

  function formatStormDateRange(startDate, endDate) {
    const s = new Date(parseLocalDate(startDate));
    const e = new Date(parseLocalDate(endDate));
    if (startDate === endDate) {
      return fmtDateYear.format(s);
    }
    if (s.getFullYear() === e.getFullYear()) {
      return `${fmtMonthDay.format(s)} – ${fmtMonthDay.format(e)}, ${e.getFullYear()}`;
    }
    return `${fmtMonthDay.format(s)}, ${s.getFullYear()} – ${fmtMonthDay.format(e)}, ${e.getFullYear()}`;
  }

  function getFilteredStorms(allStorms) {
    let list = allStorms;
    if (state.stormFilter === "multiday") {
      list = list.filter((s) => s.daysCount >= 2);
    } else if (state.stormFilter === "hourly") {
      list = list.filter((s) => s.hasHourly);
    }
    return list;
  }

  function renderStormPanel() {
    if (!el.stormDistGrid || !state.data) return;
    const allStorms = detectStormEvents();
    const multiCount = allStorms.filter((s) => s.daysCount >= 2).length;
    const hourlyCount = allStorms.filter((s) => s.hasHourly).length;
    if (el.btnStormAll) el.btnStormAll.textContent = `All Storms (${allStorms.length})`;
    if (el.btnStormMulti) el.btnStormMulti.textContent = `Multi-Day 2+d (${multiCount})`;
    if (el.btnStormHourly) el.btnStormHourly.textContent = `Hourly Oct–Now (${hourlyCount})`;

    const scopeStorms = getFilteredStorms(allStorms);
    const clim = computeNoaaClimatologyDist(state.stormFilter === "multiday");
    const scopeCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const s of scopeStorms) scopeCounts[s.grade]++;

    el.stormDistGrid.innerHTML = STORM_GRADES.map((g) => {
      const cnt = scopeCounts[g.grade];
      const pct = scopeStorms.length > 0 ? (cnt / scopeStorms.length) * 100 : 0;
      const climCnt = clim.counts[g.grade] || 0;
      const climPct = clim.total > 0 ? (climCnt / clim.total) * 100 : 0;
      const expPerYr = (clim.compCounts[g.grade] || 0) / clim.compYears;
      const isSel = state.stormGradeFilter === g.grade;
      return `
        <button type="button" class="storm-grade-card ${isSel ? "is-selected" : ""}" data-grade-pick="${g.grade}" style="--grade-color:${g.color}" title="${g.desc}. Expected ~${expPerYr.toFixed(1)} storms/yr (8-yr NOAA avg). Click to filter table to Grade ${g.grade}.">
          <div class="storm-grade-top">
            <span class="storm-grade-pill">Grade ${g.grade}</span>
            <span class="storm-grade-range">${g.range}</span>
          </div>
          <div class="storm-grade-name">${g.name}</div>
          <div class="storm-grade-stat">
            <span class="storm-grade-count">${cnt}</span>
            <span class="storm-grade-exp">Exp: <strong>${expPerYr.toFixed(1)}/yr</strong></span>
          </div>
          <div class="storm-bars">
            <div class="storm-bar-row">
              <span class="storm-bar-lbl">12 Mo</span>
              <span class="storm-bar-track"><span class="storm-bar-fill" style="width:${Math.min(100, pct).toFixed(1)}%"></span></span>
              <span>${pct.toFixed(0)}%</span>
            </div>
            <div class="storm-bar-row">
              <span class="storm-bar-lbl">9-Yr</span>
              <span class="storm-bar-track"><span class="storm-bar-fill is-clim" style="width:${Math.min(100, climPct).toFixed(1)}%"></span></span>
              <span>${climPct.toFixed(0)}%</span>
            </div>
          </div>
        </button>
      `;
    }).join("");

    el.stormDistGrid.querySelectorAll("[data-grade-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const g = Number(btn.dataset.gradePick);
        state.stormGradeFilter = state.stormGradeFilter === g ? null : g;
        renderStormPanel();
      });
    });

    let rows = scopeStorms;
    if (state.stormGradeFilter !== null) {
      rows = rows.filter((s) => s.grade === state.stormGradeFilter);
      const gi = STORM_GRADES.find((x) => x.grade === state.stormGradeFilter);
      el.stormFilterBar.hidden = false;
      el.stormFilterLabel.innerHTML = `Showing <strong>${rows.length}</strong> Grade ${gi.grade} (${gi.name}, ${gi.range}) storm${rows.length === 1 ? "" : "s"}.`;
    } else {
      el.stormFilterBar.hidden = true;
    }

    const { key, dir } = state.stormSort;
    const mul = dir === "asc" ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      if (key === "date") return a.startDate.localeCompare(b.startDate) * mul;
      if (key === "grade") return ((a.grade - b.grade) || (a.totalCorr - b.totalCorr)) * mul;
      if (key === "days") return ((a.daysCount - b.daysCount) || (a.wetHours - b.wetHours)) * mul;
      if (key === "total") return (a.totalCorr - b.totalCorr) * mul;
      if (key === "avg") return (a.avgSortVal - b.avgSortVal) * mul;
      if (key === "peak") return ((a.peakHourIn || 0) - (b.peakHourIn || 0)) * mul;
      return 0;
    });

    const sortInd = (k) => (state.stormSort.key === k ? (state.stormSort.dir === "asc" ? " ▲" : " ▼") : "");
    el.stormThead.innerHTML = `
      <tr>
        <th class="sortable" data-storm-sort="grade">Grade (1–5)${sortInd("grade")}</th>
        <th class="sortable" data-storm-sort="date" style="text-align:left">Storm Window${sortInd("date")}</th>
        <th class="sortable num" data-storm-sort="days">Duration${sortInd("days")}</th>
        <th class="sortable num" data-storm-sort="total">Total (House Est.)${sortInd("total")}</th>
        <th class="num">Raw IDW</th>
        <th class="sortable num" data-storm-sort="avg" title="Wet-hour average intensity for hourly storms (plus overall storm-span average below)">Avg in/hr${sortInd("avg")}</th>
        <th class="sortable num" data-storm-sort="peak">Peak Hour${sortInd("peak")}</th>
        <th class="num">Peak Day</th>
        <th class="num">NOAA SJC (3.5 mi)</th>
      </tr>
    `;

    el.stormThead.querySelectorAll("[data-storm-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.stormSort;
        if (state.stormSort.key === k) {
          state.stormSort.dir = state.stormSort.dir === "desc" ? "asc" : "desc";
        } else {
          state.stormSort = { key: k, dir: "desc" };
        }
        renderStormPanel();
      });
    });

    const maxTot = Math.max(0.5, ...allStorms.map((s) => s.totalCorr));
    if (rows.length === 0) {
      el.stormTbody.innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:18px">No storms match this filter.</td></tr>`;
      el.stormTfoot.innerHTML = "";
      return;
    }

    el.stormTbody.innerHTML = rows.map((s) => {
      const pctBar = Math.min(100, (s.totalCorr / maxTot) * 100).toFixed(1);
      const hrBadge = s.hasHourly ? `<span class="badge badge-blue" style="margin-left:6px;font-size:0.65rem;padding:1px 5px">1h</span>` : "";
      const durSub = s.hasHourly ? `${s.wetHours} wet hr${s.wetHours === 1 ? "" : "s"}` : "daily only";
      const avgMain = s.avgWetInHr !== null ? `${s.avgWetInHr.toFixed(3)} in/hr` : `${s.avgSpanInHr.toFixed(3)} in/hr*`;
      const avgSub = s.avgWetInHr !== null
        ? `${s.avgSpanInHr.toFixed(3)}/hr over ${s.elapsedHours}h span`
        : `${s.elapsedHours}h daily avg (pre-Oct)`;
      const peakHrHtml = s.peakHourIn !== null
        ? `<div class="storm-cell-main">${s.peakHourIn.toFixed(2)}"/hr</div><div class="storm-cell-sub">${s.peakHourTs ? fmtDateTime.format(new Date(parseLocalHour(s.peakHourTs))) : ""}</div>`
        : `<span class="muted">—</span>`;
      const peakDayFmt = fmtMonthDay.format(new Date(parseLocalDate(s.peakDayDate)));
      const noaaHtml = s.noaaSjcIn !== null ? `${s.noaaSjcIn.toFixed(2)}"` : `<span class="muted">—</span>`;

      return `
        <tr data-storm-start="${s.startMs}" data-storm-end="${s.endMs}" data-storm-hr="${s.hasHourly ? "1" : "0"}" title="Click to zoom chart to ${formatStormDateRange(s.startDate, s.endDate)}">
          <td>
            <span class="storm-grade-pill" style="--grade-color:${s.gradeInfo.color}">G${s.grade} · ${s.gradeInfo.shortName}</span>
          </td>
          <td style="text-align:left">
            <span class="storm-cell-main">${formatStormDateRange(s.startDate, s.endDate)}</span>${hrBadge}
          </td>
          <td class="num">
            <div class="storm-cell-main">${s.daysCount} day${s.daysCount === 1 ? "" : "s"}</div>
            <div class="storm-cell-sub">${durSub}</div>
          </td>
          <td class="num">
            <div class="storm-tot-wrap">
              <span class="storm-tot-bar" style="--grade-color:${s.gradeInfo.color}"><span style="width:${pctBar}%"></span></span>
              <span class="storm-cell-main">${s.totalCorr.toFixed(2)}"</span>
            </div>
          </td>
          <td class="num muted">${s.totalRaw.toFixed(2)}"</td>
          <td class="num">
            <div class="storm-cell-main">${avgMain}</div>
            <div class="storm-cell-sub">${avgSub}</div>
          </td>
          <td class="num">${peakHrHtml}</td>
          <td class="num">
            <div class="storm-cell-main">${s.peakDayIn.toFixed(2)}"</div>
            <div class="storm-cell-sub">${peakDayFmt}</div>
          </td>
          <td class="num">${noaaHtml}</td>
        </tr>
      `;
    }).join("");

    el.stormTbody.querySelectorAll("tr[data-storm-start]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const sMs = Number(tr.dataset.stormStart);
        const eMs = Number(tr.dataset.stormEnd);
        const hasHr = tr.dataset.stormHr === "1";
        const pad = hasHr ? 6 * HOUR_MS : 12 * HOUR_MS;
        state.selection = [sMs, eMs];
        state.resolutionMode = hasHr ? "hourly" : "daily";
        document.querySelectorAll("[data-res]").forEach((b) => b.classList.toggle("active", b.dataset.res === state.resolutionMode));
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.remove("active"));
        clampViewport(sMs - pad, eMs + pad);
        renderChartAndMinimap();
        renderSelectionPanel();
        el.chartStage.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    const sumCorr = rows.reduce((a, s) => a + s.totalCorr, 0);
    const sumRaw = rows.reduce((a, s) => a + s.totalRaw, 0);
    const sumDays = rows.reduce((a, s) => a + s.daysCount, 0);
    const hrRows = rows.filter((s) => s.hasHourly && s.wetHours > 0);
    const sumWetHrs = hrRows.reduce((a, s) => a + s.wetHours, 0);
    const sumHrRain = hrRows.reduce((a, s) => a + s.totalCorr, 0);
    const wtdAvgWet = sumWetHrs > 0 ? sumHrRain / sumWetHrs : null;
    const maxPeakHr = hrRows.reduce((m, s) => Math.max(m, s.peakHourIn || 0), 0);
    const maxPeakDay = rows.reduce((m, s) => Math.max(m, s.peakDayIn), 0);
    const sumNoaa = rows.reduce((a, s) => a + (s.noaaSjcIn || 0), 0);

    el.stormTfoot.innerHTML = `
      <tr>
        <td>Summary (${rows.length})</td>
        <td style="text-align:left">Avg ${(sumCorr / rows.length).toFixed(2)}" / storm</td>
        <td class="num">${sumDays} wet days${sumWetHrs > 0 ? ` · ${sumWetHrs}h` : ""}</td>
        <td class="num">${sumCorr.toFixed(2)}"</td>
        <td class="num">${sumRaw.toFixed(2)}"</td>
        <td class="num">${wtdAvgWet !== null ? `${wtdAvgWet.toFixed(3)} in/hr` : "—"}</td>
        <td class="num">${maxPeakHr > 0 ? `${maxPeakHr.toFixed(2)}"/hr` : "—"}</td>
        <td class="num">${maxPeakDay.toFixed(2)}"</td>
        <td class="num">${sumNoaa.toFixed(2)}"</td>
      </tr>
    `;
  }

  function exportStormsCSV() {
    const allStorms = detectStormEvents();
    let rows = getFilteredStorms(allStorms);
    if (state.stormGradeFilter !== null) {
      rows = rows.filter((s) => s.grade === state.stormGradeFilter);
    }
    const header = [
      "grade", "grade_label", "start_date", "end_date", "days", "wet_hours", "elapsed_hours",
      "house_est_total_in", "raw_idw_total_in", "avg_wet_in_per_hr", "avg_span_in_per_hr",
      "peak_hour_in_per_hr", "peak_day_in", "peak_day_date", "noaa_sjc_in"
    ];
    const lines = [header.join(",")];
    for (const s of [...rows].reverse()) {
      lines.push([
        s.grade, `"${s.gradeInfo.name}"`, s.startDate, s.endDate, s.daysCount,
        s.hasHourly ? s.wetHours : "", s.elapsedHours,
        s.totalCorr.toFixed(3), s.totalRaw.toFixed(3),
        s.avgWetInHr !== null ? s.avgWetInHr.toFixed(4) : "",
        s.avgSpanInHr.toFixed(4),
        s.peakHourIn !== null ? s.peakHourIn.toFixed(3) : "",
        s.peakDayIn.toFixed(3), s.peakDayDate,
        s.noaaSjcIn !== null ? s.noaaSjcIn.toFixed(2) : ""
      ].join(","));
    }
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `capo-beach-storms-${state.stormFilter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function renderAll() {
    renderKPIs();
    renderStationGrid();
    renderChartAndMinimap();
    renderSelectionPanel();
    renderWaterYearPanel();
    renderStormPanel();
    renderDailyTable();
  }

  // --- Boot ---
  function init() {
    const savedTheme = localStorage.getItem("capo-rain-theme");
    if (savedTheme === "dark" || savedTheme === "light") {
      document.documentElement.setAttribute("data-theme", savedTheme);
    }
    bindControls();
    bindChartInteractions();
    bindWaterYearInteractions();

    // On http/https (GitHub Pages or local server), always fetch fresh JSON with cache-busting
    // so updates appear immediately without requiring a hard reload; fall back to window.RAINFALL_DATA for file://
    if (window.location.protocol !== "file:") {
      fetch(`data/rainfall_data.json?t=${Date.now()}`, { cache: "no-store" })
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((d) => ingestDataset(d))
        .catch(() => {
          if (window.RAINFALL_DATA) ingestDataset(window.RAINFALL_DATA);
        });
    } else if (window.RAINFALL_DATA) {
      ingestDataset(window.RAINFALL_DATA);
    }
  }

  init();
})();
