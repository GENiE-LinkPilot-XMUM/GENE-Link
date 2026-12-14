import { PoseLandmarker, FilesetResolver } from "./vendor/vision_bundle.mjs";

const $ = (id) => document.getElementById(id);
const video = $("video"), overlay = $("overlay"), ctx = overlay.getContext("2d");
const EMA = 0.3, START_DEG = 15, END_DEG = 8, MIN_REP_DEG = 20, VALGUS_RATIO = 0.07;
// MediaPipe indices: hip, knee, ankle per side
const SIDES = { L: [23, 25, 27, 24], R: [24, 26, 28, 23] }; // 4th = opposite hip

let landmarker, plan = { cap: 45, target: 10 };
let running = false, s, repState, lastVideoTime = -1, lastT = 0, smooth = null;

const freshStats = () => ({ reps: 0, maxAngle: 0, valgus: 0, over: 0, holds: [], frames: [], samples: [] });
const freshRep = () => ({ state: "up", max: 0, hold: 0, valgusFlag: false, overFlag: false, rec: [] });

function say(t) { $("status").textContent = t; }

// canonical IDs come back from the server now; legacy ones kept for old saved plans
const NAMES = { mini_squat: "mini squat", slr: "直腿抬高 SLR", seated_flexion: "坐姿屈膝 seated flexion",
  heel_slide: "足跟滑动 heel slide", sit_to_stand: "坐站 sit-to-stand" };
let planEx = "mini_squat", pendingQuestion = "";

// Load what the agent decided last time (falls back to the phase table when there is no history)
async function loadPlan() {
  const week = +$("week").value || 0;
  const p = await (await fetch(`/api/next?week=${week}`)).json();
  planEx = p.exercise; pendingQuestion = p.question;
  const paused = p.action === "pause";
  setPlan(p.max_flexion_deg, Math.max(4, p.target_reps)); // server requires target>=1; pause is shown as a demo-only plan
  $("plan").textContent = `${p.source === "agent" ? "Agent 决定" : "本阶段默认"}：${NAMES[planEx]} · 屈膝上限 ${p.max_flexion_deg}° · ` +
    `${Math.max(4, p.target_reps)} 次` + (paused ? "。⚠ 上次触发熔断：建议休息并咨询临床医生，以下仅为演示用保守计划" : "");
  $("ask").hidden = !pendingQuestion;
  $("askQ").textContent = pendingQuestion;
}
function setPlan(cap, target) {
  plan = { cap, target };
  $("sTarget").textContent = target;
}

async function loadHistory() {
  const rows = await (await fetch("/api/history")).json();
  $("history").innerHTML = rows.map((r) =>
    `<li>${new Date(r.ts * 1000).toLocaleString()} 第${r.week}周 ${r.reps}/${r.target}次 ` +
    `${Math.round(r.max_flex)}° 疼${r.pain} → ${r.action}</li>`).join("") || "<li>暂无</li>";
}

