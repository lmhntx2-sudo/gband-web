const assert = require("assert");
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.document = {
  readyState: "complete",
  getElementById() { return null; },
  addEventListener() {},
  createElement() { return { id: "", textContent: "" }; },
  head: { appendChild() {} },
  documentElement: { appendChild() {} },
};
require("./lucent-round.js");
require("./lucent-dream.js");
const D = globalThis.LucentDream;

function live() {
  return Object.assign({ samples: [], startedAt: 0 }, D.liveDefaults(0));
}

const game = live();
for (let i = 0; i < 4; i++) D.awardPoint(game, 0, 1000);
assert.deepStrictEqual(game.score.games, [1, 0]);
assert.deepStrictEqual(game.score.points, [0, 0]);

const set = live();
for (let g = 0; g < 6; g++) for (let p = 0; p < 4; p++) D.awardPoint(set, 0, 1000 + g);
assert.strictEqual(set.score.sets[0], 1);
assert.strictEqual(set.setLog.length, 1);
assert.strictEqual(set.setLog[0].winner, 0);

const deuce = live();
for (let i = 0; i < 3; i++) {
  D.awardPoint(deuce, 0, 1);
  D.awardPoint(deuce, 1, 1);
}
assert.strictEqual(D.pointText(deuce.score), "40–40");
D.awardPoint(deuce, 0, 1);
assert.strictEqual(D.pointText(deuce.score), "Ad–40");
D.awardPoint(deuce, 1, 1);
assert.strictEqual(D.pointText(deuce.score), "40–40");

const samples = [];
for (let t = 0; t <= 40000; t += 1000) {
  const bpm = t < 8000 ? 110 + t / 400 : t < 33000 ? 160 - (t - 8000) / 625 : 120;
  samples.push({ t: t, bpm: Math.round(bpm) });
}
const drops = D.recoveryDrops(samples);
assert.ok(drops.length >= 1, "a falling heart rate after a peak is a recovery");
assert.ok(D.recoveryScore(drops) > 10);

const calm = D.fluidLitres({ durationMs: 3600000, avgHr: 120, rest: 52, max: 183, hot: false });
const hot = D.fluidLitres({ durationMs: 3600000, avgHr: 120, rest: 52, max: 183, hot: true });
assert.ok(hot > calm);
assert.ok(calm > 0.4 && calm < 1.2);

const now = Date.UTC(2026, 11, 3, 12);
const week = 7 * 86400000;
const sessions = [];
for (let i = 1; i <= 4; i++) {
  sessions.push({ endedAt: now - i * week, durationMs: 40 * 60000, load: 4, kind: "practice", result: "unfinished" });
}
sessions.push({ endedAt: now - 86400000, durationMs: 100 * 60000, load: 12, kind: "match", result: "win", recoveryScore: 22 });
const load = D.weeklyLoad(sessions, now);
assert.ok(load.ratio >= 1.5);
assert.strictEqual(load.warn, true);
assert.strictEqual(D.record(sessions).wins, 1);

const hard = D.playSuggestion({ ready: { color: "green", score: 84, partial: false }, sleepHours: 7.2, daysSince: 2, ratio: 1.1 });
assert.strictEqual(hard.title, "Good day for a hard match");
const easy = D.playSuggestion({ ready: { color: "amber", score: 60, partial: false }, sleepHours: 6, daysSince: 1, ratio: 1 });
assert.strictEqual(easy.title, "Hit lightly or drill");
const rest = D.playSuggestion({ ready: { color: "red", score: 40, partial: false }, sleepHours: 4, daysSince: 0, ratio: 1 });
assert.strictEqual(rest.title, "Rest day");
const spiked = D.playSuggestion({ ready: { color: "green", score: 80, partial: false }, sleepHours: 8, daysSince: 2, ratio: 1.8 });
assert.strictEqual(spiked.title, "Rest day");
assert.ok(spiked.reasons[0].indexOf("not medical") === -1);

const facts = D.historyFacts(sessions, now);
assert.strictEqual(facts.bestRecovery.recoveryScore, 22);
assert.ok(facts.longest.durationMs >= 100 * 60000);

const stats = D.typeStats(sessions);
assert.ok(stats.some(function (row) { return row.kind === "match" && row.wins === 1; }));

console.log("lucent-dream tests passed");
