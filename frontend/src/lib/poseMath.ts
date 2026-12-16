import { TargetSide } from "./types";

export interface Point3D {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface Point2D {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

/**
 * MediaPipe Pose Landmarker indices:
 * Left:  shoulder=11, hip=23, knee=25, ankle=27, oppositeHip=24
 * Right: shoulder=12, hip=24, knee=26, ankle=28, oppositeHip=23
 */
export const SIDE_INDICES = {
  L: { shoulder: 11, hip: 23, knee: 25, ankle: 27, oppositeHip: 24 },
  R: { shoulder: 12, hip: 24, knee: 26, ankle: 28, oppositeHip: 23 },
} as const;

export interface BiomechanicsFrame {
  side: "L" | "R";
  /** 3D (world-landmark) flexion: robust to camera obliquity, noisy in depth. */
  kneeFlexionDeg: number;
  slrElevationDeg: number;
  /** 2D (image-plane) flexion: exact when the limb rotates inside the image plane (side view). */
  kneeFlexion2DDeg: number;
  slrElevation2DDeg: number;
  valgusRatio: number;
  confidence: number;
  usedWorldLandmarks: boolean;
  joints2D: {
    shoulder: Point2D;
    hip: Point2D;
    knee: Point2D;
    ankle: Point2D;
    oppositeHip: Point2D;
  };
}

/** Compute interior angle (0..180 deg) at vertex b formed by 3D vectors (a-b) and (c-b). */
export function angle3D(a: Point3D, b: Point3D, c: Point3D): number {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v1z = a.z - b.z;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const v2z = c.z - b.z;

  const mag1 = Math.hypot(v1x, v1y, v1z);
  const mag2 = Math.hypot(v2x, v2y, v2z);
  if (mag1 < 1e-6 || mag2 < 1e-6) return 180;

  const dot = v1x * v2x + v1y * v2y + v1z * v2z;
  const cos = Math.max(-1, Math.min(1, dot / (mag1 * mag2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Knee flexion angle in degrees (0 deg = fully straight leg, 90 deg = right-angle bend).
 */
export function computeKneeFlexion3D(hip: Point3D, knee: Point3D, ankle: Point3D): number {
  return Math.max(0, Math.min(180, 180 - angle3D(hip, knee, ankle)));
}

/**
 * Straight Leg Raise (SLR) hip elevation angle in degrees.
 * Lying supine with straight leg -> shoulder-hip-knee interior angle ~180° -> elevation ~0°.
 * Raising leg to 45° -> interior angle ~135° -> elevation ~45°.
 */
export function computeSlrElevation3D(shoulder: Point3D, hip: Point3D, knee: Point3D): number {
  return Math.max(0, Math.min(120, 180 - angle3D(shoulder, hip, knee)));
}

/**
 * Frontal-plane medial knee collapse (knee valgus) ratio relative to leg length.
 * Positive value = knee caves inward toward the body midline (oppositeHip direction).
 * Uses 3D world x/y coordinates (metric meters, hip-centered) for perspective invariance.
 */
export function computeValgusRatio3D(
  hip: Point3D,
  knee: Point3D,
  ankle: Point3D,
  oppositeHip: Point3D
): number {
  const dy = ankle.y - hip.y;
  const t = Math.abs(dy) > 1e-4 ? (knee.y - hip.y) / dy : 0.5;
  const lineX = hip.x + (ankle.x - hip.x) * t;
  const devX = knee.x - lineX;
  const legLen = Math.hypot(ankle.x - hip.x, ankle.y - hip.y, ankle.z - hip.z);
  if (legLen < 1e-4) return 0;
  const medialDir = Math.sign(oppositeHip.x - hip.x) || 1;
  return (devX * medialDir) / legLen;
}

/**
 * Interior angle in the image plane, with x rescaled by the frame aspect ratio so a 16:9 frame does
 * not skew the result. Landmarks arrive normalised (x by width, y by height).
 */
export function angle2D(a: Point2D, b: Point2D, c: Point2D, aspect = 4 / 3): number {
  const ax = a.x * aspect;
  const bx = b.x * aspect;
  const cx = c.x * aspect;
  const v1x = ax - bx;
  const v1y = a.y - b.y;
  const v2x = cx - bx;
  const v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-6 || m2 < 1e-6) return 180;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

export const computeKneeFlexion2D = (hip: Point2D, knee: Point2D, ankle: Point2D, aspect = 4 / 3): number =>
  Math.max(0, Math.min(180, 180 - angle2D(hip, knee, ankle, aspect)));

export const computeSlrElevation2D = (shoulder: Point2D, hip: Point2D, knee: Point2D, aspect = 4 / 3): number =>
  Math.max(0, Math.min(120, 180 - angle2D(shoulder, hip, knee, aspect)));

export function selectSide(
  landmarks2D: Point2D[],
  preferred: TargetSide
): "L" | "R" {
  const score = (k: "L" | "R") => {
    const idx = SIDE_INDICES[k];
    return (
      (landmarks2D[idx.hip]?.visibility ?? 0) +
      (landmarks2D[idx.knee]?.visibility ?? 0) +
      (landmarks2D[idx.ankle]?.visibility ?? 0)
    );
  };
  const sL = score("L");
  const sR = score("R");
  if (preferred === "L" || preferred === "R") {
    const chosen = preferred === "L" ? sL : sR;
    const other = preferred === "L" ? sR : sL;
    // If the locked surgical side is occluded in a side-view shot (facing the other way),
    // fall back to the clearly visible camera-facing leg rather than dropping the skeleton.
    if (chosen < 1.35 && other >= 1.95) {
      return preferred === "L" ? "R" : "L";
    }
    return preferred;
  }
  return sL >= sR ? "L" : "R";
}

export function extractBiomechanics(
  landmarks2D: Point2D[],
  worldLandmarks: Point3D[] | undefined,
  preferredSide: TargetSide,
  aspect = 4 / 3
): BiomechanicsFrame | null {
  if (!landmarks2D || landmarks2D.length < 29) return null;
  const side = selectSide(landmarks2D, preferredSide);
  const idx = SIDE_INDICES[side];

  const hasWorld = Boolean(worldLandmarks && worldLandmarks.length >= 29);
  const src3D: Point3D[] = hasWorld
    ? (worldLandmarks as Point3D[])
    : landmarks2D.map((p) => ({ x: p.x, y: p.y, z: p.z ?? 0, visibility: p.visibility }));

  const shoulder3D = src3D[idx.shoulder];
  const hip3D = src3D[idx.hip];
  const knee3D = src3D[idx.knee];
  const ankle3D = src3D[idx.ankle];
  const oppHip3D = src3D[idx.oppositeHip];

  const confidence =
    ((landmarks2D[idx.hip]?.visibility ?? 0.8) +
      (landmarks2D[idx.knee]?.visibility ?? 0.8) +
      (landmarks2D[idx.ankle]?.visibility ?? 0.8)) /
    3;

  const sh2 = landmarks2D[idx.shoulder];
  const hp2 = landmarks2D[idx.hip];
  const kn2 = landmarks2D[idx.knee];
  const ak2 = landmarks2D[idx.ankle];

  return {
    side,
    kneeFlexionDeg: computeKneeFlexion3D(hip3D, knee3D, ankle3D),
    slrElevationDeg: computeSlrElevation3D(shoulder3D, hip3D, knee3D),
    kneeFlexion2DDeg: computeKneeFlexion2D(hp2, kn2, ak2, aspect),
    slrElevation2DDeg: computeSlrElevation2D(sh2, hp2, kn2, aspect),
    valgusRatio: computeValgusRatio3D(hip3D, knee3D, ankle3D, oppHip3D),
    confidence,
    usedWorldLandmarks: hasWorld,
    joints2D: {
      shoulder: landmarks2D[idx.shoulder],
      hip: landmarks2D[idx.hip],
      knee: landmarks2D[idx.knee],
      ankle: landmarks2D[idx.ankle],
      oppositeHip: landmarks2D[idx.oppositeHip],
    },
  };
}
