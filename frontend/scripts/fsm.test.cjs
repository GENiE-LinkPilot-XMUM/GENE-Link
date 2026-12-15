// Rep/fault state machine test on synthetic 30 fps angle streams. Run: npm run test:fsm
const assert = require("node:assert/strict");
const { ExerciseFSM, legInView, standingOffset, CALIB } = require("../.fsm-test/exerciseFsm.js");

const DT = 1 / 30;
// one rep: rise 0 -> peak over `sec`, back to 0; extra(t, angle) adds valgus/knee-bend per frame
function rep(peak, sec = 2, extra = () => ({})) {
  const n = Math.round(sec / DT);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = peak * Math.sin((Math.PI * i) / n);
    return { angle: Math.max(0, a), ...extra(i * DT, a) };
  });
}
function run(exercise, cap, frames, { view = "front", recording = true } = {}) {
  const fsm = new ExerciseFSM({ exercise, capAngleDeg: cap, view });
  let events = [];
  for (const f of frames) {
    const primary = f.angle;
    const r = fsm.step(
      {
        kneeFlexionDeg: exercise === "slr" ? f.knee ?? 0 : primary,
        slrElevationDeg: exercise === "slr" ? primary : 0,
        valgusRatio: f.valgus ?? 0,
        dtSec: DT,
      },
      recording
    );
    if (r.newFaultEvent) events.push(r.newFaultEvent);
  }
  return { c: fsm.counters, events };
}
const reps = (k, peak, extra) => Array.from({ length: k }, () => rep(peak, 2, extra)).flat();
let n = 0;
const check = (name, fn) => { fn(); n++; };

check("3 clean squats", () => {
  const { c } = run("mini_squat", 45, reps(3, 35));
  assert.equal(c.reps, 3); assert.equal(c.valgusEvents + c.overLimitEvents, 0);
  assert.ok(c.maxPrimaryAngle <= 35.01 && c.holdsSec.length === 3);
});
check("shallow squats below 20 deg are not reps", () => assert.equal(run("mini_squat", 45, reps(3, 18)).c.reps, 0));
check("valgus counted once per rep, after debounce", () => {
  const { c } = run("mini_squat", 45, reps(2, 35, (t, a) => ({ valgus: a > 20 ? 0.12 : 0 })));
  assert.equal(c.valgusEvents, 2); assert.equal(c.reps, 2);
});
check("valgus spike shorter than 150 ms ignored", () => {
  const { c } = run("mini_squat", 45, reps(1, 35, (t) => ({ valgus: t > 0.9 && t < 1.0 ? 0.2 : 0 })));
  assert.equal(c.valgusEvents, 0);
});
check("valgus not judged from side view", () => {
  const { c } = run("mini_squat", 45, reps(1, 35, () => ({ valgus: 0.3 })), { view: "side" });
  assert.equal(c.valgusEvents, 0);
});
check("over cap once per rep, 3 reps -> 3 events (server pauses at 3)", () => {
  const { c, events } = run("mini_squat", 30, reps(3, 40));
  assert.equal(c.overLimitEvents, 3); assert.equal(events.filter((e) => e === "over_limit").length, 3);
});
check("SLR extension lag after 180 ms knee bend", () => {
  const { c } = run("slr", 45, reps(2, 40, (t, a) => ({ knee: a > 20 ? 22 : 2 })));
  assert.equal(c.extensionLagEvents, 2); assert.equal(c.reps, 2);
});
check("SLR straight knee: no lag", () => assert.equal(run("slr", 45, reps(2, 40, () => ({ knee: 5 }))).c.extensionLagEvents, 0));
check("seated flexion needs 28 deg peak", () => {
  assert.equal(run("seated_flexion", 45, reps(2, 35)).c.reps, 2);
  assert.equal(run("seated_flexion", 45, reps(2, 26)).c.reps, 0);
});
check("jitter around the start threshold does not create reps", () => {
  const frames = Array.from({ length: 300 }, (_, i) => ({ angle: i % 2 ? 16 : 9 }));
  assert.equal(run("mini_squat", 45, frames).c.reps, 0);
});
check("not recording: nothing counted", () => {
  const { c } = run("mini_squat", 30, reps(3, 40), { recording: false });
  assert.equal(c.reps + c.overLimitEvents, 0);
});
// Jacky's front-view clip (2026-12-15): standing straight read 17-28 deg in 3D world landmarks, so reps never ended.
const biased = (frames, bias, jitter = 2) => frames.map((f, i) => ({ ...f, angle: f.angle + bias + jitter * Math.sin(i * 1.7) }));
check("front-view standing bias: without calibration no rep ends", () =>
  assert.equal(run("mini_squat", 45, biased(reps(3, 30), 20)).c.reps, 0));
check("front-view standing bias: calibrated offset restores reps", () => {
  const still = Array.from({ length: CALIB.FRAMES }, (_, i) => 20 + 2 * Math.sin(i * 1.7));
  const off = standingOffset(still);
  assert.ok(off !== null && Math.abs(off - 20) <= 2.5, String(off));
  const fixed = biased(reps(3, 30), 20).map((f) => ({ angle: Math.max(0, f.angle - off) }));
  assert.equal(run("mini_squat", 45, fixed).c.reps, 3);
});
check("calibration waits while moving or clearly bent", () => {
  assert.equal(standingOffset(Array.from({ length: CALIB.FRAMES }, (_, i) => 10 + i)), null); // squatting during calibration
  assert.equal(standingOffset(Array.from({ length: CALIB.FRAMES }, () => 35)), null);         // still but bent
  assert.equal(standingOffset([5, 5, 5]), null);                                               // not enough frames
});
check("leg out of frame or unseen never counts", () => {
  const ok = { x: 0.5, y: 0.5, visibility: 0.9 };
  assert.equal(legInView([ok, ok, ok]), true);
  assert.equal(legInView([ok, ok, { x: 0.5, y: 1.12, visibility: 0.9 }]), false); // ankle below the frame
  assert.equal(legInView([ok, { ...ok, visibility: 0.3 }, ok]), false);
  assert.equal(legInView([ok, ok, undefined]), false);
});
console.log(`FSM OK (${n} checks)`);