// angle at b between a and c, in pixel space; returns flexion = 180 - interior angle
function flexion(a, b, c, w, h) {
  const v1 = [(a.x - b.x) * w, (a.y - b.y) * h], v2 = [(c.x - b.x) * w, (c.y - b.y) * h];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
  return 180 - (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

// knee offset from hip-ankle line, positive = toward body midline (valgus), as ratio of leg length
function valgusRatio(hip, knee, ankle, otherHip, w, h) {
  const t = (knee.y - hip.y) / (ankle.y - hip.y || 1e-6);
  const dev = (knee.x - (hip.x + (ankle.x - hip.x) * t)) * w;
  const leg = Math.hypot((ankle.x - hip.x) * w, (ankle.y - hip.y) * h) || 1;
  return (dev * Math.sign(otherHip.x - hip.x)) / leg;
}

function captureFrame() {
  if (s.frames.length >= 2) return;
  const c = document.createElement("canvas");
  c.width = 480; c.height = 360;
  const g = c.getContext("2d");
  g.drawImage(video, 0, 0, 480, 360);
  g.drawImage(overlay, 0, 0, 480, 360);
  s.frames.push(c.toDataURL("image/jpeg", 0.7));
}

function step(lm, dt) {
  const w = video.videoWidth, h = video.videoHeight;
  const vis = (k) => SIDES[k].slice(0, 3).reduce((a, i) => a + (lm[i].visibility ?? 0), 0);
  const side = SIDES[vis("L") >= vis("R") ? "L" : "R"];
  const [hip, knee, ankle] = side.slice(0, 3).map((i) => lm[i]);
  const raw = flexion(hip, knee, ankle, w, h);
  smooth = smooth === null ? raw : smooth + EMA * (raw - smooth);
  const f = smooth, over = f > plan.cap;
  const front = $("view").value === "front";
  const vr = front ? valgusRatio(hip, knee, ankle, lm[side[3]], w, h) : 0;
  const vg = front && f > START_DEG && vr > VALGUS_RATIO;
  const recOn = $("recOn").checked, q = (x) => +x.toFixed(4);

  $("sAngle").textContent = Math.round(f);
  $("alert").hidden = !over;

  if (running) {
    s.maxAngle = Math.max(s.maxAngle, f);
    const r = repState;
    if (r.state === "up" && f >= START_DEG) Object.assign(r, freshRep(), { state: "down" });
    if (r.state === "down") {
      r.max = Math.max(r.max, f);
      if (recOn) { // keypoints only, never video: [t_ms, flexion, valgus_ratio, hip, knee, ankle x/y]
        const t = r.rec.length ? r.rec[r.rec.length - 1][0] + Math.round(dt * 1000) : 0;
        r.rec.push([t, q(f), q(vr), q(hip.x), q(hip.y), q(knee.x), q(knee.y), q(ankle.x), q(ankle.y)]);
      }
      if (f >= 0.8 * r.max) r.hold += dt;
      if (over && !r.overFlag) { r.overFlag = true; s.over++; captureFrame(); }
      if (vg && !r.valgusFlag) { r.valgusFlag = true; s.valgus++; captureFrame(); }
      if (f < END_DEG) {
        if (r.max >= MIN_REP_DEG) {
          s.reps++; s.holds.push(r.hold);
          if (recOn) s.samples.push({ subject: $("recSubject").value.trim(), label: $("recLabel").value,
            view: $("view").value, exercise: planEx, frames: r.rec });
        }
        r.state = "up";
      }
    }
    $("sReps").textContent = s.reps; $("sMax").textContent = Math.round(s.maxAngle);
    $("sValgus").textContent = s.valgus; $("sOver").textContent = s.over;
  }
  draw(lm, [hip, knee, ankle], over || vg);
}

function draw(lm, leg, bad) {
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  const W = overlay.width, H = overlay.height;
  ctx.lineWidth = 6; ctx.strokeStyle = bad ? "#ef4444" : "#22c55e"; ctx.fillStyle = ctx.strokeStyle;
  ctx.beginPath();
  leg.forEach((p, i) => (i ? ctx.lineTo(p.x * W, p.y * H) : ctx.moveTo(p.x * W, p.y * H)));
  ctx.stroke();
  leg.forEach((p) => { ctx.beginPath(); ctx.arc(p.x * W, p.y * H, 8, 0, 7); ctx.fill(); });
}

function loop() {
  if (video.currentTime !== lastVideoTime && video.readyState >= 2) {
    lastVideoTime = video.currentTime;
    const now = performance.now(); // must be strictly increasing in VIDEO mode
    const res = landmarker.detectForVideo(video, now);
    const dt = (now - lastT) / 1000; lastT = now;
    if (res.landmarks.length) step(res.landmarks[0], Math.min(dt, 0.2));
  }
  requestAnimationFrame(loop);
}

function start() {
  s = freshStats(); repState = freshRep(); smooth = null; running = true;
  $("btnStart").disabled = true; $("btnFinish").disabled = false;
  $("vas").hidden = true; $("result").hidden = true;
  for (const id of ["sReps", "sMax", "sValgus", "sOver"]) $(id).textContent = 0;
  say(`训练中…站到画面里，做 ${NAMES[planEx]}。`);
}
async function saveSamples() {
  const res = await fetch("/api/samples", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: s.samples.slice(0, 100) }) });
  if (!res.ok) throw new Error("保存失败 " + res.status + "（受试者 ID 只能是字母数字_-，1–20 位）");
  const d = await res.json();
  say(`已保存 ${s.samples.length} 个样本。累计：` + Object.entries(d.counts).map(([k, v]) => `${k}=${v}`).join(" "));
}
async function finish() {
  running = false; $("btnFinish").disabled = true;
  if ($("recOn").checked) { // data-collection run: do not pollute the agent's patient history
    $("btnStart").disabled = false;
    try { await saveSamples(); } catch (e) { say(e.message); }
    return;
  }
  $("vas").hidden = false;
  say(`共 ${s.reps} 次，请填写疼痛自评后提交。`);
}

