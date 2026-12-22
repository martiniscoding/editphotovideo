"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Scene from "./Scene";
import { usePlayhead, usePrefersReducedMotion, useScrub } from "./useScrub";

const CLIP_SECONDS = 12;
const FRAMES = 10;
const WIPE_LOW = 0.18;
const WIPE_HIGH = 0.82;

type Mode = "photo" | "video";

const TOOLS: Record<Mode, string[]> = {
  photo: ["Crop", "Exposure", "Colour", "Text", "Cut out"],
  video: ["Trim", "Split", "Captions", "Audio", "Speed"],
};

function timecode(seconds: number) {
  const s = Math.floor(seconds);
  const f = Math.floor((seconds - s) * 24);
  return `00:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

/* Deterministic waveform: a seeded formula rather than Math.random, so the
   server and the browser draw the same bars and hydration stays quiet. */
function amplitude(i: number) {
  const a = Math.sin(i * 0.7) * 0.5 + Math.sin(i * 1.9 + 1.2) * 0.3;
  return 0.26 + Math.abs(a) * 0.68;
}

function ToolIcon({ name }: { name: string }) {
  const d: Record<string, string> = {
    Crop: "M5 1v13h13M1 5h13v13",
    Exposure: "M10 3v14M3 10h14M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6",
    Colour: "M10 2a8 8 0 1 0 0 16c1 0 1.6-.7 1.6-1.5 0-1.4 1-1.9 2.2-1.9H16a4 4 0 0 0 0-8h-1",
    Text: "M3 4h14M10 4v12M7 16h6",
    "Cut out": "M4 4l12 12M16 4L4 16",
    Trim: "M4 3v14M16 3v14M4 10h12",
    Split: "M10 2v16M4 6h3M13 6h3M4 14h3M13 14h3",
    Captions: "M2 4h16v12H2zM5 9h4M11 9h4M5 12h7",
    Audio: "M3 10v0M3 7v6M7 4v12M11 6v8M15 3v14M19 8v4",
    Speed: "M10 17a7 7 0 1 1 7-7M10 10l4-3",
  };
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d={d[name] ?? "M4 4h12v12H4z"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Readout({ label, value, unit }: { label: string; value: number; unit?: string }) {
  const pct = Math.round(Math.abs(value) * 100);
  const shown = value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-[0.75rem]">
        <span className="text-shell-text">{label}</span>
        <span className="font-mono tabular-nums text-shell-ink">
          {shown}
          {unit}
        </span>
      </div>
      <div className="mt-1.5 h-1 rounded-full bg-shell-3">
        <div
          className="h-full rounded-full bg-violet transition-[width] duration-75"
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
    </div>
  );
}

export default function EditorDemo() {
  const [mode, setMode] = useState<Mode>("photo");
  const [pinned, setPinned] = useState(false);
  const reduced = usePrefersReducedMotion();
  const tabsRef = useRef<HTMLDivElement>(null);

  const pin = useCallback(() => setPinned(true), []);

  const {
    value: wipeValue,
    setValue: setWipe,
    trackRef: photoTrackRef,
    trackProps: photoTrackProps,
    onKeyDown: onPhotoKeyDown,
  } = useScrub(0.46, pin);

  const {
    value: clipValue,
    setValue: setClip,
    trackRef: videoTrackRef,
    trackProps: videoTrackProps,
    onKeyDown: onVideoKeyDown,
  } = useScrub(0.28, pin);
  const direction = useRef(-1);

  /* The photo wipe sweeps back and forth between the two labelled edges so
     both the original and the graded version stay on screen. */
  usePlayhead({
    playing: !pinned && mode === "photo",
    onFrame: (dt) =>
      setWipe((v) => {
        let next = v + (direction.current * dt) / 6;
        if (next <= WIPE_LOW) {
          next = WIPE_LOW;
          direction.current = 1;
        } else if (next >= WIPE_HIGH) {
          next = WIPE_HIGH;
          direction.current = -1;
        }
        return next;
      }),
  });

  /* The clip just plays and loops. */
  usePlayhead({
    playing: !pinned && mode === "video",
    onFrame: (dt) => setClip((v) => (v + dt / CLIP_SECONDS) % 1),
  });

  /* Alternate the two editors so a first-time visitor sees both without
     touching anything. Stops for good once somebody picks a tab. */
  useEffect(() => {
    if (pinned || reduced) return;
    const id = setInterval(
      () => setMode((m) => (m === "photo" ? "video" : "photo")),
      7000,
    );
    return () => clearInterval(id);
  }, [pinned, reduced]);

  const choose = (next: Mode) => {
    setMode(next);
    setPinned(true);
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next: Mode = mode === "photo" ? "video" : "photo";
    choose(next);
    const buttons = tabsRef.current?.querySelectorAll("button");
    buttons?.[next === "photo" ? 0 : 1]?.focus();
  };

  const wipe = wipeValue * 100;
  const graded = 1 - wipeValue;
  const playPct = clipValue * 100;
  const isPhoto = mode === "photo";

  return (
    <div className="relative">
      {/* Ambient light behind the window. Decorative only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-10 bottom-0 -z-10 overflow-hidden"
      >
        <div
          className="epv-drift absolute left-1/2 top-0 h-[26rem] w-[38rem] -translate-x-1/2 rounded-full bg-violet/15 blur-[90px]"
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-shell-line bg-shell shadow-[0_40px_90px_-40px_rgba(22,16,28,0.35)]">
        {/* ---------------- window chrome ---------------- */}
        <div className="flex items-center gap-3 border-b border-shell-line bg-shell-2 px-3 py-2.5 sm:gap-4 sm:px-4">
          <div aria-hidden="true" className="hidden shrink-0 gap-1.5 sm:flex">
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
            <span className="h-2.5 w-2.5 rounded-full bg-mist-deep" />
          </div>

          <div
            ref={tabsRef}
            role="tablist"
            aria-label="Choose an editor"
            className="flex gap-1 rounded-full bg-shell p-1"
          >
            {(["photo", "video"] as Mode[]).map((m) => {
              const active = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  id={`tab-${m}`}
                  aria-selected={active}
                  aria-controls={`panel-${m}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => choose(m)}
                  onKeyDown={onTabKey}
                  className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-[0.8125rem] font-semibold capitalize transition-colors sm:px-4 ${
                    active
                      ? "bg-ink text-paper"
                      : "text-shell-text hover:text-ink"
                  }`}
                >
                  <ToolIcon name={m === "photo" ? "Crop" : "Trim"} />
                  {m}
                </button>
              );
            })}
          </div>

          <p
            aria-hidden="true"
            className="ml-auto hidden truncate font-mono text-[0.75rem] text-shell-text md:block"
          >
            {isPhoto ? "lake-trip.jpg" : "lake-trip.mp4"}
          </p>

          <span
            aria-hidden="true"
            className="ml-auto flex shrink-0 items-center gap-1.5 rounded-full bg-coral px-3 py-1.5 text-[0.75rem] font-semibold text-on-coral md:ml-0"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 1.5v9m0 0L4.8 7.3M8 10.5l3.2-3.2M2 11.5v2a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Export
          </span>
        </div>

        {/* ---------------- body ---------------- */}
        <div className="flex">
          {/* tool rail */}
          <div
            aria-hidden="true"
            className="hidden w-14 shrink-0 flex-col items-center gap-1 border-r border-shell-line bg-shell-2 py-3 sm:flex"
          >
            {TOOLS[mode].map((tool, i) => (
              <span
                key={tool}
                title={tool}
                className={`grid h-9 w-9 place-items-center rounded-lg transition-colors duration-300 ${
                  i === 1 ? "bg-violet-dim text-violet" : "text-shell-text"
                }`}
              >
                <ToolIcon name={tool} />
              </span>
            ))}
          </div>

          {/* canvas */}
          <div className="relative min-w-0 flex-1">
            <div key={mode} className="epv-swap relative aspect-[16/10] w-full bg-shell-3 lg:aspect-[21/9]">
              {isPhoto ? (
                <div
                  id="panel-photo"
                  role="tabpanel"
                  aria-labelledby="tab-photo"
                  className="absolute inset-0"
                >
                <div
                  ref={photoTrackRef}
                  {...photoTrackProps}
                  className="absolute inset-0 cursor-ew-resize select-none"
                >
                  <Scene
                    id="photo-before"
                    t={0.3}
                    className="absolute inset-0 h-full w-full [filter:contrast(0.68)_brightness(1.16)]"
                  />
                  <div
                    className="absolute inset-0 overflow-hidden"
                    style={{ clipPath: `inset(0 0 0 ${wipe}%)` }}
                  >
                    <Scene
                      id="photo-after"
                      t={0.3}
                      className="absolute inset-0 h-full w-full [filter:contrast(1.42)_brightness(0.98)]"
                    />
                  </div>

                  <span className="pointer-events-none absolute left-3 top-3 rounded-md bg-shell/80 px-2 py-1 text-[0.6875rem] font-medium text-ink/80 backdrop-blur-sm">
                    Original
                  </span>
                  <span className="pointer-events-none absolute right-3 top-3 rounded-md bg-white px-2 py-1 text-[0.6875rem] font-semibold text-ink">
                    Edited
                  </span>

                  <div
                    className="pointer-events-none absolute inset-y-0 w-px bg-white/90 shadow-[0_0_16px_rgba(255,255,255,0.7)]"
                    style={{ left: `${wipe}%` }}
                  />
                  <button
                    type="button"
                    role="slider"
                    aria-label="Compare the original photo with the edited photo"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(100 - wipe)}
                    aria-valuetext={`${Math.round(100 - wipe)} percent edited`}
                    onKeyDown={onPhotoKeyDown}
                    className="absolute top-1/2 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-shell bg-white text-ink shadow-[0_4px_18px_rgba(22,16,28,0.45)] transition-transform hover:scale-110"
                    style={{ left: `${wipe}%` }}
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M6 3.5 2.5 8 6 12.5M10 3.5 13.5 8 10 12.5"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>
                </div>
              ) : (
                <div
                  id="panel-video"
                  role="tabpanel"
                  aria-labelledby="tab-video"
                  className="absolute inset-0"
                >
                <Scene id="video-frame" t={clipValue} className="absolute inset-0 h-full w-full" />
                <span className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-shell/85 px-2 py-1 font-mono text-[0.6875rem] tabular-nums text-ink backdrop-blur-sm">
                  {timecode(clipValue * CLIP_SECONDS)}
                </span>
                <span className="pointer-events-none absolute right-3 top-3 flex items-center gap-1.5 rounded-md bg-shell/85 px-2 py-1 text-[0.6875rem] font-semibold text-ink backdrop-blur-sm">
                  <span
                    className={`h-1.5 w-1.5 rounded-full bg-coral ${pinned ? "" : "epv-blink"}`}
                  />
                  1080p
                </span>
                </div>
              )}
            </div>
          </div>

          {/* side panel */}
          <div
            aria-hidden="true"
            key={mode}
            className="epv-swap hidden w-56 shrink-0 border-l border-shell-line bg-shell-2 px-4 py-4 lg:block"
          >
            {isPhoto ? (
              <div className="space-y-4">
                <p className="text-[0.6875rem] font-semibold tracking-wide text-shell-ink">
                  Adjustments
                </p>
                <Readout label="Exposure" value={graded * 0.62} />
                <Readout label="Contrast" value={graded * 0.34} />
                <Readout label="Highlights" value={graded * 0.78} />
                <Readout label="Grain" value={graded * 0.21} />
                <p className="border-t border-shell-line pt-3 font-mono text-[0.6875rem] leading-relaxed text-shell-text">
                  4032 × 3024
                  <br />
                  PNG · full quality
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-[0.6875rem] font-semibold tracking-wide text-shell-ink">
                  Clip
                </p>
                <Readout label="Volume" value={0.72} />
                <Readout label="Speed" value={1.0} unit="×" />
                <div className="space-y-2 border-t border-shell-line pt-3">
                  {["Trimmed to 9.8s", "2 captions", "Music bed added"].map((line) => (
                    <p key={line} className="flex items-center gap-2 text-[0.75rem] text-shell-text">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-violet" />
                      {line}
                    </p>
                  ))}
                </div>
                <p className="border-t border-shell-line pt-3 font-mono text-[0.6875rem] leading-relaxed text-shell-text">
                  1920 × 1080 · 24fps
                  <br />
                  MP4 · no watermark
                </p>
              </div>
            )}
          </div>
        </div>

        {/* ---------------- bottom dock ---------------- */}
        <div
          key={mode}
          className="epv-swap h-[9.5rem] border-t border-shell-line bg-shell-2 px-3 py-3 sm:px-4"
        >
          {isPhoto ? (
            <div className="flex h-full flex-col justify-center gap-3">
              <p className="text-[0.6875rem] font-semibold text-shell-ink">
                Everything stays on this device
              </p>
              <ul className="flex flex-wrap gap-2">
                {TOOLS.photo.map((tool, i) => (
                  <li
                    key={tool}
                    className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[0.75rem] ${
                      i === 1
                        ? "border-violet/50 bg-violet-dim text-violet"
                        : "border-shell-line text-shell-text"
                    }`}
                  >
                    <ToolIcon name={tool} />
                    {tool}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-2">
              {/* filmstrip */}
              <div
                ref={videoTrackRef}
                {...videoTrackProps}
                className="relative h-14 cursor-ew-resize select-none"
              >
                <div className="absolute inset-0 flex gap-px overflow-hidden rounded-md border border-shell-line bg-shell">
                  {Array.from({ length: FRAMES }, (_, i) => (
                    <div key={i} className="relative h-full flex-1 overflow-hidden">
                      <Scene
                        id={`strip-${i}`}
                        t={i / (FRAMES - 1)}
                        className="absolute inset-0 h-full w-full"
                      />
                    </div>
                  ))}
                </div>

                {/* trimmed-out heads and tails */}
                <div className="pointer-events-none absolute inset-y-0 left-0 w-[7%] rounded-l-md bg-shell/80" />
                <div className="pointer-events-none absolute inset-y-0 right-0 w-[9%] rounded-r-md bg-shell/80" />
                <div className="pointer-events-none absolute inset-y-0 left-[7%] right-[9%] rounded-md border-2 border-white" />

                <div
                  className="pointer-events-none absolute -top-1 bottom-[-0.25rem] w-[2px] bg-violet shadow-[0_0_0_1px_rgba(255,255,255,0.85)]"
                  style={{ left: `${playPct}%` }}
                />
                <button
                  type="button"
                  role="slider"
                  aria-label="Scrub through the video clip"
                  aria-valuemin={0}
                  aria-valuemax={CLIP_SECONDS}
                  aria-valuenow={Number((clipValue * CLIP_SECONDS).toFixed(2))}
                  aria-valuetext={`${timecode(clipValue * CLIP_SECONDS)} of 12 seconds`}
                  onKeyDown={onVideoKeyDown}
                  className="absolute -top-2 h-4 w-4 -translate-x-1/2 rotate-45 rounded-[3px] bg-violet shadow-[0_0_0_1.5px_rgba(255,255,255,0.9)] transition-transform hover:scale-125"
                  style={{ left: `${playPct}%` }}
                />
              </div>

              {/* audio and caption tracks */}
              <div aria-hidden="true" className="flex items-center gap-2">
                <span className="w-14 shrink-0 font-mono text-[0.625rem] text-shell-text">
                  Audio
                </span>
                <div className="flex h-6 flex-1 items-center gap-[2px] overflow-hidden rounded bg-shell px-1">
                  {Array.from({ length: 160 }, (_, i) => (
                    <span
                      key={i}
                      className="flex-1 rounded-[1px] bg-violet/55"
                      style={{ height: `${amplitude(i) * 100}%` }}
                    />
                  ))}
                </div>
              </div>

              <div aria-hidden="true" className="flex items-center gap-2">
                <span className="w-14 shrink-0 font-mono text-[0.625rem] text-shell-text">
                  Captions
                </span>
                <div className="relative h-6 flex-1 rounded bg-shell">
                  <span className="absolute inset-y-0 left-[10%] right-[58%] flex items-center truncate rounded border-l-2 border-violet bg-violet/15 px-2 text-[0.625rem] text-ink">
                    the lake at six
                  </span>
                  <span className="absolute inset-y-0 left-[48%] right-[14%] flex items-center truncate rounded border-l-2 border-violet bg-violet/15 px-2 text-[0.625rem] text-ink">
                    before the light went
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <p className="mt-3 text-center text-[0.8125rem] text-ink-soft">
        {pinned
          ? "Drag the handle to scrub. Switch tabs any time."
          : "Playing both editors — pick a tab or drag the handle to take over."}
      </p>
    </div>
  );
}
