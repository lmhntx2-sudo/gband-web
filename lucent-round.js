/* Lucent round: tennis session, Ready, trends, profile.
   Loaded after the Expo export. Does not replace the band connection. */
(function (root) {
  "use strict";

  var STORE = "lucent-tennis:v1";
  var PROMPTED = "lucent-profile-prompted";
  var BIN_MS = 5 * 60 * 1000;
  var ZONE_NAMES = ["Rest", "Zone 1", "Zone 2", "Zone 3", "Zone 4", "Zone 5"];
  var BOUNDS = [0.5, 0.6, 0.7, 0.8, 0.9];

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"]/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch];
    });
  }

  function clamp(n, a, b) {
    return Math.min(b, Math.max(a, n));
  }

  function loadStore() {
    try {
      var raw = root.localStorage && root.localStorage.getItem(STORE);
      var parsed = raw ? JSON.parse(raw) : {};
      parsed.sessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      parsed.dismissed = Array.isArray(parsed.dismissed) ? parsed.dismissed : [];
      return parsed;
    } catch (e) {
      return { sessions: [], dismissed: [] };
    }
  }

  function saveStore(store) {
    try {
      root.localStorage && root.localStorage.setItem(STORE, JSON.stringify(store));
    } catch (e) {}
  }

  function prompted() {
    try {
      return root.localStorage && root.localStorage.getItem(PROMPTED) === "1";
    } catch (e) {
      return false;
    }
  }

  function markPrompted() {
    try {
      root.localStorage && root.localStorage.setItem(PROMPTED, "1");
    } catch (e) {}
  }

  function maxHrFor(profile) {
    if (profile && Number.isFinite(profile.maxHeartRate)) return profile.maxHeartRate;
    var age = profile && Number.isFinite(profile.age) ? profile.age : 32;
    return Math.round(208 - 0.7 * age);
  }

  function restingFor(profile, today) {
    if (profile && Number.isFinite(profile.restingHr)) return profile.restingHr;
    if (today && Number.isFinite(today.restingHr)) return today.restingHr;
    return 60;
  }

  function zoneForBpm(bpm, rest, max) {
    var span = max - rest;
    var fraction = span <= 0 ? 0 : clamp((bpm - rest) / span, 0, 1);
    var zone = 0;
    for (var i = 0; i < BOUNDS.length; i++) if (fraction >= BOUNDS[i]) zone = i + 1;
    return zone;
  }

  function strainFromTrimp(trimp) {
    if (!(trimp > 0)) return 0;
    var scale = 25;
    var trimpAtMax = 1200;
    var cap = 21;
    var value = (cap * Math.log(1 + trimp / scale)) / Math.log(1 + trimpAtMax / scale);
    return Math.round(10 * clamp(value, 0, cap)) / 10;
  }

  function summarizeSamples(samples, rest, max, maxGapMs) {
    var sorted = (samples || [])
      .filter(function (s) {
        return s && Number.isFinite(s.bpm) && s.bpm >= 30 && s.bpm <= 220;
      })
      .slice()
      .sort(function (a, b) {
        return a.t - b.t;
      });
    var zones = [0, 0, 0, 0, 0, 0];
    var sum = 0;
    var peak = 0;
    for (var i = 0; i < sorted.length; i++) {
      var bpm = sorted[i].bpm;
      sum += bpm;
      if (bpm > peak) peak = bpm;
      var next = sorted[i + 1];
      var gapMs = next ? next.t - sorted[i].t : 2000;
      var minutes = clamp(gapMs, 0, maxGapMs || 10000) / 60000;
      zones[zoneForBpm(bpm, rest, max)] += minutes;
    }
    var trimp = 0;
    for (var z = 0; z < zones.length; z++) trimp += zones[z] * z;
    return {
      avgHr: sorted.length ? Math.round(sum / sorted.length) : null,
      peakHr: sorted.length ? peak : null,
      zones: zones.map(function (m) {
        return Math.round(m * 10) / 10;
      }),
      samples: sorted.length,
      load: strainFromTrimp(trimp),
      loadEstimated: sorted.length < 8,
    };
  }

  function strideMeters(profile) {
    if (profile && Number.isFinite(profile.heightCm)) return (profile.heightCm * 0.415) / 100;
    return 0.78;
  }

  function detectTennis(input) {
    var heart = (input && input.heartRate) || [];
    var steps = (input && input.steps) || [];
    var rest = Number.isFinite(input && input.restingHr) ? input.restingHr : 60;
    var bins = new Map();
    function binOf(ts) {
      return Math.floor(ts / BIN_MS);
    }
    function slot(id) {
      var row = bins.get(id);
      if (!row) {
        row = { hrSum: 0, hrN: 0, steps: 0 };
        bins.set(id, row);
      }
      return row;
    }
    heart.forEach(function (sample) {
      if (!sample || !Number.isFinite(sample.timestamp) || !(sample.bpm >= 30 && sample.bpm <= 220)) return;
      var row = slot(binOf(sample.timestamp));
      row.hrSum += sample.bpm;
      row.hrN += 1;
      row.start = row.start || sample.timestamp;
    });
    steps.forEach(function (sample) {
      if (!sample || !Number.isFinite(sample.timestamp) || !(sample.steps > 0)) return;
      var duration = Number.isFinite(sample.durationMs) && sample.durationMs > 0 ? sample.durationMs : BIN_MS;
      var end = sample.timestamp + duration;
      var cursor = sample.timestamp;
      while (cursor < end) {
        var id = binOf(cursor);
        var next = (id + 1) * BIN_MS;
        var sliceEnd = Math.min(end, next);
        var share = (sliceEnd - cursor) / duration;
        slot(id).steps += sample.steps * share;
        cursor = sliceEnd;
      }
    });
    var ids = Array.from(bins.keys()).sort(function (a, b) {
      return a - b;
    });
    function hot(id) {
      var row = bins.get(id);
      if (!row || row.hrN < 1) return false;
      var hr = row.hrSum / row.hrN;
      return row.steps >= 80 && hr >= rest + 22;
    }
    var windows = [];
    var run = [];
    function close() {
      if (run.length < 4) {
        run = [];
        return;
      }
      var start = run[0] * BIN_MS;
      var end = (run[run.length - 1] + 1) * BIN_MS;
      var hrSum = 0;
      var hrN = 0;
      var stepSum = 0;
      var series = [];
      run.forEach(function (id) {
        var row = bins.get(id);
        hrSum += row.hrSum;
        hrN += row.hrN;
        stepSum += row.steps;
        if (row.hrN) series.push({ t: id * BIN_MS, bpm: row.hrSum / row.hrN });
      });
      windows.push({
        id: String(start),
        start: start,
        end: end,
        durationMs: end - start,
        avgHr: hrN ? Math.round(hrSum / hrN) : null,
        steps: Math.round(stepSum),
        samples: series,
      });
      run = [];
    }
    var previous = null;
    ids.forEach(function (id) {
      if (!hot(id)) return;
      if (previous == null || id - previous <= 2) run.push(id);
      else {
        close();
        run = [id];
      }
      previous = id;
    });
    close();
    return windows;
  }

  function decodeSyncLog(text) {
    var records = [];
    var seen = new Object(null);
    String(text || "")
      .split("\n")
      .forEach(function (line) {
        var match = line.match(/RX\s+(.+)$/);
        if (!match) return;
        var bytes = [];
        match[1].trim().split(/\s+/).forEach(function (token) {
          if (/^[0-9a-f]{2}$/i.test(token)) bytes.push(parseInt(token, 16));
        });
        if (!bytes.length || bytes[0] !== 0xdf) return;
        var index = 0;
        var current = null;
        while (index + 2 <= bytes.length) {
          var tag = bytes[index];
          var len = bytes[index + 1];
          if (tag === 0xc0) break;
          if (len > 40 || index + 2 + len > bytes.length) {
            index += 1;
            continue;
          }
          var data = bytes.slice(index + 2, index + 2 + len);
          index += 2 + len;
          if (tag === 0xb1 && len === 4 && data[2] < 24 && data[3] < 60) {
            current = { h: data[2], m: data[3], steps: 0, hr: null };
            records.push(current);
          } else if (current && tag === 0xb2 && len >= 10) {
            current.steps = (data[0] << 8) | data[1];
          } else if (current && tag === 0xb4) {
            var hrs = data.filter(function (n) {
              return n >= 30 && n <= 210;
            });
            if (hrs.length) {
              current.hr = Math.round(hrs.reduce(function (a, b) { return a + b; }, 0) / hrs.length);
            }
          }
        }
      });
    var unique = [];
    records.forEach(function (row) {
      var key = row.h + ":" + row.m + ":" + row.steps + ":" + row.hr;
      if (seen[key]) return;
      seen[key] = 1;
      unique.push(row);
    });
    return unique;
  }

  function readyView(today, days, profile) {
    var recovery = today && (today.recovery || today.readyEstimate);
    var score = recovery && Number.isFinite(recovery.score) ? Math.round(recovery.score) : null;
    var zone = recovery && recovery.zone ? recovery.zone : null;
    var partial = !!(recovery && recovery.partial) || !!(today && today.readyEstimate && !today.recovery);
    var color = partial ? "amber" : zone === "green" ? "green" : zone === "red" ? "red" : score == null ? "muted" : "amber";
    var verdict = score == null ? "No Ready score yet" : color === "green" ? "Good to play hard today" : "Take it easy";
    var reasons = [];
    var sleepHours = today && today.sleep && Number.isFinite(today.sleep.asleepHours) ? today.sleep.asleepHours : null;
    if (!today || !today.sleep) reasons.push("No overnight sleep recorded");
    else if (sleepHours < 6) reasons.push("Only " + formatShortHours(sleepHours) + " sleep recorded");
    var prior = (days || []).filter(function (day) {
      return day && day.day !== (today && today.day) && Number.isFinite(day.restingHr);
    });
    var baseline = prior.slice(-7);
    if (today && Number.isFinite(today.restingHr) && baseline.length >= 3) {
      var mean = baseline.reduce(function (sum, day) { return sum + day.restingHr; }, 0) / baseline.length;
      var delta = Math.round(today.restingHr - mean);
      if (delta >= 3) reasons.push("Resting HR " + delta + " bpm above your normal");
      else if (delta <= -3) reasons.push("Resting HR " + Math.abs(delta) + " bpm under your normal");
    }
    var yesterday = prior.length ? prior[prior.length - 1] : null;
    var yLoad = yesterday && yesterday.strain && Number.isFinite(yesterday.strain.strain) ? yesterday.strain.strain : null;
    if (yLoad != null && yLoad >= 10) reasons.push("Yesterday's load was " + yLoad.toFixed(1));
    if (partial) reasons.unshift("Wear the band to bed for a full Ready score");
    if (!reasons.length) reasons.push("Resting HR and sleep are close to your normal");
    return {
      score: score,
      color: color,
      verdict: verdict,
      partial: partial,
      label: partial ? "Partial · no sleep" : score == null ? "Estimate" : null,
      reasons: reasons.slice(0, 3),
      usingDefaultAge: !(profile && profile.complete),
    };
  }

  function formatShortHours(hours) {
    if (!Number.isFinite(hours)) return "—";
    var whole = Math.floor(hours);
    var mins = Math.round((hours - whole) * 60);
    if (mins === 60) {
      whole += 1;
      mins = 0;
    }
    return mins ? whole + "h " + mins + "m" : whole + "h";
  }

  function dayValue(day, key) {
    if (!day) return null;
    if (key === "steps") return Number.isFinite(day.steps) ? day.steps : null;
    if (key === "rhr") return Number.isFinite(day.restingHr) ? day.restingHr : null;
    if (key === "sleep") return day.sleep && Number.isFinite(day.sleep.asleepHours) ? day.sleep.asleepHours : null;
    if (key === "load") return day.strain && Number.isFinite(day.strain.strain) ? day.strain.strain : day.loadEstimate && Number.isFinite(day.loadEstimate.strain) ? day.loadEstimate.strain : null;
    return null;
  }

  function trends(days) {
    var rows = (days || []).slice().sort(function (a, b) {
      return String(a.day).localeCompare(String(b.day));
    });
    var specs = [
      { key: "steps", label: "Steps", sum: true, digits: 0 },
      { key: "rhr", label: "Resting HR", sum: false, digits: 0, unit: "bpm" },
      { key: "sleep", label: "Sleep", sum: false, digits: 1, unit: "h" },
      { key: "load", label: "Load", sum: true, digits: 1 },
    ];
    return specs.map(function (spec) {
      var recent = rows.slice(-7).map(function (day) { return dayValue(day, spec.key); });
      var previous = rows.slice(-14, -7).map(function (day) { return dayValue(day, spec.key); });
      function roll(values) {
        var nums = values.filter(function (n) { return Number.isFinite(n); });
        if (!nums.length) return null;
        var total = nums.reduce(function (a, b) { return a + b; }, 0);
        return spec.sum ? total : total / nums.length;
      }
      var now = roll(recent);
      var then = roll(previous);
      return {
        key: spec.key,
        label: spec.label,
        unit: spec.unit || "",
        digits: spec.digits,
        series: recent,
        value: now,
        delta: now != null && then != null ? now - then : null,
      };
    });
  }

  function formatNum(value, digits) {
    if (!Number.isFinite(value)) return "—";
    if (digits === 0 && Math.abs(value) >= 1000) return Math.round(value).toLocaleString();
    return digits ? value.toFixed(digits) : String(Math.round(value));
  }

  function formatDelta(delta, digits, unit) {
    if (!Number.isFinite(delta)) return "No prior week";
    var sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
    var body = formatNum(Math.abs(delta), digits);
    return sign + body + (unit ? " " + unit : "") + " vs last week";
  }

  function sparkline(series) {
    var values = (series || []).map(function (n) { return Number.isFinite(n) ? n : null; });
    var nums = values.filter(function (n) { return n != null; });
    if (nums.length < 2) return "";
    var min = Math.min.apply(null, nums);
    var max = Math.max.apply(null, nums);
    var span = max - min || 1;
    var w = 132;
    var h = 36;
    var parts = [];
    values.forEach(function (n, i) {
      if (n == null) return;
      var x = (i / (values.length - 1)) * w;
      var y = h - ((n - min) / span) * (h - 4) - 2;
      parts.push((parts.length ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1));
    });
    return '<svg class="lr-spark" viewBox="0 0 ' + w + " " + h + '" aria-hidden="true"><path d="' + parts.join(" ") + '" fill="none" stroke="#D7F24A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function clock(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return h ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
  }

  function when(ts) {
    try {
      return new Date(ts).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    } catch (e) {
      return "";
    }
  }

  function zoneLine(zones) {
    var bits = [];
    (zones || []).forEach(function (minutes, index) {
      if (!(minutes > 0.02)) return;
      var label = minutes >= 1 ? Math.round(minutes) + "m" : Math.max(1, Math.round(minutes * 60)) + "s";
      bits.push(ZONE_NAMES[index] + " " + label);
    });
    return bits.length ? bits.join(" · ") : "No heart-rate samples in a zone";
  }

  function bridge() {
    var api = root.__lucentBridge;
    if (!api || typeof api.get !== "function") return null;
    try {
      return api.get() || null;
    } catch (e) {
      return null;
    }
  }

  var host = null;
  var timer = null;
  var unsub = null;
  var lastSampleAt = 0;
  var streamStartedAt = 0;
  var wakeLock = null;
  var stepsTimer = null;

  function liveSession() {
    var store = loadStore();
    return store.live || null;
  }

  function setLive(live) {
    var store = loadStore();
    store.live = live;
    saveStore(store);
    root.__lucentTennisLive = !!live;
    root.__lucentTennisStartedAt = live ? live.startedAt : 0;
  }

  function pushSample(bpm) {
    var live = liveSession();
    if (!live) return;
    var now = Date.now();
    var last = live.samples.length ? live.samples[live.samples.length - 1] : null;
    if (last && now - last.t < 1000 && last.bpm === bpm) return;
    live.samples.push({ t: now, bpm: bpm });
    if (live.samples.length > 4000) live.samples = live.samples.slice(-4000);
    setLive(live);
  }

  function stopStream() {
    if (unsub) {
      try { unsub(); } catch (e) {}
      unsub = null;
    }
  }

  function ensureStream() {
    var live = liveSession();
    if (!live) return;
    var data = bridge();
    var band = data && data.band;
    if (!band || typeof band.subscribeHeartRate !== "function") return;
    var connected = data.mock || data.connection === "connected" || data.connection === "syncing";
    if (!connected) return;
    if (unsub) {
      var stale = lastSampleAt && Date.now() - lastSampleAt > 20000;
      var never = !lastSampleAt && streamStartedAt && Date.now() - streamStartedAt > 8000;
      if (!stale && !never) return;
      stopStream();
    }
    try {
      streamStartedAt = Date.now();
      unsub = band.subscribeHeartRate(function (sample) {
        if (!sample || !(sample.bpm >= 30)) return;
        lastSampleAt = Date.now();
        pushSample(Math.round(sample.bpm));
      });
    } catch (e) {}
  }

  async function pollSteps() {
    var live = liveSession();
    if (!live) return;
    var data = bridge();
    var band = data && data.band;
    if (!band || typeof band.readCurrentSteps !== "function") return;
    try {
      var steps = await band.readCurrentSteps();
      if (!Number.isFinite(steps)) return;
      live = liveSession();
      if (!live) return;
      if (live.stepsBase == null) live.stepsBase = steps;
      live.steps = Math.max(0, Math.round(steps - live.stepsBase));
      setLive(live);
    } catch (e) {}
  }

  async function holdAwake() {
    try {
      if (root.navigator && root.navigator.wakeLock && !wakeLock) {
        wakeLock = await root.navigator.wakeLock.request("screen");
        wakeLock.addEventListener && wakeLock.addEventListener("release", function () { wakeLock = null; });
      }
    } catch (e) {}
  }

  function releaseAwake() {
    if (wakeLock) {
      try { wakeLock.release(); } catch (e) {}
      wakeLock = null;
    }
  }

  function startSession() {
    var existing = liveSession();
    if (existing) return;
    var live = { startedAt: Date.now(), samples: [], stepsBase: null, steps: 0 };
    if (root.LucentDream) Object.assign(live, root.LucentDream.liveDefaults(live.startedAt));
    setLive(live);
    lastSampleAt = 0;
    ensureStream();
    pollSteps();
    holdAwake();
    render();
  }

  function finishSession() {
    var live = liveSession();
    if (!live) return;
    stopStream();
    releaseAwake();
    var data = bridge();
    var profile = data && data.profile;
    var rest = restingFor(profile, data && data.today);
    var max = maxHrFor(profile);
    var stats = summarizeSamples(live.samples, rest, max);
    var ended = Date.now();
    var steps = live.steps || 0;
    var session = {
      id: "live-" + live.startedAt,
      startedAt: live.startedAt,
      endedAt: ended,
      durationMs: ended - live.startedAt,
      avgHr: stats.avgHr,
      peakHr: stats.peakHr,
      zones: stats.zones,
      steps: steps,
      distanceKm: Math.round(steps * strideMeters(profile) / 10) / 100,
      distanceEstimated: true,
      load: stats.load,
      loadEstimated: stats.loadEstimated || stats.samples < 8,
      source: "live",
    };
    if (root.LucentDream) session = root.LucentDream.complete(live, session, rest, max);
    var store = loadStore();
    store.live = null;
    store.sessions = [session].concat(store.sessions || []).slice(0, 80);
    store.highlight = session.id;
    saveStore(store);
    root.__lucentTennisLive = false;
    render();
  }

  function candidates() {
    var data = bridge();
    if (!data || !data.raw) return [];
    var profile = data.profile;
    var found = detectTennis({
      heartRate: data.raw.heartRate || [],
      steps: data.raw.steps || [],
      restingHr: restingFor(profile, data.today),
    });
    var store = loadStore();
    var dismissed = {};
    (store.dismissed || []).forEach(function (id) { dismissed[id] = 1; });
    (store.sessions || []).forEach(function (session) {
      dismissed[String(session.startedAt)] = 1;
    });
    return found.filter(function (window) {
      if (dismissed[window.id]) return false;
      return !(store.sessions || []).some(function (session) {
        var overlap = Math.min(session.endedAt, window.end) - Math.max(session.startedAt, window.start);
        return overlap > 10 * 60 * 1000;
      });
    });
  }

  function tagWindow(window) {
    var data = bridge();
    var profile = data && data.profile;
    var rest = restingFor(profile, data && data.today);
    var max = maxHrFor(profile);
    var stats = summarizeSamples(window.samples, rest, max, BIN_MS);
    var session = {
      id: "tag-" + window.id,
      startedAt: window.start,
      endedAt: window.end,
      durationMs: window.durationMs,
      avgHr: stats.avgHr || window.avgHr,
      peakHr: stats.peakHr,
      zones: stats.zones,
      steps: window.steps,
      distanceKm: Math.round(window.steps * strideMeters(profile) / 10) / 100,
      distanceEstimated: true,
      load: stats.load,
      loadEstimated: true,
      source: "tagged",
    };
    var store = loadStore();
    store.sessions = [session].concat(store.sessions || []).slice(0, 40);
    store.dismissed = (store.dismissed || []).concat(window.id);
    store.highlight = session.id;
    saveStore(store);
    render();
  }

  function dismissWindow(window) {
    var store = loadStore();
    store.dismissed = (store.dismissed || []).concat(window.id);
    saveStore(store);
    render();
  }

  async function saveProfile(form) {
    var data = bridge();
    if (!data || typeof data.setProfile !== "function") return "Band data is still loading. Try again in a moment.";
    var age = Number(form.age);
    var resting = Number(form.restingHr);
    var max = form.maxHr === "" || form.maxHr == null ? null : Number(form.maxHr);
    if (!(age >= 13 && age <= 100)) return "Age must be between 13 and 100.";
    if (!(resting >= 35 && resting <= 110)) return "Resting HR must be between 35 and 110.";
    if (max != null && !(max >= 120 && max <= 230)) return "Max HR must be between 120 and 230, or left blank.";
    var next = { age: Math.round(age), restingHr: Math.round(resting), sex: form.sex || "unspecified", complete: true };
    if (max != null) next.maxHeartRate = Math.round(max);
    await data.setProfile(next);
    markPrompted();
    return "";
  }

  function showProfile(data) {
    var profile = data && data.profile;
    if (profile && profile.complete) return false;
    return !prompted();
  }

  function render() {
    if (!host) return;
    var liveNow = liveSession();
    if (liveNow && root.LucentDream && root.LucentDream.tickLive(liveNow)) setLive(liveNow);
    var active = root.document && root.document.activeElement;
    if (active && host.contains(active) && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
    var data = bridge();
    var profile = (data && data.profile) || { age: 32, sex: "unspecified", complete: false };
    var today = data && data.today;
    var days = (data && data.days) || [];
    var live = liveSession();
    var store = loadStore();
    var rest = restingFor(profile, today);
    var max = maxHrFor(profile);
    if (store.screen === "history" && root.LucentDream) {
      host.innerHTML = '<div class="lr">' + root.LucentDream.historyHtml(store.sessions || []) + "</div>";
      return;
    }
    var html = "";

    if (live) {
      var elapsed = Date.now() - live.startedAt;
      var last = live.samples.length ? live.samples[live.samples.length - 1] : null;
      var fresh = last && Date.now() - last.t < 15000;
      var bpm = fresh ? last.bpm : data && Number.isFinite(data.liveHr) ? data.liveHr : null;
      var zone = bpm ? zoneForBpm(bpm, rest, max) : null;
      var mode = fresh ? "Live from the band" : data && (data.connection === "connected" || data.mock) ? "Waiting for the next beat" : "Band not connected";
      html += '<section class="lr-card lr-live" data-shot="live">' +
        '<div class="lr-kicker">Tennis · live</div>' +
        '<div class="lr-timer">' + clock(elapsed) + "</div>" +
        '<div class="lr-live-grid">' +
          '<div><div class="lr-muted">Heart rate</div><div class="lr-hr">' + (bpm ? bpm : "—") + '<span> bpm</span></div></div>' +
          '<div><div class="lr-muted">Zone</div><div class="lr-zone z' + (zone == null ? "x" : zone) + '">' + (zone == null ? "—" : esc(ZONE_NAMES[zone])) + "</div></div>" +
          '<div><div class="lr-muted">Steps</div><div class="lr-steps">' + (live.steps || 0).toLocaleString() + "</div></div>" +
        "</div>" +
        '<p class="lr-note">' + esc(mode) + ". Timer keeps running if the screen dims. Realtime heart rate resumes when Bluefy wakes the page.</p>" +
        (root.LucentDream ? root.LucentDream.liveHtml(live) : "") +
        '<button type="button" class="lr-btn lr-stop" data-act="stop">Stop</button>' +
      "</section>";
    } else {
      html += '<section class="lr-card lr-start" data-shot="start">' +
        '<div class="lr-kicker">On court</div>' +
        '<button type="button" class="lr-btn" data-act="start">Start tennis</button>' +
        '<p class="lr-note">Starts a match timer and asks the band for realtime heart rate. History alone is about every 10 minutes.</p>' +
      "</section>";
    }

    if (showProfile(data)) {
      html += '<section class="lr-card" data-shot="profile">' +
        '<div class="lr-kicker">Profile</div>' +
        '<h2 class="lr-title">Set your zones</h2>' +
        '<p class="lr-note">Age, resting HR and sex replace the age-32 default for heart-rate zones and load. Stored on this phone.</p>' +
        '<label class="lr-field">Age<input inputmode="numeric" name="age" value="' + (profile.age && profile.complete ? esc(profile.age) : "") + '" placeholder="36"></label>' +
        '<label class="lr-field">Resting HR<input inputmode="numeric" name="restingHr" placeholder="52"></label>' +
        '<label class="lr-field">Max HR <span>optional</span><input inputmode="numeric" name="maxHr" placeholder="Blank uses 208 − 0.7 × age"></label>' +
        '<label class="lr-field">Sex<select name="sex">' +
          '<option value="unspecified">Prefer not to say</option>' +
          '<option value="female">Female</option>' +
          '<option value="male">Male</option>' +
        "</select></label>" +
        '<p class="lr-error" data-err></p>' +
        '<button type="button" class="lr-btn" data-act="save-profile">Save</button>' +
        '<button type="button" class="lr-text" data-act="skip-profile">Not now</button>' +
      "</section>";
    }

    var open = candidates()[0];
    if (open && !live) {
      html += '<section class="lr-card" data-shot="detect">' +
        '<div class="lr-kicker">From your history</div>' +
        '<h2 class="lr-title">Was this tennis?</h2>' +
        '<p class="lr-note">' + esc(when(open.start)) + " · " + clock(open.durationMs) + " · " +
          (open.avgHr ? open.avgHr + " bpm avg" : "raised heart rate") + " · " + open.steps.toLocaleString() + " steps</p>" +
        '<div class="lr-row">' +
          '<button type="button" class="lr-btn" data-act="tag" data-id="' + esc(open.id) + '">Tag as tennis</button>' +
          '<button type="button" class="lr-btn lr-stop" data-act="dismiss" data-id="' + esc(open.id) + '">Dismiss</button>' +
        "</div>" +
      "</section>";
    }

    var ready = readyView(today, days, profile);
    var ringColor = ready.color === "green" ? "#4CC38A" : ready.color === "red" ? "#E5484D" : ready.color === "amber" ? "#C4A35A" : "#85858B";
    var pct = ready.score == null ? 0 : clamp(ready.score, 0, 100);
    var c = 2 * Math.PI * 58;
    var dash = (pct / 100) * c;
    html += '<section class="lr-card" data-shot="ready">' +
      '<div class="lr-kicker">Ready</div>' +
      '<div class="lr-ready">' +
        '<svg class="lr-ring" viewBox="0 0 140 140" aria-hidden="true">' +
          '<circle cx="70" cy="70" r="58" fill="none" stroke="rgba(237,237,237,0.08)" stroke-width="10"/>' +
          '<circle cx="70" cy="70" r="58" fill="none" stroke="' + ringColor + '" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 70 70)"/>' +
        "</svg>" +
        '<div class="lr-ready-copy">' +
          '<div class="lr-score">' + (ready.score == null ? "—" : ready.score) + (ready.score == null ? "" : "<span>%</span>") + "</div>" +
          (ready.label ? '<div class="lr-badge">' + esc(ready.label) + "</div>" : "") +
          '<div class="lr-verdict">' + esc(ready.verdict) + "</div>" +
        "</div>" +
      "</div>" +
      '<ul class="lr-reasons">' + ready.reasons.map(function (reason) { return "<li>" + esc(reason) + "</li>"; }).join("") + "</ul>" +
      (ready.usingDefaultAge ? '<p class="lr-note">Zones still use the age-32 default until you save a profile.</p>' : "") +
    "</section>";
    if (!live && root.LucentDream) {
      var sleepHours = today && today.sleep && Number.isFinite(today.sleep.asleepHours) ? today.sleep.asleepHours : null;
      html += root.LucentDream.planHtml(ready, store.sessions || [], sleepHours);
    }

    html += '<section class="lr-card" data-shot="trends"><div class="lr-kicker">Last 7 days</div><div class="lr-trends">';
    trends(days).forEach(function (row) {
      html += '<div class="lr-trend"><div class="lr-trend-top"><span>' + esc(row.label) + "</span>" + sparkline(row.series) + "</div>" +
        '<div class="lr-trend-value">' + formatNum(row.value, row.digits) + (row.unit && Number.isFinite(row.value) ? "<span> " + esc(row.unit) + "</span>" : "") + "</div>" +
        '<div class="lr-muted">' + esc(formatDelta(row.delta, row.digits, row.unit)) + "</div></div>";
    });
    html += "</div></section>";

    var sessions = store.sessions || [];
    if (sessions.length && !live) {
      html += '<section class="lr-card" data-shot="summary"><div class="lr-kicker">Tennis sessions</div>';
      sessions.slice(0, 6).forEach(function (session) {
        var highlight = store.highlight === session.id ? " lr-highlight" : "";
        html += '<article class="lr-session' + highlight + '">' +
          '<h3>' + esc(root.LucentDream ? root.LucentDream.kindLabel(session.kind) : (session.source === "tagged" ? "Tagged from history" : "Match")) + (session.opponent ? " · " + esc(session.opponent) : "") + "</h3>" +
          '<p class="lr-note">' + esc(when(session.startedAt)) + "</p>" +
          '<div class="lr-stats">' +
            stat("Duration", clock(session.durationMs)) +
            stat("Average", session.avgHr ? String(session.avgHr) : "—", session.avgHr ? "bpm" : "") +
            stat("Peak", session.peakHr ? String(session.peakHr) : "—", session.peakHr ? "bpm" : "") +
            stat("Steps", (session.steps || 0).toLocaleString()) +
            stat("Distance", Number.isFinite(session.distanceKm) ? session.distanceKm.toFixed(2) : "—", Number.isFinite(session.distanceKm) ? "km est." : "") +
            stat("Load", Number.isFinite(session.load) ? session.load.toFixed(1) : "—", session.loadEstimated ? "est." : "") +
          "</div>" +
          '<p class="lr-note">' + esc(zoneLine(session.zones)) + (session.distanceEstimated ? " · distance est." : "") + "</p>" +
          (root.LucentDream && store.highlight === session.id ? root.LucentDream.sessionExtra(session) : "") +
        "</article>";
      });
      html += "</section>";
    }

    host.innerHTML = '<div class="lr">' + html + "</div>";
    if (root.LucentDream && root.LucentDream.paintShares) root.LucentDream.paintShares(host);
  }

  function stat(label, value, unit) {
    return '<div><div class="lr-muted">' + esc(label) + '</div><div class="lr-stat">' + esc(value) + (unit ? "<span>" + esc(unit) + "</span>" : "") + "</div></div>";
  }

  function onClick(event) {
    var button = event.target.closest ? event.target.closest("[data-act]") : null;
    if (!button || !host || !host.contains(button)) return;
    var act = button.getAttribute("data-act");
    if (root.LucentDream && root.LucentDream.handle(act, button)) {
      render();
      return;
    }
    if (act === "start") startSession();
    else if (act === "stop") finishSession();
    else if (act === "skip-profile") {
      markPrompted();
      render();
    } else if (act === "save-profile") {
      var fields = {};
      host.querySelectorAll("input, select").forEach(function (el) { fields[el.name] = el.value; });
      saveProfile(fields).then(function (error) {
        var node = host.querySelector("[data-err]");
        if (error) {
          if (node) node.textContent = error;
          return;
        }
        render();
      });
    } else if (act === "tag" || act === "dismiss") {
      var id = button.getAttribute("data-id");
      var window = candidates().filter(function (item) { return item.id === id; })[0];
      if (!window) return;
      if (act === "tag") tagWindow(window);
      else dismissWindow(window);
    }
  }

  function tick() {
    if (liveSession()) ensureStream();
    render();
  }

  function mount(node) {
    if (!node) return;
    if (host === node && node.querySelector(".lr")) return;
    host = node;
    if (root.document && !root.document.getElementById("lucent-round-style")) {
      var style = root.document.createElement("style");
      style.id = "lucent-round-style";
      style.textContent = CSS;
      (root.document.head || root.document.documentElement).appendChild(style);
    }
    if (!node.__lucentBound) {
      node.addEventListener("click", onClick);
      node.__lucentBound = true;
    }
    render();
    if (!timer) timer = root.setInterval(tick, 1000);
    if (!stepsTimer) stepsTimer = root.setInterval(pollSteps, 2000);
  }

  function unmount() {
    stopStream();
    if (timer) root.clearInterval(timer);
    if (stepsTimer) root.clearInterval(stepsTimer);
    timer = null;
    stepsTimer = null;
    host = null;
  }

  function boot() {
    var node = root.document && root.document.getElementById("lucent-round-host");
    if (node) mount(node);
    else root.requestAnimationFrame && root.requestAnimationFrame(boot);
  }

  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", boot);
    else boot();
    root.document.addEventListener("visibilitychange", function () {
      if (root.document.visibilityState === "visible" && liveSession()) {
        lastSampleAt = 0;
        ensureStream();
        holdAwake();
        render();
      }
    });
  }

  var CSS = [
    ".lr,.lr *{box-sizing:border-box}",
    "#lucent-round-host{width:100%}",
    ".lr-card{background:#19191B;border:1px solid rgba(237,237,237,.10);border-radius:18px;padding:16px;margin:0 0 12px;color:#EDEDED;font-family:IBMPlexSans-Regular,IBM Plex Sans,sans-serif}",
    ".lr-kicker{font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#D7F24A}",
    ".lr-title{font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-size:28px;line-height:1.15;margin:8px 0 0;font-weight:500}",
    ".lr-note{color:#A1A1A6;font-size:13px;line-height:1.4;margin:8px 0 0}",
    ".lr-btn{appearance:none;border:0;background:#D7F24A;color:#171A0B;font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-size:18px;border-radius:14px;padding:14px 16px;width:100%;margin-top:12px}",
    ".lr-stop{background:transparent;color:#EDEDED;border:1px solid rgba(237,237,237,.22)}",
    ".lr-text{appearance:none;background:transparent;border:0;color:#A1A1A6;width:100%;padding:10px;font-size:14px}",
    ".lr-timer{font-family:IBMPlexMono-Medium,IBM Plex Mono,ui-monospace,monospace;font-size:64px;line-height:1;letter-spacing:-1px;margin-top:8px}",
    ".lr-live-grid,.lr-stats{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-top:12px}",
    ".lr-hr,.lr-steps,.lr-stat{font-family:IBMPlexMono-Medium,IBM Plex Mono,ui-monospace,monospace;font-size:26px;line-height:1.05;font-variant-numeric:tabular-nums}.lr-stat span{display:block;margin-top:2px;font-family:IBMPlexSans-Regular,IBM Plex Sans,sans-serif;font-size:12px;color:#A1A1A6}",
    ".lr-hr span,.lr-trend-value span{font-size:14px;color:#A1A1A6}",
    ".lr-zone{font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-size:22px;margin-top:4px}",
    ".lr-zone.z0,.lr-zone.z1{color:#A1A1A6}.lr-zone.z2{color:#4CC38A}.lr-zone.z3{color:#C4A35A}.lr-zone.z4,.lr-zone.z5{color:#E5484D}",
    ".lr-muted{color:#85858B;font-size:12px}",
    ".lr-field{display:block;margin-top:12px;color:#A1A1A6;font-size:13px}",
    ".lr-field span{color:#85858B}",
    ".lr-field input,.lr-field select{display:block;width:100%;margin-top:6px;background:#141415;color:#EDEDED;border:1px solid rgba(237,237,237,.16);border-radius:12px;padding:12px;font-size:16px;font-family:inherit}",
    ".lr-error{color:#E5484D;min-height:1.2em;font-size:13px;margin:8px 0 0}",
    ".lr-row{display:flex;gap:8px}.lr-row .lr-btn{flex:1}",
    ".lr-ready{display:flex;gap:14px;align-items:center;margin-top:8px}",
    ".lr-ring{width:132px;height:132px;flex:none}",
    ".lr-score{font-family:IBMPlexMono-Medium,ui-monospace,monospace;font-size:42px;line-height:1}",
    ".lr-score span{font-size:16px;color:#A1A1A6}",
    ".lr-verdict{font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-size:20px;line-height:1.25;margin-top:6px}",
    ".lr-badge{display:inline-block;margin-top:6px;color:#C4A35A;font-size:12px}",
    ".lr-reasons{margin:12px 0 0;padding-left:18px;color:#EDEDED;font-size:15px;line-height:1.45}",
    ".lr-reasons li{margin:4px 0}",
    ".lr-trends{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:12px}",
    ".lr-trend-top{display:flex;justify-content:space-between;align-items:center;gap:8px;color:#A1A1A6;font-size:13px}",
    ".lr-spark{width:72px;height:28px}",
    ".lr-trend-value{font-family:IBMPlexMono-Medium,ui-monospace,monospace;font-size:22px;margin-top:4px}",
    ".lr-session{padding-top:12px;margin-top:12px;border-top:1px solid rgba(237,237,237,.08)}",
    ".lr-session h3{margin:0;font-size:18px;font-family:IBMPlexSans-Medium,IBM Plex Sans,sans-serif;font-weight:500}",
    ".lr-highlight{box-shadow:inset 0 0 0 1px rgba(215,242,74,.45);border-radius:12px;padding:12px}",
    "@media (max-width:420px){.lr-timer{font-size:52px}.lr-trends{grid-template-columns:1fr 1fr}.lr-live-grid{grid-template-columns:1fr 1fr 1fr}}"
  ].join("");

  root.LucentRound = {
    mount: mount,
    unmount: unmount,
    detectTennis: detectTennis,
    decodeSyncLog: decodeSyncLog,
    summarizeSamples: summarizeSamples,
    readyView: readyView,
    trends: trends,
    zoneForBpm: zoneForBpm,
    maxHrFor: maxHrFor,
    strainFromTrimp: strainFromTrimp,
    formatDelta: formatDelta,
    refresh: render,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
