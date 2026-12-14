import { FaultReason } from "./exerciseFsm";

const CUE_MESSAGES: Record<FaultReason | "rep_done" | "session_start", string> = {
  knee_valgus: "Keep your knee aligned over your toes.",
  extension_lag: "Straighten your knee. Avoid extension lag.",
  over_limit: "Stop. You exceeded your safe angle limit.",
  rep_done: "Good rep.",
  session_start: "Session started. Stay within your safe range.",
};

export type CoachCueKey = FaultReason | "rep_done" | "session_start" | "agent" | "guide";
export const COACH_CUE_EVENT = "kp-coach-cue";

export function emitCoachCue(key: CoachCueKey, text: string, alert = false): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(COACH_CUE_EVENT, { detail: { key, text, alert } }));
}

/**
 * Browser-native Web Speech API wrapper with per-cue cooldown so 30fps pose
 * inference never floods the speech queue.
 */
export class VoiceCoach {
  private enabled = true;
  private lastSpokenAt: Record<string, number> = {};
  private readonly cooldownMs = 3800;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.stop();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  speakCue(key: FaultReason | "rep_done" | "session_start", customText?: string): void {
    if (typeof window === "undefined") return;

    const now = Date.now();
    const last = this.lastSpokenAt[key] ?? 0;
    const minInterval = key === "rep_done" ? 1400 : this.cooldownMs;
    if (now - last < minInterval) return;

    const canSpeak = this.enabled && "speechSynthesis" in window;
    // Avoid overlapping long fault cues with minor rep cues
    if (key === "rep_done" && canSpeak && window.speechSynthesis.speaking) return;

    this.lastSpokenAt[key] = now;
    const text = customText ?? CUE_MESSAGES[key];
    // The pixel pet shows every cue, even with voice muted
    emitCoachCue(key, text);
    if (!canSpeak) return;

    if (key === "over_limit" || key === "knee_valgus" || key === "extension_lag") {
      window.speechSynthesis.cancel();
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 1.05;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);
  }

  stop(): void {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }
}
