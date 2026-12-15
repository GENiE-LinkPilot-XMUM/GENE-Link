"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { COACH_CUE_EVENT, CoachCueKey, isVoiceEnabled } from "@/lib/voiceCoach";

/**
 * 大肥鱼 (Big Fat Fish): an original pixel pet that mirrors every VoiceCoach cue as a mood + speech bubble,
 * and speaks page guidance when tapped (browsers only allow speech after a user gesture).
 */
type Mood = "idle" | "happy" | "warn" | "stop";

const MOOD_OF: Record<CoachCueKey, Mood> = {
  rep_done: "happy",
  session_start: "happy",
  agent: "happy",
  guide: "idle",
  knee_valgus: "warn",
  extension_lag: "warn",
  over_limit: "stop",
};

const BODY: Record<Mood, string> = { idle: "#ff9f43", happy: "#ffb347", warn: "#facc15", stop: "#f87171" };

const GUIDE: Record<string, string> = {
  "/onboarding": "Hi, I'm Big Fat Fish! Upload your discharge PDF and I'll set your safe limits for this week.",
  "/train": "Get your whole body in the camera. I'll shout if your knee drifts or you pass your safe angle.",
  "/dashboard": "Here's your streak and range of motion. Don't let the streak sink!",
  "/clinician": "These patients need a look today. Open their decisions to see why the agent paused or slowed them.",
};

// 20x13 sprite, fish faces right. o outline, b body, l belly, f fin, w eye shine, e eye, p blush, m mouth
const SPRITE = [
  "........fff.........",
  "......ooooooo.......",
  "....oobbbbbbbbo.....",
  "oo.obbbbbbbbbbbo....",
  "ofoobbbbbbbbbbwbo...",
  "offobbbbbbbbbbeebo..",
  ".ofbbbbbbbbbbbeebo..",
  ".obbbbbllllllbbbbbo.",
  "offobllllllllbppbbo.",
  "ofooblllllllllbbmbo.",
  "oo.oblllllllllbbbo..",
  "....oollllllllbo....",
  "......ooooooooo.....",
];

function colorOf(ch: string, mood: Mood): string | null {
  switch (ch) {
    case "o": return "#3b2a1a";
    case "b": return BODY[mood];
    case "l": return "#fff3e0";
    case "f": return "#e8590c";
    case "w": return "#ffffff";
    case "e": return "#1f1f1f";
    case "p": return "#ff8fab";
    case "m": return mood === "stop" ? "#7f1d1d" : "#3b2a1a";
    default: return null;
  }
}

function say(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || !isVoiceEnabled()) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.pitch = 1.4; // a little squeaky, it's a fish
  window.speechSynthesis.speak(u);
}

export function PixelPet() {
  const pathname = usePathname();
  const [mood, setMood] = useState<Mood>("idle");
  const [bubble, setBubble] = useState("Tap me for help!");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    // the first-visit hint must not sit on top of content forever
    timer.current = setTimeout(() => setBubble(""), 6000);
    const onCue = (e: Event) => {
      const { key, text, alert } = (e as CustomEvent<{ key: CoachCueKey; text: string; alert?: boolean }>).detail;
      setMood(alert ? "stop" : MOOD_OF[key] ?? "idle");
      setBubble(text);
      if (key === "agent") say(text); // fault/rep cues are already spoken by VoiceCoach
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { setMood("idle"); setBubble(""); }, key === "agent" ? 9000 : 4000);
    };
    window.addEventListener(COACH_CUE_EVENT, onCue);
    return () => { window.removeEventListener(COACH_CUE_EVENT, onCue); clearTimeout(timer.current); };
  }, []);

  const guide = () => {
    const text = GUIDE[pathname] ?? GUIDE["/onboarding"];
    setMood("happy");
    setBubble(text);
    say(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { setMood("idle"); setBubble(""); }, 8000);
  };

  const motion = mood === "stop" ? "animate-pulse" : mood === "happy" ? "animate-bounce" : "";

  return (
    <div className="fixed bottom-3 right-3 sm:bottom-4 sm:right-4 z-50 flex items-end gap-2 pointer-events-none">
      {bubble && (
        <div role="status" aria-live="polite" title="Click to hide" onClick={() => setBubble("")}
          className="pointer-events-auto cursor-pointer max-w-[240px] rounded-2xl bg-white px-3 py-2 text-[13px] leading-snug shadow-lg border border-black/10">
          {bubble}
        </div>
      )}
      <button type="button" onClick={guide} aria-label="Big Fat Fish: tap for voice guidance"
        className={`pointer-events-auto ${motion}`} title="Tap for voice guidance">
        <svg viewBox="0 0 20 13" shapeRendering="crispEdges" className="w-[68px] h-[44px] sm:w-[100px] sm:h-[65px]">
          {SPRITE.flatMap((row, y) =>
            [...row].map((ch, x) => {
              const fill = colorOf(ch, mood);
              return fill ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={fill} /> : null;
            })
          )}
        </svg>
      </button>
    </div>
  );
}
