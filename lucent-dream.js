/* Tennis extras for Lucent. Heart rate, steps, sleep, and SpO2 only.
   The MF91 protocol in this app has no accelerometer or swing stream,
   and no band-motor command, so shots are not counted and cues are the phone. */
(function (root) {
  "use strict";

  var POINTS = ["0", "15", "30", "40"];
  var KINDS = [
    ["match", "Match"],
    ["practice", "Practice"],
    ["drill", "Drill"],
    ["lesson", "Lesson"],
    ["doubles", "Doubles"],
  ];
  var SURFACES = [
    ["hard", "Hard"],
    ["clay", "Clay"],
    ["grass", "Grass"],
    ["carpet", "Carpet"],
  ];

  function kindLabel(kind) {
    for (var i = 0; i < KINDS.length; i++) if (KINDS[i][0] === kind) return KINDS[i][1];
    return "Match";
  }

  function surfaceLabel(surface) {
    for (var i = 0; i < SURFACES.length; i++) if (SURFACES[i][0] === surface) return SURFACES[i][1];
    return "Hard";
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"]/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch];
    });
  }

  function clamp(n, a, b) {
    return Math.min(b, Math.max(a, n));
  }

  function median(values) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function liveDefaults(now) {
    now = now || Date.now();
    return {
      kind: "match",
      opponent: "",
      surface: "hard",
      result: "unfinished",
      feel: null,
      hot: false,
      score: { points: [0, 0], games: [0, 0], sets: [0, 0], tiebreak: false, tb: [0, 0] },
      setLog: [],
      setStartedAt: now,
      changeover: null,
      nextDrinkAt: now + 15 * 60000,
      drinkCue: false,
      recoveries: [],
    };
  }

  function pointText(score) {
    if (score.tiebreak) return score.tb[0] + "–" + score.tb[1];
    return pointWord(score.points[0], score.points[1]) + "–" + pointWord(score.points[1], score.points[0]);
  }

  function pointWord(mine, theirs) {
    if (mine >= 3 && theirs >= 3) {
      if (mine === theirs) return "40";
      return mine > theirs ? "Ad" : "40";
    }
    return POINTS[Math.min(3, mine)];
  }

  function closeSet(live, winner, now) {
    var samples = (live.samples || []).filter(function (sample) {
      return sample.t >= live.setStartedAt && sample.t <= now;
    });
    var sum = 0;
    var peak = 0;
    samples.forEach(function (sample) {
      sum += sample.bpm;
      if (sample.bpm > peak) peak = sample.bpm;
    });
    live.setLog.push({
      n: live.setLog.length + 1,
      winner: winner,
      games: live.score.games.slice(),
      startedAt: live.setStartedAt,
      endedAt: now,
      durationMs: now - live.setStartedAt,
      avgHr: samples.length ? Math.round(sum / samples.length) : null,
      peakHr: samples.length ? peak : null,
    });
    live.score.sets[winner] += 1;
    live.score.games = [0, 0];
    live.score.points = [0, 0];
    live.score.tiebreak = false;
    live.score.tb = [0, 0];
    live.setStartedAt = now;
  }

  function winGame(live, winner, now) {
    live.score.games[winner] += 1;
    live.score.points = [0, 0];
    var mine = live.score.games[winner];
    var opp = live.score.games[1 - winner];
    if (live.score.tiebreak || (mine >= 6 && mine - opp >= 2) || mine >= 7) closeSet(live, winner, now);
    else if (mine === 6 && opp === 6) {
      live.score.tiebreak = true;
      live.score.tb = [0, 0];
    }
  }

  function awardPoint(live, winner, now) {
    now = now || Date.now();
    var score = live.score;
    var opp = 1 - winner;
    if (score.tiebreak) {
      score.tb[winner] += 1;
      if (score.tb[winner] >= 7 && score.tb[winner] - score.tb[opp] >= 2) winGame(live, winner, now);
      return live;
    }
    if (score.points[winner] >= 3 && score.points[opp] >= 3) {
      if (score.points[winner] === score.points[opp]) score.points[winner] = 4;
      else if (score.points[winner] > score.points[opp]) winGame(live, winner, now);
      else {
        score.points[0] = 3;
        score.points[1] = 3;
      }
      return live;
    }
    if (score.points[winner] >= 3) winGame(live, winner, now);
    else score.points[winner] += 1;
    return live;
  }

  function bpmAt(samples, time) {
    var best = null;
    var gap = Infinity;
    samples.forEach(function (sample) {
      var d = Math.abs(sample.t - time);
      if (d < gap) {
        gap = d;
        best = sample;
      }
    });
    return best && gap <= 5000 ? best.bpm : null;
  }

  function recoveryDrops(samples) {
    var drops = [];
    var list = samples || [];
    for (var i = 0; i < list.length; i++) {
      var sample = list[i];
      var peak = true;
      for (var j = i - 1; j >= 0 && sample.t - list[j].t <= 5000; j--) if (list[j].bpm > sample.bpm) peak = false;
      for (var k = i + 1; k < list.length && list[k].t - sample.t <= 5000; k++) if (list[k].bpm > sample.bpm) peak = false;
      if (!peak || sample.bpm < 100) continue;
      var later = bpmAt(list, sample.t + 25000);
      if (later == null) continue;
      var drop = sample.bpm - later;
      if (drop >= 4) drops.push(Math.round(drop));
      i += 8;
    }
    return drops;
  }

  function recoveryScore(drops) {
    var value = median(drops || []);
    return value == null ? null : Math.round(value);
  }

  function fluidLitres(input) {
    var hours = Math.max(0, (input.durationMs || 0) / 3600000);
    var rest = Number.isFinite(input.rest) ? input.rest : 60;
    var max = Number.isFinite(input.max) ? input.max : 185;
    var span = Math.max(1, max - rest);
    var intensity = Number.isFinite(input.avgHr) ? clamp((input.avgHr - rest) / span, 0, 1) : 0.45;
    var perHour = 0.4 + 0.55 * intensity;
    if (input.hot) perHour *= 1.3;
    return Math.round(hours * perHour * 10) / 10;
  }

  function weekStart(ts) {
    var date = new Date(ts);
    var monday = (date.getDay() + 6) % 7;
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - monday);
    return date.getTime();
  }

  function weekKey(ts) {
    var date = new Date(weekStart(ts));
    return date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate();
  }

  function weeklyLoad(sessions, now) {
    now = now || Date.now();
    var current = weekStart(now);
    var buckets = {};
    (sessions || []).forEach(function (session) {
      if (!session || !session.endedAt) return;
      var key = weekStart(session.endedAt);
      var row = buckets[key] || { minutes: 0, load: 0 };
      row.minutes += (session.durationMs || 0) / 60000;
      row.load += Number.isFinite(session.load) ? session.load : 0;
      buckets[key] = row;
    });
    var thisWeek = buckets[current] || { minutes: 0, load: 0 };
    var chronicMinutes = [];
    var chronicLoad = [];
    for (var i = 1; i <= 4; i++) {
      var key = current - i * 7 * 86400000;
      if (buckets[key]) {
        chronicMinutes.push(buckets[key].minutes);
        chronicLoad.push(buckets[key].load);
      }
    }
    var avgMin = chronicMinutes.length ? chronicMinutes.reduce(function (a, b) { return a + b; }, 0) / chronicMinutes.length : null;
    var ratio = avgMin && thisWeek.minutes ? thisWeek.minutes / avgMin : null;
    return {
      minutes: Math.round(thisWeek.minutes),
      load: Math.round(thisWeek.load * 10) / 10,
      chronicMinutes: avgMin == null ? null : Math.round(avgMin),
      ratio: ratio == null ? null : Math.round(ratio * 10) / 10,
      warn: ratio != null && ratio >= 1.5 && thisWeek.minutes >= 30,
    };
  }

  function daysSince(sessions, now) {
    var latest = 0;
    (sessions || []).forEach(function (session) {
      if (session && session.endedAt > latest) latest = session.endedAt;
    });
    if (!latest) return null;
    return Math.floor((now - latest) / 86400000);
  }

  function playSuggestion(input) {
    var ready = input.ready || {};
    var sleep = input.sleepHours;
    var since = input.daysSince;
    var ratio = input.ratio;
    var reasons = [];
    if (ratio != null && ratio >= 1.5) {
      reasons.push("This week’s tennis is " + ratio.toFixed(1) + "× your recent weeks");
      return { title: "Rest day", reasons: reasons.concat(sleep == null ? [] : ["Last night " + sleep.toFixed(1) + "h sleep"]).slice(0, 3) };
    }
    if (ready.partial) reasons.push("Ready is only a partial estimate");
    if (sleep == null) reasons.push("No overnight sleep recorded");
    else reasons.push(sleep.toFixed(1) + "h sleep last night");
    if (since == null) reasons.push("No tennis session saved yet");
    else if (since === 0) reasons.push("You already played today");
    else reasons.push(since + (since === 1 ? " day" : " days") + " since the last session");
    var hard = ready.color === "green" && !ready.partial && sleep != null && sleep >= 6.5 && (since == null || (since >= 1 && since <= 4));
    var rest = ready.color === "red" || (ready.score != null && ready.score < 45) || (sleep != null && sleep < 5);
    return { title: rest ? "Rest day" : hard ? "Good day for a hard match" : "Hit lightly or drill", reasons: reasons.slice(0, 3) };
  }

  function typeStats(sessions) {
    var rows = {};
    KINDS.forEach(function (pair) { rows[pair[0]] = { kind: pair[0], label: pair[1], n: 0, minutes: 0, wins: 0, losses: 0 }; });
    (sessions || []).forEach(function (session) {
      var key = rows[session.kind] ? session.kind : "match";
      var row = rows[key];
      row.n += 1;
      row.minutes += (session.durationMs || 0) / 60000;
      if (session.result === "win") row.wins += 1;
      if (session.result === "loss") row.losses += 1;
    });
    return KINDS.map(function (pair) { return rows[pair[0]]; }).filter(function (row) { return row.n; });
  }

  function record(sessions) {
    var wins = 0;
    var losses = 0;
    (sessions || []).forEach(function (session) {
      if (session.kind !== "match" && session.kind !== "doubles") return;
      if (session.result === "win") wins += 1;
      if (session.result === "loss") losses += 1;
    });
    return { wins: wins, losses: losses };
  }

  function historyFacts(sessions, now) {
    now = now || Date.now();
    var list = (sessions || []).filter(function (session) { return session && session.endedAt; });
    var longest = null;
    var hardest = null;
    var bestRecovery = null;
    list.forEach(function (session) {
      if (!longest || session.durationMs > longest.durationMs) longest = session;
      if (Number.isFinite(session.load) && (!hardest || session.load > hardest.load)) hardest = session;
      if (Number.isFinite(session.recoveryScore) && (!bestRecovery || session.recoveryScore > bestRecovery.recoveryScore)) bestRecovery = session;
    });
    var days = {};
    list.forEach(function (session) {
      var date = new Date(session.endedAt);
      var key = date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();
      days[key] = (days[key] || 0) + session.durationMs;
    });
    var streak = 0;
    var cursor = new Date(now);
    cursor.setHours(0, 0, 0, 0);
    function has(date) {
      var key = date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();
      return days[key];
    }
    if (!has(cursor)) cursor.setDate(cursor.getDate() - 1);
    while (has(cursor)) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return { longest: longest, hardest: hardest, bestRecovery: bestRecovery, streak: streak, days: days };
  }

  function heatmap(sessions, now) {
    now = now || Date.now();
    var end = new Date(now);
    end.setHours(0, 0, 0, 0);
    var start = new Date(end);
    start.setDate(start.getDate() - 16 * 7 + 1 + ((8 - start.getDay()) % 7));
    var cells = [];
    var facts = historyFacts(sessions, now);
    for (var t = start.getTime(); t <= end.getTime(); t += 86400000) {
      var date = new Date(t);
      var key = date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();
      var minutes = Math.round((facts.days[key] || 0) / 60000);
      cells.push({ t: t, minutes: minutes });
    }
    return cells;
  }

  function cue() {
    try {
      if (root.navigator && root.navigator.vibrate) root.navigator.vibrate([90, 50, 90]);
    } catch (e) {}
    try {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.frequency.value = 740;
      gain.gain.value = 0.04;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.28);
      osc.stop(ctx.currentTime + 0.3);
      setTimeout(function () { try { ctx.close(); } catch (e) {} }, 500);
    } catch (e) {}
  }

  function tickLive(live, now) {
    now = now || Date.now();
    var changed = false;
    if (live.changeover && !live.changeover.cued && now >= live.changeover.endsAt) {
      live.changeover.cued = true;
      var startHr = live.changeover.startHr;
      var endHr = bpmAt(live.samples || [], now);
      if (startHr && endHr && startHr - endHr >= 4) live.recoveries.push(Math.round(startHr - endHr));
      changed = true;
      cue();
    }
    var interval = live.hot ? 12 * 60000 : 15 * 60000;
    if (!live.nextDrinkAt) {
      live.nextDrinkAt = (live.startedAt || now) + interval;
      changed = true;
    }
    if (!live.drinkCue && now >= live.nextDrinkAt) {
      live.drinkCue = true;
      changed = true;
      cue();
    }
    return changed;
  }

  function complete(live, session, rest, max) {
    var drops = recoveryDrops(live.samples || []).concat(live.recoveries || []);
    var openSamples = (live.samples || []).filter(function (sample) { return sample.t >= live.setStartedAt; });
    if (openSamples.length || (live.score && (live.score.games[0] || live.score.games[1] || live.score.points[0] || live.score.points[1]))) {
      var sum = 0;
      var peak = 0;
      openSamples.forEach(function (sample) {
        sum += sample.bpm;
        if (sample.bpm > peak) peak = sample.bpm;
      });
      live.setLog = live.setLog || [];
      live.setLog.push({
        n: live.setLog.length + 1,
        winner: null,
        games: (live.score && live.score.games.slice()) || [0, 0],
        startedAt: live.setStartedAt || live.startedAt,
        endedAt: session.endedAt,
        durationMs: session.endedAt - (live.setStartedAt || live.startedAt),
        avgHr: openSamples.length ? Math.round(sum / openSamples.length) : null,
        peakHr: openSamples.length ? peak : null,
        unfinished: true,
      });
    }
    session.kind = live.kind || "match";
    session.opponent = live.opponent || "";
    session.surface = live.surface || "hard";
    session.result = live.result || "unfinished";
    session.feel = live.feel;
    session.hot = !!live.hot;
    session.sets = live.setLog || [];
    session.score = live.score;
    session.recoveryScore = recoveryScore(drops);
    session.recoveryN = drops.length;
    session.fluidLitres = fluidLitres({
      durationMs: session.durationMs,
      avgHr: session.avgHr,
      rest: rest,
      max: max,
      hot: live.hot,
    });
    session.fluidEstimated = true;
    return session;
  }

  function scoreLine(score) {
    if (!score) return "";
    return "Sets " + score.sets[0] + "–" + score.sets[1] + " · Games " + score.games[0] + "–" + score.games[1];
  }

  function liveHtml(live) {
    var score = live.score || liveDefaults().score;
    var html = '<div class="ld-score" data-shot="score"><div class="lr-kicker">Score · you tap</div>' +
      '<div class="ld-sets">' + esc(scoreLine(score)) + "</div>" +
      '<div class="ld-points">' + esc(pointText(score)) + (score.tiebreak ? " tiebreak" : "") + "</div>" +
      '<div class="lr-row"><button type="button" class="lr-btn ld-tap" data-act="point" data-who="0">Point you</button>' +
      '<button type="button" class="lr-btn ld-tap ld-them" data-act="point" data-who="1">Point them</button></div>' +
      '<p class="lr-note">The band has no swing or accelerometer stream in this app, so it cannot count shots. Score is only what you tap.</p></div>';
    html += '<div class="ld-change" data-shot="changeover"><div class="lr-kicker">Changeover</div>';
    if (live.changeover && !live.changeover.cued) {
      var left = Math.max(0, live.changeover.endsAt - Date.now());
      html += '<div class="ld-clock">' + clock(left) + "</div><p class=\"lr-note\">Phone beep at the end. This protocol has no band vibrate command.</p>";
    } else if (live.changeover && live.changeover.cued) {
      html += '<p class="lr-note">Changeover time. Back on court when you are ready.</p>';
    }
    html += '<div class="lr-row"><button type="button" class="lr-btn lr-stop" data-act="change" data-sec="90">90 s</button>' +
      '<button type="button" class="lr-btn lr-stop" data-act="change" data-sec="120">120 s</button></div></div>';
    var drink = live.drinkCue ? '<div class="ld-drink" data-shot="drink"><div class="lr-kicker">Drink</div><p class="ld-points">Time for water</p><p class="lr-note">' +
      (live.hot ? "Hot day · reminder every 12 min." : "Reminder every 15 min.") +
      " Estimate only. The band cannot measure sweat.</p>" +
      '<button type="button" class="lr-btn" data-act="drank">Had a drink</button></div>' : "";
    html += drink;
    html += '<div class="lr-row"><button type="button" class="lr-btn lr-stop" data-act="hot">' + (live.hot ? "Hot day on" : "Hot day off") + "</button></div>";
    var drops = recoveryDrops(live.samples || []);
    var scoreNow = recoveryScore(drops.concat(live.recoveries || []));
    html += '<p class="lr-note">Recovery so far: ' + (scoreNow == null ? "need a few points of live heart rate" : scoreNow + " bpm down in about 25 s") + ".</p>";
    return html;
  }

  function clock(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return h ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
  }

  function planHtml(ready, sessions, sleepHours) {
    var load = weeklyLoad(sessions);
    var since = daysSince(sessions, Date.now());
    var suggestion = playSuggestion({ ready: ready, sleepHours: sleepHours, daysSince: since, ratio: load.ratio });
    var html = '<section class="lr-card" data-shot="plan"><div class="lr-kicker">Today on court</div><h2 class="lr-title">' +
      esc(suggestion.title) + "</h2><ul class=\"lr-reasons\">" +
      suggestion.reasons.map(function (reason) { return "<li>" + esc(reason) + "</li>"; }).join("") + "</ul></section>";
    html += '<section class="lr-card" data-shot="week"><div class="lr-kicker">This week</div>' +
      '<div class="lr-stats">' +
      stat("Tennis", String(load.minutes), "min") +
      stat("Load", load.load.toFixed(1), "") +
      stat("Vs 4 wks", load.ratio == null ? "—" : load.ratio.toFixed(1) + "×", "") +
      "</div>";
    if (load.warn) {
      html += '<p class="lr-note">This week is about ' + load.ratio.toFixed(1) +
        "× your last 4 weeks’ average. Ease the jump if you can. A caution, not medical advice.</p>";
    } else {
      html += '<p class="lr-note">Acute-to-chronic ratio uses tennis minutes. A caution, not medical advice.</p>';
    }
    var stats = typeStats(sessions);
    var wl = record(sessions);
    if (stats.length) {
      html += '<p class="lr-note">Match and doubles record ' + wl.wins + "–" + wl.losses + ". Counts below are every saved session.</p><ul class=\"lr-reasons\">";
      stats.forEach(function (row) {
        html += "<li>" + esc(row.label) + " · " + row.n + " · " + Math.round(row.minutes) + " min</li>";
      });
      html += "</ul>";
    }
    html += '<button type="button" class="lr-btn lr-stop" data-act="history">Tennis history</button></section>';
    return html;
  }

  function stat(label, value, unit) {
    return '<div><div class="lr-muted">' + esc(label) + '</div><div class="lr-stat">' + esc(value) + (unit ? "<span>" + esc(unit) + "</span>" : "") + "</div></div>";
  }

  function sessionExtra(session) {
    var html = "";
    if (session.sets && session.sets.length) {
      html += '<div class="ld-sets-list" data-shot="sets"><div class="lr-kicker">Sets</div>';
      session.sets.forEach(function (set) {
        html += '<p class="lr-note">Set ' + set.n + " · " + clock(set.durationMs) +
          (set.avgHr ? " · avg " + set.avgHr + " bpm" : "") +
          (set.peakHr ? " · peak " + set.peakHr : "") +
          (set.unfinished ? " · unfinished" : "") + "</p>";
      });
      html += "</div>";
    }
    if (session.recoveryScore != null) {
      html += '<p class="lr-note">Heart-rate recovery ' + session.recoveryScore + " bpm down in about 25 s" +
        (session.recoveryN ? " · " + session.recoveryN + " looks" : "") + ".</p>";
    }
    if (Number.isFinite(session.fluidLitres)) {
      html += '<p class="lr-note">Fluid estimate ' + session.fluidLitres.toFixed(1) + " L" +
        (session.hot ? " · hot day" : "") + ". Estimate, not measured sweat.</p>";
    }
    html += notesHtml(session);
    html += '<button type="button" class="lr-btn" data-act="share" data-id="' + esc(session.id) + '">Share card</button>';
    html += '<canvas class="ld-share" data-shot="share" data-share="' + esc(session.id) + '" width="360" height="480"></canvas>';
    return html;
  }

  function notesHtml(session) {
    var html = '<div class="ld-notes" data-shot="notes"><div class="lr-kicker">Session</div><div class="ld-chips">';
    KINDS.forEach(function (pair) {
      html += '<button type="button" class="ld-chip' + (session.kind === pair[0] ? " on" : "") + '" data-act="kind" data-id="' + esc(session.id) + '" data-value="' + pair[0] + '">' + pair[1] + "</button>";
    });
    html += "</div><div class=\"ld-chips\">";
    SURFACES.forEach(function (pair) {
      html += '<button type="button" class="ld-chip' + (session.surface === pair[0] ? " on" : "") + '" data-act="surface" data-id="' + esc(session.id) + '" data-value="' + pair[0] + '">' + pair[1] + "</button>";
    });
    html += '</div><div class="ld-chips">';
    [["win", "Win"], ["loss", "Loss"], ["unfinished", "Unfinished"]].forEach(function (pair) {
      html += '<button type="button" class="ld-chip' + (session.result === pair[0] ? " on" : "") + '" data-act="result" data-id="' + esc(session.id) + '" data-value="' + pair[0] + '">' + pair[1] + "</button>";
    });
    html += '</div><label class="lr-field">Opponent<input name="opponent" data-id="' + esc(session.id) + '" value="' + esc(session.opponent || "") + '" placeholder="Name"></label>';
    html += '<div class="ld-chips">';
    for (var n = 1; n <= 5; n++) {
      html += '<button type="button" class="ld-chip' + (session.feel === n ? " on" : "") + '" data-act="feel" data-id="' + esc(session.id) + '" data-value="' + n + '">' + n + "</button>";
    }
    html += '</div><p class="lr-note">Feel 1–5. ' + esc(surfaceLabel(session.surface)) + " · " + esc(kindLabel(session.kind)) + ".</p></div>";
    return html;
  }

  function historyHtml(sessions) {
    var facts = historyFacts(sessions);
    var cells = heatmap(sessions);
    var html = '<section class="lr-card" data-shot="history"><div class="lr-kicker">Tennis history</div>' +
      '<button type="button" class="lr-text" data-act="today">Back to today</button>' +
      '<h2 class="lr-title">' + facts.streak + (facts.streak === 1 ? " day streak" : " day streak") + "</h2>" +
      '<div class="ld-heat">';
    cells.forEach(function (cell) {
      var level = cell.minutes === 0 ? 0 : cell.minutes < 40 ? 1 : cell.minutes < 90 ? 2 : 3;
      html += '<i class="lv' + level + '" title="' + cell.minutes + ' min"></i>';
    });
    html += "</div>";
    html += '<div class="lr-stats">' +
      stat("Longest", facts.longest ? Math.round(facts.longest.durationMs / 60000) + "m" : "—", "") +
      stat("Highest load", facts.hardest && Number.isFinite(facts.hardest.load) ? facts.hardest.load.toFixed(1) : "—", "") +
      stat("Best recovery", facts.bestRecovery && facts.bestRecovery.recoveryScore != null ? facts.bestRecovery.recoveryScore + "" : "—", "bpm") +
      "</div>";
    var scores = (sessions || []).filter(function (session) { return session.recoveryScore != null; }).slice(0, 8).reverse();
    if (scores.length) {
      html += '<p class="lr-note">Recovery across sessions: ' + scores.map(function (session) { return session.recoveryScore; }).join(" · ") + " bpm.</p>";
    }
    html += '<p class="lr-note">Personal bests use saved sessions only. No shot totals, because the band does not send swing data.</p></section>';
    return html;
  }

  function drawShare(canvas, session) {
    if (!canvas || !session || !canvas.getContext) return;
    var ctx = canvas.getContext("2d");
    var w = canvas.width;
    var h = canvas.height;
    ctx.fillStyle = "#141415";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(237,237,237,0.16)";
    ctx.strokeRect(16, 16, w - 32, h - 32);
    ctx.fillStyle = "#D7F24A";
    ctx.font = "14px sans-serif";
    ctx.fillText("LUCENT · TENNIS", 32, 52);
    ctx.fillStyle = "#EDEDED";
    ctx.font = "28px sans-serif";
    ctx.fillText(kindLabel(session.kind) + (session.opponent ? " vs " + session.opponent : ""), 32, 96);
    ctx.fillStyle = "#A1A1A6";
    ctx.font = "14px sans-serif";
    ctx.fillText(surfaceLabel(session.surface) + " · " + (session.result || ""), 32, 122);
    var lines = [
      ["Duration", clock(session.durationMs || 0)],
      ["Average", session.avgHr ? session.avgHr + " bpm" : "—"],
      ["Peak", session.peakHr ? session.peakHr + " bpm" : "—"],
      ["Load", Number.isFinite(session.load) ? session.load.toFixed(1) : "—"],
      ["Recovery", session.recoveryScore != null ? session.recoveryScore + " bpm" : "—"],
      ["Fluid est.", Number.isFinite(session.fluidLitres) ? session.fluidLitres.toFixed(1) + " L" : "—"],
    ];
    lines.forEach(function (line, index) {
      var y = 170 + index * 42;
      ctx.fillStyle = "#85858B";
      ctx.font = "13px sans-serif";
      ctx.fillText(line[0], 32, y);
      ctx.fillStyle = "#EDEDED";
      ctx.font = "22px sans-serif";
      ctx.fillText(line[1], 150, y);
    });
    ctx.fillStyle = "#85858B";
    ctx.font = "12px sans-serif";
    ctx.fillText("Estimate where marked. No shot count.", 32, h - 36);
  }

  function paintShares(rootNode) {
    if (!rootNode || !rootNode.querySelectorAll) return;
    rootNode.querySelectorAll("canvas[data-share]").forEach(function (canvas) {
      var id = canvas.getAttribute("data-share");
      var store = load();
      var session = (store.sessions || []).filter(function (item) { return item.id === id; })[0];
      drawShare(canvas, session);
    });
  }

  function load() {
    try {
      return JSON.parse(root.localStorage.getItem("lucent-tennis:v1")) || { sessions: [] };
    } catch (e) {
      return { sessions: [] };
    }
  }

  function save(store) {
    try { root.localStorage.setItem("lucent-tennis:v1", JSON.stringify(store)); } catch (e) {}
  }

  function updateSession(id, change) {
    var store = load();
    store.sessions = (store.sessions || []).map(function (session) {
      if (session.id !== id) return session;
      return change(session);
    });
    save(store);
  }

  function handle(act, button) {
    if (act === "history") {
      var store = load();
      store.screen = "history";
      save(store);
      return true;
    }
    if (act === "today") {
      var back = load();
      back.screen = "";
      save(back);
      return true;
    }
    if (act === "point" || act === "change" || act === "hot" || act === "drank") {
      var liveStore = load();
      var live = liveStore.live;
      if (!live) return true;
      if (act === "point") awardPoint(live, Number(button.getAttribute("data-who")) || 0, Date.now());
      if (act === "change") {
        var sec = Number(button.getAttribute("data-sec")) || 90;
        var last = (live.samples || []).slice(-1)[0];
        live.changeover = { endsAt: Date.now() + sec * 1000, seconds: sec, startHr: last ? last.bpm : null, cued: false };
      }
      if (act === "hot") {
        live.hot = !live.hot;
        live.nextDrinkAt = Date.now() + (live.hot ? 12 : 15) * 60000;
        live.drinkCue = false;
      }
      if (act === "drank") {
        live.drinkCue = false;
        live.nextDrinkAt = Date.now() + (live.hot ? 12 : 15) * 60000;
      }
      liveStore.live = live;
      save(liveStore);
      root.__lucentTennisLive = true;
      return true;
    }
    if (act === "kind" || act === "surface" || act === "result" || act === "feel") {
      var id = button.getAttribute("data-id");
      var value = button.getAttribute("data-value");
      updateSession(id, function (session) {
        if (act === "kind") session.kind = value;
        if (act === "surface") session.surface = value;
        if (act === "result") session.result = value;
        if (act === "feel") session.feel = Number(value);
        return session;
      });
      var liveNow = load().live;
      if (liveNow) {
        if (act === "kind") liveNow.kind = value;
        if (act === "surface") liveNow.surface = value;
        if (act === "result") liveNow.result = value;
        if (act === "feel") liveNow.feel = Number(value);
        var box = load();
        box.live = liveNow;
        save(box);
      }
      return true;
    }
    if (act === "share") {
      var shareId = button.getAttribute("data-id");
      var canvas = root.document && root.document.querySelector('canvas[data-share="' + shareId + '"]');
      var session = (load().sessions || []).filter(function (item) { return item.id === shareId; })[0];
      if (canvas && session) drawShare(canvas, session);
      shareCanvas(canvas);
      return true;
    }
    return false;
  }

  function shareCanvas(canvas) {
    if (!canvas || !canvas.toBlob) return;
    canvas.toBlob(function (blob) {
      if (!blob) return;
      var file = new File([blob], "lucent-tennis.png", { type: "image/png" });
      var nav = root.navigator;
      if (nav && nav.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
        nav.share({ files: [file], title: "Lucent tennis" }).catch(function () { download(blob); });
      } else download(blob);
    });
  }

  function download(blob) {
    var url = root.URL.createObjectURL(blob);
    var link = root.document.createElement("a");
    link.href = url;
    link.download = "lucent-tennis.png";
    root.document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { root.URL.revokeObjectURL(url); }, 1000);
  }

  function rememberOpponent(live) {
    if (!root.document) return;
    var input = root.document.querySelector('input[name="opponent"]');
    if (!input || root.document.activeElement === input) return;
    if ((live.opponent || "") !== input.value && input.getAttribute("data-id") == null) return;
  }

  var CSS = [
    ".ld-sets{font-size:16px;color:#A1A1A6;margin-top:8px}",
    ".ld-points{font-family:IBMPlexMono-Medium,ui-monospace,monospace;font-size:42px;line-height:1;margin-top:4px}",
    ".ld-tap{min-height:64px;font-size:20px}",
    ".ld-them{background:#EDEDED}",
    ".ld-clock{font-family:IBMPlexMono-Medium,ui-monospace,monospace;font-size:48px;margin-top:6px}",
    ".ld-drink{margin-top:12px;padding:12px;border-radius:14px;background:rgba(215,242,74,.12)}",
    ".ld-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}",
    ".ld-chip{appearance:none;border:1px solid rgba(237,237,237,.2);background:transparent;color:#EDEDED;border-radius:999px;padding:8px 12px;font-size:14px}",
    ".ld-chip.on{background:#D7F24A;color:#171A0B;border-color:#D7F24A}",
    ".ld-heat{display:grid;grid-template-columns:repeat(16,1fr);gap:3px;margin-top:12px}",
    ".ld-heat i{display:block;aspect-ratio:1;border-radius:3px;background:#1F1F22}",
    ".ld-heat i.lv1{background:#3d4a22}.ld-heat i.lv2{background:#8eae2e}.ld-heat i.lv3{background:#D7F24A}",
    ".ld-share{width:100%;height:auto;margin-top:12px;border-radius:12px;background:#141415}"
  ].join("");

  function installStyle() {
    if (!root.document || root.document.getElementById("lucent-dream-style")) return;
    var style = root.document.createElement("style");
    style.id = "lucent-dream-style";
    style.textContent = CSS;
    (root.document.head || root.document.documentElement).appendChild(style);
  }

  root.LucentDream = {
    liveDefaults: liveDefaults,
    awardPoint: awardPoint,
    pointText: pointText,
    recoveryDrops: recoveryDrops,
    recoveryScore: recoveryScore,
    fluidLitres: fluidLitres,
    weeklyLoad: weeklyLoad,
    playSuggestion: playSuggestion,
    typeStats: typeStats,
    record: record,
    historyFacts: historyFacts,
    tickLive: tickLive,
    complete: complete,
    liveHtml: liveHtml,
    planHtml: planHtml,
    sessionExtra: sessionExtra,
    historyHtml: historyHtml,
    handle: handle,
    paintShares: paintShares,
    drawShare: drawShare,
    kindLabel: kindLabel,
    cue: cue,
  };

  installStyle();
  if (root.document && root.document.addEventListener) {
    root.document.addEventListener("input", function (event) {
      var input = event.target;
      if (!input || input.name !== "opponent") return;
      var id = input.getAttribute("data-id");
      if (!id) return;
      updateSession(id, function (session) {
        session.opponent = input.value.slice(0, 40);
        return session;
      });
      var box = load();
      if (box.live) {
        box.live.opponent = input.value.slice(0, 40);
        save(box);
      }
    });
  }
  if (root.LucentRound && root.LucentRound.refresh) root.LucentRound.refresh();
})(typeof globalThis !== "undefined" ? globalThis : this);
