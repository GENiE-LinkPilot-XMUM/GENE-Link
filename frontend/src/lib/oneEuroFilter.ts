/**
 * One-Euro Filter (Casiez, Roussel, Vogel — CHI 2012)
 * Adaptive low-pass filter that suppresses jitter when movement is slow
 * while keeping minimal phase lag during fast joint motion.
 */

class LowPassFilter {
  private y = 0;
  private s = 0;
  private initialized = false;

  filter(value: number, alpha: number): number {
    if (!this.initialized) {
      this.initialized = true;
      this.y = value;
      this.s = value;
      return value;
    }
    this.y = value;
    this.s = alpha * value + (1 - alpha) * this.s;
    return this.s;
  }

  lastRaw(): number {
    return this.y;
  }

  hasLastRaw(): boolean {
    return this.initialized;
  }

  reset(): void {
    this.initialized = false;
    this.y = 0;
    this.s = 0;
  }
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private readonly xFilter = new LowPassFilter();
  private readonly dxFilter = new LowPassFilter();
  private lastTimestampSec: number | null = null;

  /**
   * @param minCutoff Minimum cutoff frequency (Hz). Lower = smoother when still. Default 1.2 Hz.
   * @param beta Speed coefficient. Higher = less lag during rapid motion. Default 0.04.
   * @param dCutoff Derivative cutoff frequency (Hz). Default 1.0 Hz.
   */
  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / dt);
  }

  filter(value: number, timestampSec: number): number {
    if (this.lastTimestampSec === null) {
      this.lastTimestampSec = timestampSec;
      return this.xFilter.filter(value, 1.0);
    }

    const dt = Math.max(timestampSec - this.lastTimestampSec, 1 / 240);
    this.lastTimestampSec = timestampSec;

    const dValue = this.xFilter.hasLastRaw()
      ? (value - this.xFilter.lastRaw()) / dt
      : 0;
    const edValue = this.dxFilter.filter(dValue, this.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    return this.xFilter.filter(value, this.alpha(cutoff, dt));
  }

  reset(): void {
    this.lastTimestampSec = null;
    this.xFilter.reset();
    this.dxFilter.reset();
  }
}
