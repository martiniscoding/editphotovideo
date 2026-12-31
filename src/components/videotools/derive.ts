"use client";

import { rippleDelete } from "../../video/timeline";
import { fitProjectTo } from "../../video/project";
import {
  MIN_BITRATE,
  audioBitrateFor,
  recommendedSettings,
  withDerivedBitrate,
} from "../../video/quality";
import {
  NEUTRAL_ENHANCE,
  projectDuration,
  type Capabilities,
  type ExportSettings,
  type Project,
} from "../../video/types";

/**
 * Turning a question a person can answer into the numbers the engine wants.
 *
 * Nothing here renders, decodes or encodes. Every function takes the project
 * the page opened with and returns a new one, or returns `ExportSettings` —
 * which means the preview and the export are given exactly the same object
 * and cannot disagree about what is going to happen.
 *
 * None of this is a second engine: the actual work is `rippleDelete`,
 * `fitProjectTo`, `recommendedSettings` and `withDerivedBitrate`, all of them
 * the editor's own.
 */

/* ------------------------------------------------------------- trimming ---- */

/** Everything outside [a, b] lifted out, and what is left pulled to t=0. */
export function keepRange(p: Project, a: number, b: number): Project {
  const duration = projectDuration(p);
  let next = p;
  // Tail first: cutting the head would move `b`.
  if (b < duration - 1e-3) next = rippleDelete(next, b, duration);
  if (a > 1e-3) next = rippleDelete(next, 0, a);
  return next;
}

/** [a, b] lifted out and the gap closed — the "cut this bit out" verb. */
export function cutRange(p: Project, a: number, b: number): Project {
  return rippleDelete(p, a, b);
}

/* ------------------------------------------------------------ baselines ---- */

/**
 * The export settings a tool starts from: the project's own size and rate,
 * the best codec this browser will actually take, no enhancement.
 */
export function baseSettings(p: Project, caps: Capabilities, name: string): ExportSettings {
  return { ...recommendedSettings(p, caps), fileName: name, enhance: { ...NEUTRAL_ENHANCE } };
}

/** Even numbers, because every hardware encoder refuses odd ones. */
export function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

/** Fit (w, h) inside a box without changing its shape. */
export function fitInside(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  const k = Math.min(boxW / Math.max(1, w), boxH / Math.max(1, h));
  return k >= 1 ? { w: even(w), h: even(h) } : { w: even(w * k), h: even(h * k) };
}

/* --------------------------------------------------- compress to a size ---- */

/**
 * The bits-per-pixel below which H.264 stops being watchable and starts being
 * a mosaic. This number is ours, not a standard — it is set where a 1080p30
 * encode lands around 2.6 Mbps, which is roughly what a streaming service
 * sends and is the point at which dropping a resolution step looks better
 * than staying big and blocky.
 */
const BPP_FLOOR = 0.042;

/** The resolution ladder we are willing to step down, tallest first. */
const LADDER = [2160, 1440, 1080, 720, 540, 480, 360, 270];

export type SizePlan = {
  settings: ExportSettings;
  /** Bytes we expect to write. */
  predicted: number;
  /** True when the target forced a smaller frame than the source. */
  resized: boolean;
  /** True when the target was too small to keep the sound. */
  droppedAudio: boolean;
  /** True when even the smallest rung could not reach the target. */
  impossible: boolean;
  /** One sentence, in plain words, about what this will cost. */
  note: string;
};

/**
 * "Get this under 25 MB."
 *
 * A size-targeted encode is a search over bitrate, and that is a job for the
 * machine. Here: subtract the soundtrack from the budget, see how many bits
 * per pixel are left at the source size, and step down the resolution ladder
 * until the picture has enough bits to be worth looking at. The frame rate is
 * halved before the last rung, because 30 fps of mush is worse than 15 fps
 * that holds together.
 */
