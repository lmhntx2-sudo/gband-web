const fs = require("fs");
const assert = require("assert");

globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.document = { readyState: "complete", getElementById() { return null; }, addEventListener() {} };
require("./lucent-round.js");
const LR = globalThis.LucentRound;

function at(minute, bpm) {
  return { timestamp: Date.UTC(2026, 11, 1, 0, minute), bpm };
}
function steps(minute, count, durationMin) {
  return { timestamp: Date.UTC(2026, 11, 1, 0, minute), steps: count, durationMs: (durationMin || 5) * 60000 };
}

const quiet = [];
const quietSteps = [];
for (let m = 0; m < 40; m += 5) {
  quiet.push(at(m, 62));
  quietSteps.push(steps(m, 10));
}
assert.strictEqual(LR.detectTennis({ heartRate: quiet, steps: quietSteps, restingHr: 58 }).length, 0, "quiet day is not tennis");

const burst = [];
const burstSteps = [];
for (let m = 0; m < 60; m += 5) {
  const hot = m >= 10 && m < 35;
  burst.push(at(m, hot ? 142 : 64));
  burstSteps.push(steps(m, hot ? 180 : 8));
}
const found = LR.detectTennis({ heartRate: burst, steps: burstSteps, restingHr: 58 });
assert.strictEqual(found.length, 1, "25 min of steps plus raised HR is one window");
assert.ok(found[0].durationMs >= 20 * 60000);
assert.ok(found[0].steps > 400);

const hrOnly = [];
for (let m = 0; m < 40; m += 5) hrOnly.push(at(m, 150));
assert.strictEqual(LR.detectTennis({ heartRate: hrOnly, steps: quietSteps, restingHr: 58 }).length, 0, "raised HR without step bursts is ignored");

const short = [];
const shortSteps = [];
for (let m = 0; m < 30; m += 5) {
  const hot = m >= 5 && m < 20;
  short.push(at(m, hot ? 140 : 60));
  shortSteps.push(steps(m, hot ? 200 : 5));
}
assert.strictEqual(LR.detectTennis({ heartRate: short, steps: shortSteps, restingHr: 58 }).length, 0, "under 20 minutes is ignored");

assert.strictEqual(LR.zoneForBpm(150, 50, 180), 3, "HRR zone uses profile resting and max");
assert.strictEqual(LR.maxHrFor({ age: 40 }), Math.round(208 - 0.7 * 40));
assert.strictEqual(LR.maxHrFor({ age: 32, maxHeartRate: 176 }), 176);
assert.strictEqual(LR.maxHrFor({}), Math.round(208 - 0.7 * 32));

const summary = LR.summarizeSamples(
  [
    { t: 0, bpm: 150 },
    { t: 60000, bpm: 160 },
    { t: 120000, bpm: 170 },
  ],
  50,
  180,
  60000
);
assert.strictEqual(summary.avgHr, 160);
assert.strictEqual(summary.peakHr, 170);
assert.ok(summary.zones[3] + summary.zones[4] > 1);
assert.ok(summary.load > 0);

const ready = LR.readyView(
  {
    day: "2026-12-02",
    restingHr: 62,
    sleep: { asleepHours: 3 },
    recovery: { score: 48, zone: "red" },
  },
  [
    { day: "2026-12-01", restingHr: 58, strain: { strain: 12 } },
    { day: "2026-11-30", restingHr: 57, strain: { strain: 4 } },
    { day: "2026-11-29", restingHr: 58, strain: { strain: 3 } },
  ],
  { age: 36, complete: true, restingHr: 52 }
);
assert.strictEqual(ready.verdict, "Take it easy");
assert.ok(ready.reasons.some((r) => r.indexOf("Only 3h") === 0));
assert.ok(ready.reasons.some((r) => r.indexOf("Resting HR 4 bpm above") === 0));

const partial = LR.readyView(
  { day: "2026-12-02", readyEstimate: { score: 55, zone: "yellow", partial: true } },
  [],
  { complete: false }
);
assert.strictEqual(partial.verdict, "Take it easy");
assert.strictEqual(partial.label, "Partial · no sleep");
assert.ok(partial.reasons[0].indexOf("Wear the band to bed") === 0);

const hard = LR.readyView(
  { day: "2026-12-02", sleep: { asleepHours: 7.6 }, restingHr: 51, recovery: { score: 82, zone: "green" } },
  [
    { day: "2026-12-01", restingHr: 52, strain: { strain: 4 } },
    { day: "2026-11-30", restingHr: 50, strain: { strain: 3 } },
    { day: "2026-11-29", restingHr: 51, strain: { strain: 2 } },
  ],
  { complete: true, age: 36, restingHr: 51 }
);
assert.strictEqual(hard.verdict, "Good to play hard today");
assert.strictEqual(hard.color, "green");

const series = [];
for (let i = 0; i < 14; i++) {
  series.push({
    day: "2026-11-" + String(i + 1).padStart(2, "0"),
    steps: i < 7 ? 4000 : 8000,
    restingHr: 50,
    sleep: { asleepHours: 7 },
    strain: { strain: i < 7 ? 4 : 8 },
  });
}
const trend = LR.trends(series);
assert.strictEqual(trend[0].label, "Steps");
assert.ok(trend[0].delta > 0);
assert.ok(LR.formatDelta(trend[0].delta, 0, "").indexOf("vs last week") > 0);

const log = fs.readFileSync(process.argv[2], "utf8");
const decoded = LR.decodeSyncLog(log);
const withSteps = decoded.filter((row) => row.steps > 0);
const withHr = decoded.filter((row) => row.hr >= 30);
assert.ok(decoded.length >= 100, "log yields time records");
assert.ok(withSteps.length >= 10, "log yields step bursts");
assert.ok(Math.max(...withSteps.map((row) => row.steps)) >= 400);
assert.ok(withHr.length >= 20, "log yields heart-rate samples");
assert.ok(Math.max(...withHr.map((row) => row.hr)) <= 120, "this history file stays near resting");

const logHeart = [];
const logSteps = [];
let day = 0;
let last = -1;
decoded.forEach((row) => {
  const minute = row.h * 60 + row.m;
  if (last >= 0 && minute + 60 < last) day += 1;
  last = minute;
  const timestamp = Date.UTC(2026, 11, 1 + day, row.h, row.m);
  if (row.hr) logHeart.push({ timestamp, bpm: row.hr });
  if (row.steps) logSteps.push({ timestamp, steps: row.steps, durationMs: 5 * 60000 });
});
const fromLog = LR.detectTennis({ heartRate: logHeart, steps: logSteps, restingHr: 58 });
assert.strictEqual(fromLog.length, 0, "1 Dec history has bursts but not a 20 min raised-HR window");

console.log(JSON.stringify({
  records: decoded.length,
  stepBursts: withSteps.length,
  maxSteps: Math.max(...withSteps.map((row) => row.steps)),
  hrSamples: withHr.length,
  maxHr: Math.max(...withHr.map((row) => row.hr)),
  tennisWindows: fromLog.length,
}, null, 2));
console.log("lucent-round tests passed");
