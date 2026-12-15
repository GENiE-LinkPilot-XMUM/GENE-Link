import { ReferenceTemplate, RepCapture, RepTracePoint, TemplateMatch } from "./types";

/**
 * Reference-rep matching.
 *
 * The question this answers is not "is the angle inside a threshold" (that is the guardrail's job) but
 * "did this rep follow the same movement pattern as the recorded standard rep". Two people of different
 * height / limb length never hit the same absolute numbers, so we compare *shape*:
 *
 *   1. resample both traces to a fixed number of phase points (0..1)
 *   2. subtract each curve's minimum          -> compares range of motion, not absolute goniometry
 *                                               (two people doing the same rep start at different offsets)
 *   3. DTW-align them                        -> tolerant to pauses / uneven tempo inside a rep
 *   4. score = 100 - 5*MAE - 1.5*|peak gap|  -> amplitude is judged separately from shape, because a
 *                                              half-depth rep can otherwise "cheat" DTW by matching only
 *                                              the low-angle parts of the reference curve
 *
 * Everything here is deterministic and runs in the browser; no frame ever leaves the device.
 */

export const RESAMPLE_POINTS = 25;
const DTW_BAND = 0.15;
/** Extra cost (in degrees) for non-diagonal steps, so the path cannot warp to dodge amplitude errors. */
const STEP_PENALTY = 2;

export function resample(trace: RepTracePoint[], n = RESAMPLE_POINTS): number[] {
  if (trace.length === 0) return new Array(n).fill(0);
  const sorted = [...trace].sort((a, b) => a.phase - b.phase);
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const p = i / (n - 1);
    let j = 0;
    while (j < sorted.length - 1 && sorted[j + 1].phase < p) j += 1;
    const a = sorted[j];
    const b = sorted[Math.min(j + 1, sorted.length - 1)];
    if (b.phase === a.phase) {
      out.push(a.angle);
      continue;
    }
    const t = Math.max(0, Math.min(1, (p - a.phase) / (b.phase - a.phase)));
    out.push(a.angle + (b.angle - a.angle) * t);
  }
  return out;
}

/** Remove the constant offset so we compare the excursion (range of motion), not absolute goniometry. */
function baseline(arr: number[]): number[] {
  const b = Math.min(...arr);
  return arr.map((v) => v - b);
}

/** Banded dynamic time warping. Returns aligned index pairs and the mean absolute error in degrees. */
export function dtw(a: number[], b: number[], band = DTW_BAND): { pairs: Array<[number, number]>; maeDeg: number } {
  const n = a.length;
  const m = b.length;
  const w = Math.max(1, Math.ceil(band * Math.max(n, m)));
  const INF = Number.POSITIVE_INFINITY;
  const D: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(INF));
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(-1));
  D[0][0] = 0;

  for (let i = 1; i <= n; i += 1) {
    const lo = Math.max(1, i - w);
    const hi = Math.min(m, i + w);
    for (let j = lo; j <= hi; j += 1) {
      const diag = D[i - 1][j - 1];
      const up = D[i - 1][j] + STEP_PENALTY;
      const left = D[i][j - 1] + STEP_PENALTY;
      const best = Math.min(diag, up, left);
      D[i][j] = Math.abs(a[i - 1] - b[j - 1]) + best;
      from[i][j] = best === diag ? 0 : best === up ? 1 : 2;
    }
  }

  if (!Number.isFinite(D[n][m])) {
    // Band too tight for these two lengths: fall back to index-wise comparison.
    const pairs: Array<[number, number]> = [];
    let err = 0;
    for (let i = 0; i < n; i += 1) {
      const j = Math.min(m - 1, Math.round((i / Math.max(1, n - 1)) * (m - 1)));
      pairs.push([i, j]);
      err += Math.abs(a[i] - b[j]);
    }
    return { pairs, maeDeg: err / Math.max(1, n) };
  }

  const pairs: Array<[number, number]> = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    pairs.push([i - 1, j - 1]);
    const dir = from[i][j];
    if (dir === 0) {
      i -= 1;
      j -= 1;
    } else if (dir === 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  pairs.reverse();
  const err = pairs.reduce((acc, [p, q]) => acc + Math.abs(a[p] - b[q]), 0);
  return { pairs, maeDeg: err / Math.max(1, pairs.length) };
}

/** Compare one captured rep against the reference template. */
export function matchRep(rep: RepCapture, template: ReferenceTemplate): TemplateMatch {
  const tplPoints = template.points.map(([phase, angle]) => ({ phase, angle }));
  const mine = baseline(resample(rep.trace));
  const ref = baseline(resample(tplPoints));
  const { pairs, maeDeg } = dtw(mine, ref);

  let worstPhasePct = 0;
  let worstDeltaDeg = 0;
  for (const [i, j] of pairs) {
    const delta = mine[i] - ref[j];
    if (Math.abs(delta) > Math.abs(worstDeltaDeg)) {
      worstDeltaDeg = delta;
      worstPhasePct = (j / Math.max(1, ref.length - 1)) * 100;
    }
  }

  const repPeak = Math.max(...mine);
  const refPeak = Math.max(...ref);
  const peakGapDeg = repPeak - refPeak;
  // 5 points per degree of average shape deviation, 1.5 per degree of peak-amplitude deviation.
  const score = Math.max(0, Math.min(100, 100 - maeDeg * 5 - Math.abs(peakGapDeg) * 1.5));
  const durationRatio = template.duration_sec > 0 ? rep.durationSec / template.duration_sec : 1;
  return {
    score,
    maeDeg,
    peakGapDeg,
    worstPhasePct,
    worstDeltaDeg,
    durationRatio,
  };
}

export interface SessionTemplateStats {
  score: number;
  worstPhasePct: number;
  worstDeltaDeg: number;
  reps: number;
}

/** Collapse per-rep matches into one session-level number for the agent. */
export function sessionTemplateStats(matches: TemplateMatch[]): SessionTemplateStats | null {
  if (matches.length === 0) return null;
  const score = matches.reduce((a, m) => a + m.score, 0) / matches.length;
  let worst = matches[0];
  for (const m of matches) {
    if (Math.abs(m.worstDeltaDeg) > Math.abs(worst.worstDeltaDeg)) worst = m;
  }
  return {
    score: Math.round(score * 10) / 10,
    worstPhasePct: Math.round(worst.worstPhasePct),
    worstDeltaDeg: Math.round(worst.worstDeltaDeg * 10) / 10,
    reps: matches.length,
  };
}

export function matchTone(score: number): "good" | "warn" | "bad" {
  if (score >= 80) return "good";
  if (score >= 60) return "warn";
  return "bad";
}

/** Human-readable description used in the UI and in the coach copy. */
export function describeMatch(m: TemplateMatch): string {
  const dir = m.worstDeltaDeg > 0 ? "deeper/higher" : "shallower/lower";
  const tempo = m.durationRatio > 1.25 ? "slower than reference" : m.durationRatio < 0.8 ? "faster than reference" : "matched pace";
  const amp =
    Math.abs(m.peakGapDeg) >= 5
      ? ` · peak ${Math.abs(m.peakGapDeg).toFixed(0)} deg ${m.peakGapDeg > 0 ? "above" : "below"} the reference`
      : "";
  return `Mean deviation ${m.maeDeg.toFixed(1)} deg · biggest gap at ${Math.round(m.worstPhasePct)}% of the rep ` +
    `(${Math.abs(m.worstDeltaDeg).toFixed(0)} deg ${dir})${amp} · ${tempo}`;
}