export function planForBytes(
  project: Project,
  caps: Capabilities,
  targetBytes: number,
  opts: { name: string; keepAudio: boolean },
): SizePlan {
  const base = baseSettings(project, caps, opts.name);
  const duration = Math.max(0.1, projectDuration(project));
  const srcW = base.width;
  const srcH = base.height;
  const srcFps = base.frameRate > 0 ? base.frameRate : 30;
  const aspect = srcW / Math.max(1, srcH);

  // The 1.02 is the container overhead `estimateSize` already assumes; using
  // the same number here is what makes the prediction and the estimate agree.
  const budgetBits = (targetBytes * 8) / 1.02;

  const hasSound = opts.keepAudio && project.assets.some((a) => a.hasAudio);
  // A small budget should not spend a third of itself on stereo at 128 kbps.
  let audioBitrate = hasSound
    ? budgetBits / duration < 600_000
      ? 64_000
      : budgetBits / duration < 1_500_000
        ? 96_000
        : 128_000
    : 0;
  let droppedAudio = false;
  let videoBits = budgetBits / duration - audioBitrate;
  if (hasSound && videoBits < MIN_BITRATE) {
    // Silence is a worse answer than a slightly larger file, so only drop the
    // sound when keeping it would leave no picture at all.
    audioBitrate = 0;
    droppedAudio = true;
    videoBits = budgetBits / duration;
  }

  let width = srcW;
  let height = srcH;
  let fps = Math.min(srcFps, 30);
  let resized = false;
  let impossible = false;

  const bppAt = (w: number, h: number, f: number) => videoBits / Math.max(1, w * h * f);

  if (bppAt(width, height, fps) < BPP_FLOOR) {
    const rungs = LADDER.filter((h) => h < srcH);
    let landed = false;
    for (const h of rungs) {
      const w = even(h * aspect);
      const hh = even(h);
      if (bppAt(w, hh, fps) >= BPP_FLOOR) {
        width = w;
        height = hh;
        resized = true;
        landed = true;
        break;
      }
    }
    if (!landed) {
      // Last resort: the smallest rung at half the frame rate. If that still
      // will not fit, say so rather than promising a size we cannot hit.
      const h = even(LADDER[LADDER.length - 1]);
      const w = even(h * aspect);
      width = w;
      height = h;
      fps = Math.max(10, Math.round(fps / 2));
      resized = true;
      impossible = bppAt(width, height, fps) < BPP_FLOOR * 0.6;
    }
  }

  // The encoder will not go below `MIN_BITRATE`, so a long enough clip has a
  // floor on its file size that no amount of re-encoding can get under. Decide
  // that here, from the rate we will actually ask for, rather than from the
  // bits-per-pixel heuristic above: that heuristic asks "will this look like
  // anything", which is a different question from "can this fit at all", and
  // it was answering no to the first while staying silent on the second.
  const bitrate = Math.max(MIN_BITRATE, Math.round(videoBits));
  const settings: ExportSettings = {
    ...base,
    width,
    height,
    frameRate: fps,
    rateControl: "bitrate",
    bitrate,
    includeAudio: audioBitrate > 0,
    audioBitrate: audioBitrate || audioBitrateFor(base.audioCodec, 2, 50),
    // Bicubic rather than Lanczos: at these bitrates the extra sharpness from
    // Lanczos is spent on encoding noise, and it is 20% slower.
    scaleKernel: resized ? "bicubic" : "none",
  };

  const predicted = Math.round(((bitrate + (audioBitrate || 0)) / 8) * duration * 1.02);
  // `predicted` is the smallest file this plan can produce, because `bitrate`
  // has been clamped up to the floor. If that is over the target, no second
  // pass will help and the page must say so instead of offering one.
  //
  // The tolerance is not slack, it is the rounding residual: `videoBits` is
  // rounded to a whole bits-per-second, which moves `predicted` by up to
  // `0.5/8 * 1.02 * duration` bytes in either direction. Comparing raw, that
  // residual is positive about half the time, so a plan that hits the target
  // exactly was being called impossible — measured at 37-45% of reachable
  // targets on clips of 30 s or more, including stock chips like Discord's
  // 10 MB. Only a miss bigger than the rounding counts as a real miss.
  const roundingBytes = Math.ceil((0.5 / 8) * 1.02 * duration) + 1;
  if (predicted > targetBytes + roundingBytes) impossible = true;

  const parts: string[] = [];
  if (resized) parts.push(`${srcW} × ${srcH} down to ${width} × ${height}`);
  else parts.push(`still ${width} × ${height}`);
  if (fps < Math.min(srcFps, 30)) parts.push(`${Math.round(fps)} frames a second`);
  if (droppedAudio) parts.push("no sound — there was not enough room for it");

  return {
    settings,
    predicted,
    resized,
    droppedAudio,
    impossible,
    note: parts.join(", "),
  };
}

/**
 * The second pass, when the first one missed.
 *
 * Browser encoders treat a bitrate as a suggestion, so a run can land over
 * the target. Scaling the bitrate by exactly how much it missed by is the
 * correction a two-pass encoder would make, and it converges in one step in
 * practice.
 */
export function correctedPlan(
  plan: SizePlan,
  actualBytes: number,
  targetBytes: number,
  duration: number,
): SizePlan {
  const ratio = targetBytes / Math.max(1, actualBytes);
  // 0.97 of the correction, so a near-miss does not become a near-miss again.
  const wanted = Math.round(plan.settings.bitrate * ratio * 0.97);
  const bitrate = Math.max(MIN_BITRATE, wanted);
  const settings = { ...plan.settings, bitrate };
  const audio = settings.includeAudio ? settings.audioBitrate : 0;
  const predicted = Math.round(((bitrate + audio) / 8) * Math.max(0.1, duration) * 1.02);
  return {
    ...plan,
    settings,
    predicted,
    // If the correction wanted a rate below the floor, this pass is the same
    // encode again and would return a byte-identical file. Saying so is the
    // only honest answer; offering another pass is a loop. The same rounding
    // tolerance as `planForBytes`, for the same reason.
    impossible:
      wanted < MIN_BITRATE ||
      predicted > targetBytes + Math.ceil((0.5 / 8) * 1.02 * Math.max(0.1, duration)) + 1,
  };
}

