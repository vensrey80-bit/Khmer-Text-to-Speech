import React, { useEffect, useMemo, useRef, useState } from "react";

export interface SpeakingAvatarProps {
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  isPlaying: boolean;
  text?: string;
  currentTime?: number;
  duration?: number;
  avatarUrl?: string;
  voiceName: string;
  voiceId?: string;
  size?: number;
  onClick?: () => void;
  className?: string;
}

type Viseme = "smile" | "closed" | "small" | "wide" | "round" | "open";

interface AudioPipeline {
  ctx: AudioContext;
  analyser: AnalyserNode;
  data: Uint8Array<ArrayBuffer>;
}

const audioPipelineCache = new WeakMap<HTMLAudioElement, AudioPipeline>();
const skinColorCache = new Map<string, string>();
const DEFAULT_SKIN_COLOR = "#D9A078";

function getOrCreateAudioPipeline(el: HTMLAudioElement): AudioPipeline | null {
  const existing = audioPipelineCache.get(el);
  if (existing) {
    if (existing.ctx.state === "suspended") {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.58;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    const pipeline: AudioPipeline = { ctx, analyser, data };
    audioPipelineCache.set(el, pipeline);
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return pipeline;
  } catch {
    return null;
  }
}

function extractSkinHexFromSvgText(svgText: string): string {
  // Prefer the large face contour path in our 160x160 avatars
  const faceMatch =
    svgText.match(/d="M4[3-7]\s+(?:58|60|62|64|65)[^"]*"\s+fill="(#[0-9A-Fa-f]{6})"/) ||
    svgText.match(/fill="(#[0-9A-Fa-f]{6})"[^>]*d="M4[3-7]\s+(?:58|60|62|64|65)/);
  if (faceMatch?.[1]) return faceMatch[1];

  // Fallback: look for warm skin hex tones used across all 57 avatars
  const hexes = svgText.match(/#[0-9A-Fa-f]{6}/g) ?? [];
  for (const hex of hexes) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    if (r >= 150 && r <= 245 && g >= 100 && g <= 215 && b >= 65 && b <= 185 && r > g && g > b) {
      return hex;
    }
  }
  return DEFAULT_SKIN_COLOR;
}

function useAvatarSkinColor(avatarUrl?: string): string {
  const [skinColor, setSkinColor] = useState<string>(() =>
    avatarUrl ? skinColorCache.get(avatarUrl) || DEFAULT_SKIN_COLOR : DEFAULT_SKIN_COLOR
  );

  useEffect(() => {
    if (!avatarUrl || !avatarUrl.startsWith("/")) {
      setSkinColor(DEFAULT_SKIN_COLOR);
      return;
    }
    const cached = skinColorCache.get(avatarUrl);
    if (cached) {
      setSkinColor(cached);
      return;
    }
    let active = true;
    fetch(avatarUrl)
      .then((r) => (r.ok ? r.text() : ""))
      .then((txt) => {
        if (!active || !txt) return;
        const hex = extractSkinHexFromSvgText(txt);
        skinColorCache.set(avatarUrl, hex);
        setSkinColor(hex);
      })
      .catch(() => {
        if (active) setSkinColor(DEFAULT_SKIN_COLOR);
      });
    return () => {
      active = false;
    };
  }, [avatarUrl]);

  return skinColor;
}

function classifyCharViseme(ch: string): { viseme: Viseme; open: number } {
  if (!ch || /[\s,.;:!?។៕៖\-–—()[\]"'“”‘’/]/.test(ch)) {
    return { viseme: "smile", open: 0 };
  }
  // Bilabial consonants (lips press closed briefly)
  if (/[មបពផភmbpMBP]/.test(ch)) {
    return { viseme: "closed", open: 0.08 };
  }
  // Wide / spread vowels & sibilants
  if (/[ីិេៃឹឺសហeiEIsSzZ]/.test(ch)) {
    return { viseme: "wide", open: 0.42 };
  }
  // Rounded vowels
  if (/[ូួុៅំះouOUwW]/.test(ch)) {
    return { viseme: "round", open: 0.62 };
  }
  // Open vowels
  if (/[ាោែើអaA]/.test(ch)) {
    return { viseme: "open", open: 0.92 };
  }
  // Default spoken syllable shape
  return { viseme: "small", open: 0.5 };
}

function cleanDisplayText(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSpokenChunks(raw?: string): string[] {
  const clean = cleanDisplayText(raw);
  if (!clean) return [];
  // Keep Khmer spaces/clauses and Latin words cleanly grouped
  const bySpace = clean.split(/(\s+)/).filter((part) => part.trim().length > 0);
  if (bySpace.length > 1) return bySpace;
  // Single long Khmer sentence with no spaces: slice into readable 7-char rhythm chunks
  const chars = Array.from(clean);
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += 7) {
    chunks.push(chars.slice(i, i + 7).join(""));
  }
  return chunks;
}

export const SpeakingAvatar: React.FC<SpeakingAvatarProps> = ({
  audioRef,
  isPlaying,
  text,
  currentTime = 0,
  duration = 0,
  avatarUrl,
  voiceName,
  size = 128,
  onClick,
  className = "",
}) => {
  const skinColor = useAvatarSkinColor(avatarUrl);
  const [viseme, setViseme] = useState<Viseme>("smile");
  const [openness, setOpenness] = useState(0);
  const [energy, setEnergy] = useState(0);
  const [headY, setHeadY] = useState(0);
  const [headTilt, setHeadTilt] = useState(0);
  const [handLift, setHandLift] = useState(0);
  const [blinking, setBlinking] = useState(false);

  const smoothEnergyRef = useRef(0);
  const phaseRef = useRef(0);
  const prefersReducedMotion = useMemo(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  const cleanedText = useMemo(() => cleanDisplayText(text), [text]);
  const textChars = useMemo(() => Array.from(cleanedText), [cleanedText]);

  // Keep latest values in refs so rAF loop stays buttery without restarting
  const timeRef = useRef(currentTime);
  const durRef = useRef(duration);
  timeRef.current = currentTime;
  durRef.current = duration;

  // Natural blinking timer
  useEffect(() => {
    if (!isPlaying || prefersReducedMotion) {
      setBlinking(false);
      return;
    }
    let timeoutId: number;
    let blinkOffId: number;
    const scheduleBlink = () => {
      const waitMs = 2400 + Math.random() * 2600;
      timeoutId = window.setTimeout(() => {
        setBlinking(true);
        blinkOffId = window.setTimeout(() => {
          setBlinking(false);
          scheduleBlink();
        }, 125);
      }, waitMs);
    };
    scheduleBlink();
    return () => {
      window.clearTimeout(timeoutId);
      window.clearTimeout(blinkOffId);
    };
  }, [isPlaying, prefersReducedMotion]);

  // Real-time lip-sync & body gesture animation loop
  useEffect(() => {
    if (!isPlaying) {
      smoothEnergyRef.current = 0;
      setViseme("smile");
      setOpenness(0);
      setEnergy(0);
      setHeadY(0);
      setHeadTilt(0);
      setHandLift(0);
      return;
    }

    const audioEl = audioRef?.current ?? null;
    const pipeline = audioEl ? getOrCreateAudioPipeline(audioEl) : null;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTs) / 1000));
      lastTs = now;
      phaseRef.current += dt;

      // Determine current character hint from text timeline
      const t = audioEl?.currentTime ?? timeRef.current;
      const d =
        audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
          ? audioEl.duration
          : durRef.current;
      const ratio = d > 0 ? Math.max(0, Math.min(0.999, t / d)) : (phaseRef.current * 0.16) % 1;
      const charIdx =
        textChars.length > 0 ? Math.floor(ratio * textChars.length) : 0;
      const ch = textChars[charIdx] || "";
      const textHint = classifyCharViseme(ch);

      let rawLevel = 0;
      let highRatio = 0.4;

      if (pipeline) {
        pipeline.analyser.getByteFrequencyData(pipeline.data);
        const len = pipeline.data.length;
        let lowSum = 0;
        let midSum = 0;
        let highSum = 0;
        const lowEnd = Math.min(len, 14);
        const midEnd = Math.min(len, 38);
        const highEnd = Math.min(len, 80);
        for (let i = 2; i < lowEnd; i++) lowSum += pipeline.data[i];
        for (let i = lowEnd; i < midEnd; i++) midSum += pipeline.data[i];
        for (let i = midEnd; i < highEnd; i++) highSum += pipeline.data[i];
        const lowAvg = lowSum / Math.max(1, lowEnd - 2) / 255;
        const midAvg = midSum / Math.max(1, midEnd - lowEnd) / 255;
        const highAvg = highSum / Math.max(1, highEnd - midEnd) / 255;
        rawLevel = Math.min(1, lowAvg * 1.15 + midAvg * 0.95);
        highRatio = highAvg / Math.max(0.06, lowAvg + midAvg + highAvg);
      }

      // Fallback / blend with text-driven syllable cadence if analyser yields zero
      const syllablePulse =
        0.5 + 0.5 * Math.sin(phaseRef.current * 11.5) * 0.65 + 0.35 * Math.sin(phaseRef.current * 6.2);
      const effectiveRaw =
        rawLevel > 0.035
          ? rawLevel
          : textHint.viseme === "smile"
          ? 0.05
          : Math.min(0.88, textHint.open * (0.55 + 0.45 * syllablePulse));

      smoothEnergyRef.current += (effectiveRaw - smoothEnergyRef.current) * Math.min(1, dt * 18);
      const lvl = smoothEnergyRef.current;

      // Pick expressive viseme combining real audio timbre & Khmer text character
      let nextViseme: Viseme = "smile";
      if (lvl < 0.09) {
        nextViseme = "smile";
      } else if (lvl < 0.16 && textHint.viseme === "closed") {
        nextViseme = "closed";
      } else if (lvl > 0.56) {
        nextViseme = textHint.viseme === "round" ? "round" : "open";
      } else if (highRatio > 0.34 || textHint.viseme === "wide") {
        nextViseme = "wide";
      } else if (textHint.viseme === "round") {
        nextViseme = "round";
      } else {
        nextViseme = "small";
      }

      setViseme(nextViseme);
      setOpenness(Math.max(0, Math.min(1, lvl)));
      setEnergy(lvl);

      if (!prefersReducedMotion) {
        const p = phaseRef.current;
        setHeadY(-lvl * 2.8 + Math.sin(p * 3.1) * 1.1);
        setHeadTilt(Math.sin(p * 2.3) * (1.2 + lvl * 2.4));
        setHandLift(lvl * 1.0);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, audioRef, textChars, prefersReducedMotion]);

  const showDynamicMouth = isPlaying && viseme !== "smile";
  const ringScale = 1 + energy * 0.14;
  const ringOpacity = isPlaying ? 0.18 + energy * 0.38 : 0;

  // Expressive mouth geometry inside 160x160 coordinate system (mouth center x=80, y=100)
  const mouthOpenH = 3.5 + openness * 11.5;
  const mouthWideW =
    viseme === "wide"
      ? 11.5
      : viseme === "round"
      ? 5.8
      : viseme === "open"
      ? 9.2
      : 7.8;

  const isCompact = size < 72;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      aria-label={`${voiceName}${isPlaying ? " (កំពុងនិយាយ)" : ""}`}
      title={onClick ? (isPlaying ? "ចុចដើម្បីផ្អាក" : "ចុចដើម្បីចាក់ស្តាប់") : voiceName}
      className={`relative inline-flex items-center justify-center shrink-0 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-full ${
        onClick ? "cursor-pointer" : "cursor-default"
      } ${className}`}
      style={{ width: size, height: size }}
    >
      {/* Audio-reactive acoustic ring */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full border-2 border-blue-600/60"
        style={{
          transform: `scale(${ringScale})`,
          opacity: ringOpacity,
          transition: "transform 80ms ease-out, opacity 120ms ease-out",
        }}
      />
      {!isCompact && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full border border-blue-500/35"
          style={{
            transform: `scale(${1 + energy * 0.24})`,
            opacity: isPlaying ? energy * 0.45 : 0,
            transition: "transform 110ms ease-out, opacity 150ms ease-out",
          }}
        />
      )}

      {/* Animated character body container */}
      <div
        className="relative w-full h-full rounded-full overflow-hidden border border-slate-200 bg-slate-100"
        style={{
          transform: `translate3d(0, ${headY.toFixed(2)}px, 0) rotate(${headTilt.toFixed(2)}deg) scale(${(
            1 +
            energy * 0.03
          ).toFixed(3)})`,
          transition: isPlaying ? "transform 75ms ease-out" : "transform 220ms ease-out",
          willChange: "transform",
        }}
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={voiceName}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover block"
          />
        ) : (
          /* Clean illustrated speaking character fallback when no SVG avatar is attached */
          <svg
            viewBox="0 0 160 160"
            className="w-full h-full block"
            aria-hidden="true"
          >
            <rect width="160" height="160" rx="80" fill="#E0F2FE" />
            <path d="M24 162c2-36 22-56 56-56s54 20 56 56" fill="#1D4ED8" />
            <path d="M64 95h32v28c-8 11-24 11-32 0z" fill="#BD8058" />
            <path d="M44 62c0-26 15-40 36-40s36 14 36 40v18c0 25-17 40-36 40S44 105 44 80z" fill="#D9A078" />
            <path d="M43 64c0-27 16-42 37-42s37 15 37 42c-10-12-23-17-37-17s-27 5-37 17z" fill="#1E293B" />
            <circle cx="64" cy="74" r="3.2" fill="#1E293B" />
            <circle cx="96" cy="74" r="3.2" fill="#1E293B" />
            <path d="M58 64q5-2.5 10 0m24 0q5-2.5 10 0" fill="none" stroke="#1E293B" strokeWidth="2.5" strokeLinecap="round" />
            <path d="M80 78l-3 12h7" fill="none" stroke="#A86B49" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M70 98q10 8 20 0" fill="none" stroke="#8E4234" strokeWidth="3" strokeLinecap="round" />
          </svg>
        )}

        {/* Real-time Lip-Sync Mouth & Blink Overlay */}
        <svg
          viewBox="0 0 160 160"
          className="pointer-events-none absolute inset-0 w-full h-full"
          aria-hidden="true"
        >
          {/* Subtle natural eyelids during blink */}
          {blinking && (
            <>
              <ellipse cx="63" cy="74" rx="8.5" ry="6" fill={skinColor} />
              <ellipse cx="97" cy="74" rx="8.5" ry="6" fill={skinColor} />
              <path
                d="M57 74q6 3 12 0"
                fill="none"
                stroke="#2D2329"
                strokeWidth="2.6"
                strokeLinecap="round"
              />
              <path
                d="M91 74q6 3 12 0"
                fill="none"
                stroke="#2D2329"
                strokeWidth="2.6"
                strokeLinecap="round"
              />
            </>
          )}

          {/* Expressive mouth shapes matched seamlessly over the drawn static mouth */}
          {showDynamicMouth && (
            <g>
              {/* Skin-toned soft mask covering the static smile stroke cleanly */}
              <ellipse cx="80" cy="101.5" rx="14.5" ry="8.5" fill={skinColor} />

              {viseme === "closed" && (
                <path
                  d="M71.5 100.5 Q80 101.8 88.5 100.5"
                  fill="none"
                  stroke="#7F372D"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
              )}

              {viseme === "wide" && (
                <g>
                  <path
                    d={`M${80 - mouthWideW} 98.5 Q80 ${99.5 + mouthOpenH * 0.9} ${80 + mouthWideW} 98.5 Q80 96.5 ${80 - mouthWideW} 98.5 Z`}
                    fill="#5B1E1B"
                    stroke="#8B3D32"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  {/* Upper teeth glint */}
                  <rect
                    x={80 - mouthWideW * 0.7}
                    y="98"
                    width={mouthWideW * 1.4}
                    height="2.8"
                    rx="1.2"
                    fill="#FFFDF9"
                  />
                </g>
              )}

              {viseme === "round" && (
                <g>
                  <ellipse
                    cx="80"
                    cy="101"
                    rx={mouthWideW}
                    ry={Math.max(4.5, mouthOpenH * 0.58)}
                    fill="#521917"
                    stroke="#8B3D32"
                    strokeWidth="2.1"
                  />
                  <ellipse
                    cx="80"
                    cy={101 + Math.max(1.5, mouthOpenH * 0.25)}
                    rx={mouthWideW * 0.55}
                    ry={Math.max(1.8, mouthOpenH * 0.16)}
                    fill="#DC6E72"
                    opacity="0.88"
                  />
                </g>
              )}

              {(viseme === "open" || viseme === "small") && (
                <g>
                  <path
                    d={`M${80 - mouthWideW} 98 Q80 ${99.5 + mouthOpenH} ${80 + mouthWideW} 98 Q80 ${95.8} ${80 - mouthWideW} 98 Z`}
                    fill="#4E1715"
                    stroke="#8B3D32"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  {/* Upper teeth */}
                  <path
                    d={`M${80 - mouthWideW * 0.68} 97.6 Q80 99.6 ${80 + mouthWideW * 0.68} 97.6`}
                    fill="none"
                    stroke="#FFFDF9"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                  {/* Tongue */}
                  {mouthOpenH > 5.5 && (
                    <ellipse
                      cx="80"
                      cy={99.2 + mouthOpenH * 0.4}
                      rx={mouthWideW * 0.52}
                      ry={Math.min(3.8, mouthOpenH * 0.24)}
                      fill="#E06F73"
                    />
                  )}
                </g>
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Expressive hand/gesture accents visible on full stage size when speaking */}
      {!isCompact && !prefersReducedMotion && (
        <>
          <svg
            aria-hidden="true"
            viewBox="0 0 28 28"
            className="pointer-events-none absolute -left-2 bottom-2 w-7 h-7"
            style={{
              opacity: isPlaying ? 0.92 : 0,
              transform: `translate3d(0, ${(-handLift * 10).toFixed(1)}px, 0) rotate(${(
                -18 +
                Math.sin(phaseRef.current * 6.2) * 14 * handLift
              ).toFixed(1)}deg) scale(${(0.85 + handLift * 0.2).toFixed(2)})`,
              transition: isPlaying ? "transform 90ms ease-out, opacity 180ms ease-out" : "opacity 220ms ease-out",
            }}
          >
            <path
              d="M17 22c-5 0-8-3.5-8-8V7.5a2 2 0 0 1 4 0V11V5.5a2 2 0 0 1 4 0V11V6.5a2 2 0 0 1 4 0V13c0 5-1.5 9-4 9Z"
              fill={skinColor}
              stroke="#7C4D33"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          <svg
            aria-hidden="true"
            viewBox="0 0 28 28"
            className="pointer-events-none absolute -right-2 bottom-3 w-7 h-7"
            style={{
              opacity: isPlaying ? 0.9 : 0,
              transform: `scaleX(-1) translate3d(0, ${(-handLift * 12).toFixed(1)}px, 0) rotate(${(
                -14 +
                Math.cos(phaseRef.current * 5.6) * 15 * handLift
              ).toFixed(1)}deg) scale(${(0.85 + handLift * 0.2).toFixed(2)})`,
              transition: isPlaying ? "transform 90ms ease-out, opacity 180ms ease-out" : "opacity 220ms ease-out",
            }}
          >
            <path
              d="M17 22c-5 0-8-3.5-8-8V7.5a2 2 0 0 1 4 0V11V5.5a2 2 0 0 1 4 0V11V6.5a2 2 0 0 1 4 0V13c0 5-1.5 9-4 9Z"
              fill={skinColor}
              stroke="#7C4D33"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
        </>
      )}
    </button>
  );
};

interface LiveSpokenTextProps {
  text?: string;
  isPlaying: boolean;
  currentTime?: number;
  duration?: number;
  className?: string;
}

export const LiveSpokenText: React.FC<LiveSpokenTextProps> = ({
  text,
  isPlaying,
  currentTime = 0,
  duration = 0,
  className = "",
}) => {
  const chunks = useMemo(() => splitSpokenChunks(text), [text]);
  if (chunks.length === 0) return null;

  const activeIndex =
    isPlaying && duration > 0
      ? Math.min(
          chunks.length - 1,
          Math.max(0, Math.floor((currentTime / duration) * chunks.length))
        )
      : -1;

  return (
    <p
      className={`text-xs leading-relaxed text-slate-600 ${className}`}
      style={{ fontFamily: "var(--font-khmer)" }}
    >
      {chunks.map((chunk, idx) => {
        const isActive = idx === activeIndex;
        const isPast = activeIndex >= 0 && idx < activeIndex;
        return (
          <React.Fragment key={idx}>
            <span
              className={`rounded px-0.5 transition-colors duration-150 ${
                isActive
                  ? "bg-blue-100 text-blue-900 font-semibold"
                  : isPast
                  ? "text-slate-900"
                  : "text-slate-500"
              }`}
            >
              {chunk}
            </span>{" "}
          </React.Fragment>
        );
      })}
    </p>
  );
};