async function submit() {
  $("btnSubmit").disabled = true; say("Agent 分析中…");
  const avg = s.holds.length ? s.holds.reduce((a, b) => a + b, 0) / s.holds.length : 0;
  const payload = {
    exercise: planEx, last_answer: pendingQuestion ? $("askA").value.trim().slice(0, 200) : "",
    week: +$("week").value || 0, target_reps: plan.target, completed_reps: s.reps,
    max_flexion_deg: Math.round(s.maxAngle), cap_flexion_deg: plan.cap,
    over_limit_events: s.over, knee_valgus_events: s.valgus,
    avg_hold_sec: +avg.toFixed(1), pain_score: +$("pain").value, error_keyframes: s.frames,
  };
  try {
    const res = await fetch("/api/agent/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(res.status);
    const d = await res.json();
    const el = $("result");
    el.className = d.next_session_action; el.hidden = false;
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    el.innerHTML = `<b>${esc(d.next_session_action.toUpperCase())}</b>${d.safety_alert ? " ⚠ 安全熔断" : ""}` +
      `<p>${esc(d.coaching_feedback)}</p>` +
      `<small>下次：${esc(d.next_exercise)} · 上限 ${d.updated_max_flexion}° · ${d.updated_target_reps} 次 · agent=${esc(d.agent_mode)}</small>` +
      `<ul class="log">${d.agent_log.map((x) => `<li class="${esc(x.kind)}"><b>${esc(x.kind)}</b> ${esc(x.text)}</li>`).join("")}</ul>`;
    $("askA").value = "";
    await loadPlan(); // next session loads exactly what the agent decided (after guardrails)
    loadHistory();
    say("已提交。");
  } catch (e) { say("提交失败：" + e.message); }
  $("vas").hidden = true; $("btnSubmit").disabled = false; $("btnStart").disabled = false;
}

async function init() {
  $("pain").oninput = () => ($("painVal").textContent = $("pain").value);
  $("week").onchange = loadPlan;
  $("btnStart").onclick = start; $("btnFinish").onclick = finish; $("btnSubmit").onclick = submit;
  $("btnStart").disabled = true;
  await loadPlan(); loadHistory();
  try {
    const fs = await FilesetResolver.forVisionTasks("./vendor/wasm");
    landmarker = await PoseLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: "./vendor/pose_landmarker_lite.task", delegate: "GPU" },
      runningMode: "VIDEO", numPoses: 1,
      minPoseDetectionConfidence: 0.6, minPosePresenceConfidence: 0.6, minTrackingConfidence: 0.6,
    });
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    await video.play();
    $("btnStart").disabled = false; say("就绪。点击「开始训练」。");
    loop();
  } catch (e) { say("初始化失败：" + e.message + "（摄像头需 localhost 或 HTTPS）"); }
}
init();