/* ------------------------------------------------------------- reframe ---- */

export type Shape = {
  id: string;
  /** What it is for, which is how people choose. The ratio is the sub-label. */
  label: string;
  hint: string;
  width: number;
  height: number;
};

export const SHAPES: Shape[] = [
  { id: "9:16", label: "Reels, TikTok & Shorts", hint: "9:16 · 1080 × 1920", width: 1080, height: 1920 },
  { id: "4:5", label: "Instagram feed", hint: "4:5 · 1080 × 1350", width: 1080, height: 1350 },
  { id: "1:1", label: "Square post", hint: "1:1 · 1080 × 1080", width: 1080, height: 1080 },
  { id: "16:9", label: "YouTube & widescreen", hint: "16:9 · 1920 × 1080", width: 1920, height: 1080 },
];

export type FillMode = "crop" | "blur" | "colour";

/**
 * Put the footage in a differently shaped frame.
 *
 * `fitProjectTo` does the geometry — "fill" scales every clip until it covers
 * the new frame, "fit" leaves it contained — and the blurred bed is one
 * `backdrop` field on the clip, which the renderer and the exporter both
 * already read. Nothing new is drawn anywhere.
 */
export function reframe(
  p: Project,
  shape: Shape,
  mode: FillMode,
  pan: { x: number; y: number },
  colour = "#000000",
): Project {
  const next = fitProjectTo(p, { width: shape.width, height: shape.height }, mode === "crop" ? "fill" : "fit");
  return {
    ...next,
    clips: next.clips.map((c) => ({
      ...c,
      transform: { ...c.transform, offsetX: pan.x, offsetY: pan.y },
      backdrop:
        mode === "crop"
          ? { mode: "none" as const, blur: 60, scale: 1.08, dim: 18, colour }
          : mode === "blur"
            ? { mode: "blur" as const, blur: 62, scale: 1.08, dim: 18, colour }
            : { mode: "colour" as const, blur: 0, scale: 1, dim: 0, colour },
    })),
  };
}

/**
 * How far the picture can be nudged before its edge comes into frame, as a
 * fraction of the output frame — the same units `transform.offsetX` uses.
 *
 * Mirrors the renderer: it contain-fits the source into the frame, then
 * applies the clip's scale, so half the fitted quad is `halfX * scale` and
 * anything beyond 0.5 of the frame is overflow that can be panned through.
 */
export function panRange(
  srcW: number,
  srcH: number,
  frameW: number,
  frameH: number,
  scale: number,
): { x: number; y: number } {
  if (srcW <= 0 || srcH <= 0 || frameW <= 0 || frameH <= 0) return { x: 0, y: 0 };
  const fit = Math.min(frameW / srcW, frameH / srcH);
  const halfX = (srcW * fit) / frameW / 2;
  const halfY = (srcH * fit) / frameH / 2;
  return {
    x: Math.max(0, halfX * scale - 0.5),
    y: Math.max(0, halfY * scale - 0.5),
  };
}

/* -------------------------------------------------------------- formats ---- */

export type OutputFormat = {
  id: "mp4" | "webm";
  label: string;
  hint: string;
};

export const FORMATS: OutputFormat[] = [
  { id: "mp4", label: "MP4", hint: "Plays everywhere — phones, TVs, every upload form, every editor." },
  { id: "webm", label: "WebM", hint: "Smaller at the same quality, and every current browser opens it. Some older apps and TVs will not." },
];

/** Settings for a straight re-wrap into another container, same size and rate. */
export function formatSettings(
  base: ExportSettings,
  caps: Capabilities,
  to: "mp4" | "webm",
  keepAudio: boolean,
): ExportSettings {
  const videoCodec =
    to === "webm"
      ? caps.encodeVideo.includes("vp9")
        ? "vp9"
        : caps.encodeVideo.includes("av1")
          ? "av1"
          : "avc"
      : caps.encodeVideo.includes("avc")
        ? "avc"
        : caps.encodeVideo[0] ?? "avc";
  const audioCodec = to === "webm" && caps.encodeAudio.includes("opus") ? "opus" : "aac";
  return withDerivedBitrate({
    ...base,
    container: to,
    videoCodec,
    audioCodec,
    includeAudio: keepAudio,
    rateControl: "quality",
    quality: 62,
  });
}
