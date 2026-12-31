"use client";

/**
 * The whole video editor as one hook.
 *
 * Every panel in `src/components/video/` is a pure function of the object this
 * returns, which is why there is exactly one of these and why no other
 * component is allowed to hold project state. The document itself lives in
 * `useHistory`, and the three ways to write to it are deliberately different
 * animals: `edit` is one undoable step, `preview` is a frame of a drag that
 * must never land in the undo stack, and `commit` seals a run of previews into
 * a single step. Dragging a crop handle fires sixty previews a second; without
 * that split, one crop would cost the user sixty undos.
 *
 * The other non-obvious decision is the transport clock. The playhead is never
 * advanced by 1/fps per frame — that drifts against the audio within seconds.
 * While audio is playing the audio graph's own clock is the master and the
 * playhead is read from it; `performance.now()` is only the fallback for a
 * silent timeline.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FULL_CROP,
  clipEnd,
  emptyProject,
  projectDuration,
  type Capabilities,
  type Clip,
  type Crop,
  type ExportProgress,
  type ExportResult,
  type ExportSettings,
  type MediaAsset,
  type Project,
  type VideoTool,
} from "@/video/types";
import { snapToFrame } from "@/video/frames";
import { probeFile } from "@/video/probe";
import * as T from "@/video/timeline";
import { fitProjectTo, importAssetAsClip } from "@/video/project";
import { COALESCE_MS, useHistory } from "@/video/history";
import { humanLabel } from "./historyLabels";
import { VERTICAL_FRAME, type JobId } from "./jobs";
import { groupBodyId, setRemembered } from "./ui.video";
import {
  PROJECT_FILE_EXT,
  clearProject,
  exportProjectFile,
  importProjectFile,
  loadProject,
  projectFileName,
  relinkAsset,
  saveAssetBlob,
  saveProject,
} from "@/video/persist";
import {
  ALL_ATTRS,
  copyAttributes,
  copyClips,
  copyOverlays,
  isAttrsPayload,
  isClipsPayload,
  isOverlayPayload,
  pasteAttributes as applyAttributes,
  pasteClips,
  pasteOverlays,
  readClipboard,
  rememberLocally,
  writeClipboard,
  type AttrKey,
} from "@/video/clipboard";
import { downloadBlob } from "./util";
import { AudioPreview } from "@/video/audio/preview";
import { waveformFor } from "@/video/audio/waveform";
import {
  DEFAULT_GIF,
  downloadResult,
  exportAudioOnly,
  exportGif,
  exportProject,
  exportStill,
  type GifSettings,
} from "@/video/export";
import { capabilities, recommendedSettings } from "@/video/quality";
import { useToasts, type Toast } from "../editor/Toasts";

/* ---------------------------------------------------------------------------
   Engine adapter

   Three things about the modules this leans on are worth stating once, here,
   because they shape the code below.

   `useHistory` exposes `state` / `set(next, label)` / `replace(next)` /
   `commit()`. A label is how a run of `set` calls coalesces into one undo
   entry; `replace` writes without an entry at all, and `commit()` closes the
   coalescing window. That maps onto `edit` / `preview` / `commit` here.

   `AudioPreview` has no rate control, because clip speed is baked into the
   graph it schedules. So the preview speed control below deliberately drops
   the audio clock and runs on wall time whenever the rate is not 1× — a muted
   fast-forward is honest, a fast-forward that silently plays at 1× is not.

   `persist.loadProject` returns the bytes alongside the document and tells us
   which assets it could not keep, so a restore can say what needs re-picking
   instead of quietly opening a project full of dead clips.
--------------------------------------------------------------------------- */

export type Selection =
  | { kind: "none" }
  | { kind: "clip"; ids: string[] }
  | { kind: "overlay"; id: string }
  | { kind: "caption"; id: string };

export type FrameBox = { x: number; y: number; w: number; h: number };

/** The contract Agent I's panels are written against. Do not rename a field. */
export type EditorApi = {
  /* document */
  project: Project;
  /** Commit an edit with an undo label. Coalesces same-label edits within 500ms. */
  edit(fn: (p: Project) => Project, label: string): void;
  /** Live update during a drag — no undo entry. Call `commit` when the drag ends. */
  preview(fn: (p: Project) => Project): void;
  commit(label: string): void;
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  /**
   * What Cmd+Z would reverse, in words — "Split", "Crop ratio", "Add media".
   * Null when there is nothing to undo. See `historyLabels.ts` for why the
   * raw labels need translating and `trailRef` below for how this is kept.
   */
  undoLabel: string | null;
  /** The same for Shift+Cmd+Z. */
  redoLabel: string | null;
  /** Every undoable step, most recent first, for the History list. */
  undoTrail: string[];
  /** Steps back through the trail in one go; `n` is 1-based. */
  undoSteps(n: number): void;

  /* transport */
  time: number;
  playing: boolean;
  seek(t: number): void;
  stepFrames(n: number): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  loop: { start: number; end: number } | null;
  setLoop(r: { start: number; end: number } | null): void;

  /* selection and tools */
  selection: Selection;
  select(s: Selection): void;
  tool: VideoTool;
  setTool(t: VideoTool): void;
  activeClip: Clip | null;

  /* crop, live while the crop tool is open */
  cropDraft: Crop | null;
  setCropDraft(c: Crop | null): void;
  cropRatio: number | null;
  setCropRatio(r: number | null): void;
  applyCrop(): void;
  cancelCrop(): void;

  /* timeline view */
  zoom: number;
  setZoom(z: number): void;
  scroll: number;
  setScroll(s: number): void;
  snapping: boolean;
  setSnapping(v: boolean): void;
  ripple: boolean;
  setRipple(v: boolean): void;

  /* media */
  blobs: Map<string, Blob>;
  importFiles(files: FileList | File[]): Promise<void>;
  importing: { done: number; total: number; name: string } | null;
  /** Stops an import in flight; what has already landed on the timeline stays. */
  cancelImport: () => void;
  waveforms: Map<string, Float32Array>;

  /* export */
  caps: Capabilities | null;
  exporting: ExportProgress | null;
  /**
   * The finished file, kept after `exporting` goes back to null so the export
   * dialog can show what it produced and offer the download a second time.
   * Cleared when the next export starts, or by `clearExportResult`.
   */
  exportResult: ExportResult | null;
  clearExportResult(): void;
  /**
   * Runs one of the three finishing paths. `kind` defaults to "video" so
   * every existing caller is unchanged; "audio" and "gif" route to the
   * pipelines in `export-extras.ts`, which until now were written, tested and
   * never reachable from the interface.
   */
  startExport(s: ExportSettings, kind?: ExportKind): Promise<void>;
  cancelExport(): void;
  /**
   * One frame as a PNG, at the export's size and with the clean-up pass
   * applied. Separate from `startExport` because it finishes in well under a
   * second and a progress bar for it would be theatre.
   */
  exportFrame(s: ExportSettings, at: number): Promise<void>;

  /* clipboard */
  /** Copies the selection. Resolves once the system clipboard has it too. */
  copySelection(): Promise<void>;
  /** Pastes clips at the playhead, on the selected clip's track where it fits. */
  pasteAtPlayhead(): Promise<void>;
  /** Carries the copied look onto every selected clip. */
  pasteAttributesToSelection(which?: AttrKey[]): Promise<void>;

  /* project files */
  /**
   * Swaps the whole document: used by Open, by Recent and by a relink that
   * rebuilt the asset list. Resets history, selection and the playhead, so
   * undo can never reach back into the project that was open before.
   */
  replaceProject(p: Project, blobs?: Map<string, Blob>): void;
  /** Downloads the edit decisions as a `.epvproj`. */
  saveProjectFile(copy?: boolean): void;
  /** Reads a `.epvproj` the user picked. Never throws; toasts instead. */
  openProjectFile(file: File): Promise<void>;
  /** Opens the system file picker for a `.epvproj`. */
  pickProjectFile(): void;
  /** Empties the editor and forgets the autosave. */
  newProject(): Promise<void>;
  /** Asset ids with no bytes on this device; their clips render blank. */
  missingAssets: string[];
  /** Points a missing asset at a file the user located. */
  relinkMissing(assetId: string, file: File): Promise<void>;

  /* misc */
  toast(text: string, tone?: "ok" | "bad"): void;
  /** Rendered frame size the preview is currently showing, for overlay maths. */
  frameBox: FrameBox;
};

export type DialogId = "none" | "export" | "shortcuts" | "relink";

/** Which finishing path `startExport` should run. */
export type ExportKind = "video" | "audio" | "gif";

/**
 * Everything the shell and the preview need that the panel contract does not
 * mention. Agent I's components only ever see `EditorApi`; this is a superset,
 * so nothing in the contract changes.
 */
export type EditorInternals = {
  setFrameBox(b: FrameBox): void;
  /** In and out markers, independent of whether looping is on. */
  inPoint: number | null;
  outPoint: number | null;
  markIn(): void;
  markOut(): void;
  clearInOut(): void;
  looping: boolean;
  toggleLoop(): void;
  /** Preview-only playback rate, 0.25..4. Never affects the export. */
  rate: number;
  setRate(r: number): void;
  volume: number;
  setVolume(v: number): void;
  muted: boolean;
  setMuted(v: boolean): void;
  /** 0..1 output meter, read off the audio graph while playing. */
  level: number;
  /** Timeline actions the shortcut map needs. */
  splitAtPlayhead(): void;
  duplicateSelection(): void;
  deleteSelection(): void;
  /** Next and previous cut from the playhead, for the transport buttons. */
  gotoCut(dir: -1 | 1): void;
  dialog: DialogId;
  setDialog(d: DialogId): void;
  /** Suggested settings for the export dialog, once capabilities are known. */
  suggested: ExportSettings | null;
  /** Set when a project was restored from this device and may be discarded. */
  restored: boolean;
  discardRestored(): void;
  /** Non-fatal notes from the renderer, shown as a quiet badge. */
  note: string | null;
  setNote(n: string | null): void;
  toasts: Toast[];
  dismissToast(id: number): void;
  /** True once the mount effects have run, so the shell can avoid a flash. */
  ready: boolean;
  /**
   * What the autosave is doing right now. The editor's whole promise is that
   * the work is safe on this device, and a promise with no visible evidence
   * is indistinguishable from no promise, so the shell shows this.
   * "dirty" = edited and not yet written; "saving" = write in flight;
   * "saved" = on disk; "partial" = the edit decisions are on disk but at
   * least one source file was too big to keep, so a reload will ask for it
   * again; "error" = the last write failed (full disk, private mode) and the
   * user needs to save a project file by hand.
   *
   * "partial" exists because the badge used to say "Saved on this device"
   * while `saveAssetBlob`'s refusal was thrown away unread — the one case
   * where the editor's central promise was displayed and not kept.
   */
  saveState: "idle" | "dirty" | "saving" | "saved" | "partial" | "error";
  /** Names of source files the browser refused to keep offline. */
  unkeptMedia: string[];

  /**
   * Opens files *for* one of the three jobs on the first screen, and sets the
   * editor up for that job the moment the first clip lands. `null` is the
   * plain import — what the sample clip and "Just open the editor" use.
   */
  startJob(files: FileList | File[], job: JobId | null): Promise<void>;
  /** Sets up for a job against the clips already on the timeline. */
  applyJob(job: JobId): void;
  /** The job the current session was set up for, for the one-line banner. */
  armedJob: JobId | null;
  clearArmedJob(): void;
};

export type Editor = EditorApi & EditorInternals;

/* ---------------------------------------------------------------------------
   Timecode
--------------------------------------------------------------------------- */

export function formatTimecode(t: number, fps: number): string {
  const rate = fps > 0 ? fps : 30;
  const clamped = Math.max(0, t);
  const whole = Math.floor(clamped);
  const frames = Math.min(Math.round(rate) - 1, Math.floor((clamped - whole) * rate));
  const hh = Math.floor(whole / 3600);
  const mm = Math.floor((whole % 3600) / 60);
  const ss = whole % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(frames)}`;
}

/** Accepts `12`, `1:02`, `1:02:03` and `01:02:03:04`. Returns null if unusable. */
export function parseTimecode(text: string, fps: number): number | null {
  const parts = text.trim().split(/[:;.]/).filter((s) => s.length > 0);
  if (!parts.length || parts.length > 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const rate = fps > 0 ? fps : 30;
  let frames = 0;
  if (parts.length === 4) {
    frames = nums[3];
    nums.length = 3;
  }
  let seconds = 0;
  for (const n of nums) seconds = seconds * 60 + n;
  return seconds + frames / rate;
}

/* ---------------------------------------------------------------------------
   Helpers
--------------------------------------------------------------------------- */

/** `project.duration` is a cache; every write goes through here so it cannot rot. */
function normalise(p: Project): Project {
  const d = projectDuration(p);
  return Math.abs(d - p.duration) < 1e-9 ? p : { ...p, duration: d };
}

function topVideoClipAt(p: Project, t: number): Clip | null {
  const order = new Map(p.tracks.map((tr, i) => [tr.id, i]));
  let best: Clip | null = null;
  for (const c of p.clips) {
    const track = p.tracks.find((tr) => tr.id === c.trackId);
    if (!track || track.kind !== "video" || track.hidden || c.hidden) continue;
    if (t < c.start - 1e-6 || t >= clipEnd(c)) continue;
    if (!best || (order.get(c.trackId) ?? 0) >= (order.get(best.trackId) ?? 0)) best = c;
  }
  return best;
}

/** Every clip edge on the timeline, sorted — the J/K cut navigation uses it. */
function cutPoints(p: Project): number[] {
  const set = new Set<number>([0]);
  for (const c of p.clips) {
    set.add(Math.round(c.start * 1000) / 1000);
    set.add(Math.round(clipEnd(c) * 1000) / 1000);
  }
  return [...set].sort((a, b) => a - b);
}

/** Crops compare by value: object identity changes on every draft write. */
function sameCrop(a: Crop | null, b: Crop | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 1e-6 &&
    Math.abs(a.y - b.y) < 1e-6 &&
    Math.abs(a.w - b.w) < 1e-6 &&
    Math.abs(a.h - b.h) < 1e-6
  );
}

const AUTOSAVE_MS = 1200;

/**
 * GIF options derived from the export settings, so no dialog has to ask.
 * 15 fps is the usual ceiling before a GIF's per-frame palette makes the file
 * unusable; `export-extras.ts` additionally caps the frame's long edge.
 */
function gifSettings(s: ExportSettings): GifSettings {
  return { ...DEFAULT_GIF, frameRate: Math.max(5, Math.min(15, Math.round(s.frameRate))) };
}

/* ---------------------------------------------------------------------------
   The undo trail

   `useHistory` exposes `labels`, which is the label of every entry *behind*
   the present. What a user needs to read off the Undo button is the label of
   the present entry — the action Cmd+Z would reverse — and that one is not
   exposed. Rather than reach into `src/video/history.ts` (owned elsewhere),
   the same three-stack shape is mirrored here from the calls we make.

   The mirror has to agree with `history.push` on exactly one thing: when two
   pushes coalesce into one entry. That rule is `label === present.label &&
   within COALESCE_MS`, and `COALESCE_MS` is imported rather than copied so
   the two cannot drift apart by a number.
--------------------------------------------------------------------------- */

/** `useHistory`'s own default entry limit, mirrored so the trail trims with it. */
const HISTORY_LIMIT = 120;

type Trail = { past: string[]; present: string; at: number; future: string[] };

const FRESH_TRAIL: Trail = { past: [], present: "open", at: 0, future: [] };

/** What a render needs from the trail. Recomputed only when it changes. */
type TrailView = { undoLabel: string | null; redoLabel: string | null; trail: string[] };

function viewOf(t: Trail): TrailView {
  // past[0] is the label of the state the editor opened in, which is not an
  // action anybody performed, so it never appears in the list.
  const actions = t.past.length > 0 ? [t.present, ...t.past.slice(1).reverse()] : [];
  return {
    undoLabel: t.past.length > 0 ? humanLabel(t.present) : null,
    redoLabel: t.future.length > 0 ? humanLabel(t.future[0]) : null,
    trail: actions.map((l) => humanLabel(l) ?? "Change"),
  };
}

/* ---------------------------------------------------------------------------
   The hook
--------------------------------------------------------------------------- */

export function useEditor(): Editor {
  const history = useHistory<Project>(emptyProject("Untitled video"));
  const project = history.state;
  const projectRef = useRef(project);

  const { toasts, push, dismiss } = useToasts();

  /* The mirror of the undo stack's labels; see the note above `Trail`. */
  const trailRef = useRef<Trail>(FRESH_TRAIL);
  const [trailView, setTrailView] = useState<TrailView>(() => viewOf(FRESH_TRAIL));
  const syncTrail = useCallback(() => setTrailView(viewOf(trailRef.current)), []);

  /* transport */
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoopState] = useState<{ start: number; end: number } | null>(null);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [rate, setRateState] = useState(1);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMutedState] = useState(false);
  const [level, setLevel] = useState(0);
  const timeRef = useRef(0);
  /** Bumped by every `seek`, so the running clock knows to re-baseline. */
  const seekEpoch = useRef(0);
  const rateRef = useRef(1);
  const loopRef = useRef<{ start: number; end: number } | null>(null);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);

  /* selection, tools, view */
  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [tool, setToolState] = useState<VideoTool>("select");
  const [cropDraft, setCropDraftState] = useState<Crop | null>(null);
  const [cropRatio, setCropRatio] = useState<number | null>(null);
  const cropOrigin = useRef<{ clipId: string; crop: Crop | null } | null>(null);
  const [zoom, setZoom] = useState(90);
  const [scroll, setScroll] = useState(0);
  const [snapping, setSnapping] = useState(true);
  const [ripple, setRipple] = useState(false);

  /* media */
  const [blobs, setBlobs] = useState<Map<string, Blob>>(() => new Map());
  const [waveforms, setWaveforms] = useState<Map<string, Float32Array>>(() => new Map());
  const [importing, setImporting] = useState<EditorApi["importing"]>(null);
  const importAbort = useRef<AbortController | null>(null);
  /* The job the first screen was opened for. A ref because it is written by
     an event handler and read once by the import that handler started. */
  const pendingJob = useRef<JobId | null>(null);
  const [armedJob, setArmedJob] = useState<JobId | null>(null);
  const blobsRef = useRef(blobs);

  /* export */
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [suggested, setSuggested] = useState<ExportSettings | null>(null);
  const [exporting, setExporting] = useState<ExportProgress | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  /* shell */
  const [frameBox, setFrameBox] = useState<FrameBox>({ x: 0, y: 0, w: 0, h: 0 });
  const [dialog, setDialog] = useState<DialogId>("none");
  const [restored, setRestored] = useState(false);
  const [missingAssets, setMissingAssets] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /* Autosave status, kept as evidence rather than as a flag: `savedDoc` is the
     exact document object the last successful write put on disk, so "saved"
     means identity-equal to what is on screen and nothing has to be kept in
     sync by hand. Derived below into `saveState`. */
  const [savedDoc, setSavedDoc] = useState<Project | null>(null);
  const [savingNow, setSavingNow] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  /* Files whose bytes the browser would not keep — over our 2 GB cache cap,
     or out of origin quota. The edit decisions are still saved, so this is
     not a failure, but the badge must not say "Saved on this device" when a
     reload will ask for the file again. Before this the refusal was returned
     by `saveAssetBlob`, never read, and never shown. */
  const [unkeptMedia, setUnkeptMedia] = useState<string[]>([]);
  const restoring = useRef(true);
  /** When a file was last dropped on us through the system paste event. */
  const filePasteAt = useRef(0);

  const audioRef = useRef<AudioPreview | null>(null);

  const toolRef = useRef<VideoTool>("select");

  /**
   * One place where render state is mirrored into refs, so the animation loop
   * and the event handlers can read the latest values without being rebuilt
   * sixty times a second. It is declared before the transport effect on
   * purpose: effects run in declaration order, so the clock always sees a
   * freshly synced set.
   */
  useEffect(() => {
    projectRef.current = project;
    loopRef.current = loop;
    rateRef.current = rate;
    volumeRef.current = volume;
    mutedRef.current = muted;
    blobsRef.current = blobs;
    toolRef.current = tool;
  });

  const toast = useCallback(
    (text: string, tone: "ok" | "bad" = "ok") => push(text, tone),
    [push],
  );

  /* ---------- document writes ---------- */

  /**
   * A gesture is open from the first `preview` until the next `commit` or
   * `edit`. The first frame of it has to *push* rather than replace, because
   * `history.replace` overwrites the present entry — without that first push
   * the state the drag started from would be gone and undo would jump over it.
   * Every frame after the first replaces, which is what keeps a hundred-move
   * crop drag down to one undo step.
   */
  const gesture = useRef(false);

  /**
   * Record one push in the label mirror, applying the same coalescing rule
   * `history.push` applies to the entries themselves. Called immediately
   * after every `history.set`, never on its own.
   */
  const notePush = useCallback(
    (label: string) => {
      const t = trailRef.current;
      const at = typeof performance !== "undefined" ? performance.now() : Date.now();
      const coalesce = label !== "" && label === t.present && at - t.at < COALESCE_MS;
      const grown = coalesce ? t.past : [...t.past, t.present];
      trailRef.current = {
        // `createHistory` drops the oldest entries past its limit. Without
        // the same trim here the mirror would claim an undo was available
        // after the real stack had forgotten it.
        past: grown.length > HISTORY_LIMIT ? grown.slice(grown.length - HISTORY_LIMIT) : grown,
        present: label,
        at,
        // Any new edit abandons the redo branch, exactly as `history.push` does.
        future: [],
      };
      syncTrail();
    },
    [syncTrail],
  );

  const edit = useCallback(
    (fn: (p: Project) => Project, label: string) => {
      const prev = projectRef.current;
      const next = normalise(fn(prev));
      if (next === prev) return;
      gesture.current = false;
      projectRef.current = next;
      // The history coalesces by label within its own 500ms window.
      history.set(next, label);
      notePush(label);
    },
    [history, notePush],
  );

  const preview = useCallback(
    (fn: (p: Project) => Project) => {
      const next = normalise(fn(projectRef.current));
      projectRef.current = next;
      if (gesture.current) {
        history.replace(next);
      } else {
        gesture.current = true;
        const label = `drag-${Date.now()}`;
        history.set(next, label);
        notePush(label);
      }
    },
    [history, notePush],
  );

  // The label is part of the EditorApi contract, but the history layer has
  // already recorded one when the gesture opened, so there is nothing to do
  // with it here beyond closing the run.
  const commit = useCallback(
    (label: string) => {
      gesture.current = false;
      history.commit();
      // The gesture opened under a machine-unique `drag-<time>` label so that
      // sixty pointer moves stayed one undo step. This is the first moment
      // anybody has given that step a name, so the mirror takes it: without
      // this the History list reads "Change" for every drag in the editor.
      const t = trailRef.current;
      if (label && t.present.startsWith("drag-")) {
        trailRef.current = { ...t, present: label, at: -Infinity };
      } else {
        // `seal()` ends the coalescing window; -Infinity is how the mirror
        // says "nothing may merge with this entry" without losing its name.
        trailRef.current = { ...t, at: -Infinity };
      }
      syncTrail();
    },
    [history, syncTrail],
  );

  /**
   * A write that is not an edit: re-pointing an asset at a file the user
   * located again changes no decision the user made, so it must not land in
   * the undo stack where one Ctrl-Z would unlink the media again.
   */
  const silentEdit = useCallback(
    (fn: (p: Project) => Project) => {
      const next = normalise(fn(projectRef.current));
      if (next === projectRef.current) return;
      projectRef.current = next;
      history.replace(next);
    },
    [history],
  );

  /**
   * Move the label mirror one entry back, and say which action that reversed.
   * Mirrors `history.undo` exactly: the present entry goes to the redo
   * branch and the newest past entry becomes the present.
   */
  const noteUndo = useCallback((): string | null => {
    const t = trailRef.current;
    if (!t.past.length) return null;
    const undone = t.present;
    trailRef.current = {
      past: t.past.slice(0, -1),
      present: t.past[t.past.length - 1],
      at: -Infinity,
      future: [undone, ...t.future],
    };
    syncTrail();
    return undone;
  }, [syncTrail]);

  const noteRedo = useCallback((): string | null => {
    const t = trailRef.current;
    if (!t.future.length) return null;
    const redone = t.future[0];
    trailRef.current = {
      past: [...t.past, t.present],
      present: redone,
      at: -Infinity,
      future: t.future.slice(1),
    };
    syncTrail();
    return redone;
  }, [syncTrail]);

  /** Throw away an open gesture and put the document back as it was. */
  const abandonGesture = useCallback(() => {
    if (!gesture.current) return false;
    gesture.current = false;
    history.undo();
    noteUndo();
    return true;
  }, [history, noteUndo]);

  /**
   * Undo and redo close any open gesture. Without that, a Ctrl-Z pressed in
   * the middle of a drag leaves `gesture.current` true, so the next pointer
   * move takes the `replace` branch and silently overwrites the state the
   * undo just restored.
   *
   * They also *say what they did*. The user research found the deepest
   * failure in this category is not confusion about a feature but loss of
   * trust in state — "the undo button completely restarts" — and an undo that
   * names what it reversed is the cheapest answer to that there is.
   */
  const undo = useCallback(() => {
    gesture.current = false;
    if (!history.canUndo) {
      push("Nothing left to undo");
      return;
    }
    history.undo();
    const label = noteUndo();
    const name = label ? humanLabel(label) : null;
    push(name ? `Undid ${name.toLowerCase()}` : "Undone");
  }, [history, noteUndo, push]);

  const redo = useCallback(() => {
    gesture.current = false;
    if (!history.canRedo) return;
    history.redo();
    const label = noteRedo();
    const name = label ? humanLabel(label) : null;
    push(name ? `Redid ${name.toLowerCase()}` : "Redone");
  }, [history, noteRedo, push]);

  /**
   * Steps back `n` entries in one gesture, for the History list. Undoing
   * repeatedly rather than jumping is deliberate: the document stack and the
   * label mirror advance together, so the two can never end up describing
   * different states.
   */
  const undoSteps = useCallback(
    (n: number) => {
      gesture.current = false;
      let done = 0;
      let last: string | null = null;
      for (let i = 0; i < n; i++) {
        // The mirror runs out at exactly the same point the real stack does,
        // so it is what decides when to stop. `history.undo` on an exhausted
        // stack is a no-op, so the order of these two lines does not matter.
        history.undo();
        const label = noteUndo();
        if (label === null) break;
        last = label;
        done += 1;
      }
      if (!done) return;
      const name = last ? humanLabel(last) : null;
      push(done === 1 && name ? `Undid ${name.toLowerCase()}` : `Stepped back ${done} changes`);
    },
    [history, noteUndo, push],
  );

  /* ---------- transport ---------- */

  const seek = useCallback(
    (t: number) => {
      const p = projectRef.current;
      const end = Math.max(projectDuration(p), 0);
      const clamped = Math.min(end, Math.max(0, t));
      const snapped = snapToFrame(clamped, p.frameRate > 0 ? p.frameRate : 30);
      timeRef.current = snapped;
      setTime(snapped);
      // The running clock baselines itself off `timeRef` the moment this
      // changes; without the bump, a scrub during playback on a silent
      // timeline would be overwritten by the next animation frame.
      seekEpoch.current += 1;
      audioRef.current?.seek(snapped);
    },
    [],
  );

  const stepFrames = useCallback(
    (n: number) => {
      const fps = projectRef.current.frameRate > 0 ? projectRef.current.frameRate : 30;
      seek(timeRef.current + n / fps);
    },
    [seek],
  );

  const pause = useCallback(() => {
    setPlaying(false);
    audioRef.current?.pause();
  }, []);

  const play = useCallback(() => {
    const p = projectRef.current;
    if (projectDuration(p) <= 0) return;
    if (timeRef.current >= projectDuration(p) - 1e-4) {
      timeRef.current = loopRef.current ? loopRef.current.start : 0;
      setTime(timeRef.current);
    }
    setPlaying(true);
  }, []);

  // Routed through `play`/`pause` rather than flipping the flag, so that
  // pressing space at the end of the timeline rewinds and plays instead of
  // starting a transport that stops itself on its first frame.
  const togglePlay = useCallback(() => {
    if (playing) pause();
    else play();
  }, [pause, play, playing]);

  // The clock. `AudioPreview.currentTime` leads whenever the graph is running;
  // otherwise wall time scaled by the preview rate. Either way the playhead is
  // read from a monotonic source rather than accumulated, so it cannot drift.
  useEffect(() => {
    if (!playing) return;
    const p = projectRef.current;
    let from = timeRef.current;
    const audio = audioRef.current;
    // Audio leads only at 1x; see the note at the top of the file.
    const useAudio = audio !== null && Math.abs(rateRef.current - 1) < 1e-6;
    if (audio && useAudio) {
      audio.setProject(p);
      audio.setMedia(blobsRef.current);
      audio.setVolume(mutedRef.current ? 0 : volumeRef.current);
      void audio.play(from);
    }
    let startedAt = performance.now();
    let epoch = seekEpoch.current;
    let raf = 0;
    const tick = () => {
      // A seek while playing moves the playhead out from under us; re-baseline
      // on it rather than letting the next frame snap back to the old line.
      if (seekEpoch.current !== epoch) {
        epoch = seekEpoch.current;
        from = timeRef.current;
        startedAt = performance.now();
      }
      const a = useAudio ? audioRef.current : null;
      const clock = a && a.isPlaying && Number.isFinite(a.currentTime) ? a.currentTime : null;
      const wall = from + ((performance.now() - startedAt) / 1000) * rateRef.current;
      let t = clock ?? wall;
      const end = Math.max(projectDuration(projectRef.current), 0);
      const region = loopRef.current;
      if (region && t >= region.end) {
        t = region.start;
        timeRef.current = t;
        setTime(t);
        a?.pause();
        setPlaying(false);
        // Re-arming both clocks at the loop head is what keeps them together.
        window.setTimeout(() => setPlaying(true), 0);
        return;
      }
      if (t >= end) {
        timeRef.current = end;
        setTime(end);
        setPlaying(false);
        a?.pause();
        return;
      }
      timeRef.current = t;
      setTime(t);
      if (a) {
        const lv = a.levels();
        setLevel(Math.max(lv.left, lv.right));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      audioRef.current?.pause();
      setLevel(0);
    };
  }, [playing]);

  const setLoop = useCallback((r: { start: number; end: number } | null) => {
    setLoopState(r && r.end > r.start ? r : null);
  }, []);

  const markIn = useCallback(() => {
    const t = timeRef.current;
    setInPoint(t);
    setOutPoint((o) => (o !== null && o <= t ? null : o));
  }, []);

  const markOut = useCallback(() => {
    const t = timeRef.current;
    setOutPoint(t);
    setInPoint((i) => (i !== null && i >= t ? null : i));
  }, []);

  const clearInOut = useCallback(() => {
    setInPoint(null);
    setOutPoint(null);
    setLoopState(null);
  }, []);

  const toggleLoop = useCallback(() => {
    setLoopState((cur) => {
      if (cur) return null;
      const start = inPoint ?? 0;
      const end = outPoint ?? Math.max(projectDuration(projectRef.current), 0);
      return end > start ? { start, end } : null;
    });
  }, [inPoint, outPoint]);

  const setRate = useCallback((r: number) => {
    setRateState(Math.min(4, Math.max(0.25, r)));
  }, []);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setVolumeState(clamped);
    audioRef.current?.setVolume(clamped);
  }, []);

  const setMuted = useCallback((v: boolean) => {
    setMutedState(v);
    audioRef.current?.setVolume(v ? 0 : volume);
  }, [volume]);

  const gotoCut = useCallback(
    (dir: -1 | 1) => {
      const cuts = cutPoints(projectRef.current);
      const t = timeRef.current;
      const target =
        dir > 0
          ? cuts.find((c) => c > t + 1e-3)
          : [...cuts].reverse().find((c) => c < t - 1e-3);
      seek(target ?? (dir > 0 ? Math.max(projectDuration(projectRef.current), 0) : 0));
    },
    [seek],
  );

  /* ---------- selection, tools and crop ---------- */

  const activeClip = useMemo(() => {
    if (selection.kind === "clip" && selection.ids.length) {
      return project.clips.find((c) => c.id === selection.ids[0]) ?? null;
    }
    return null;
  }, [project.clips, selection]);

  const select = useCallback((s: Selection) => setSelection(s), []);

  /**
   * Puts the crop back as it was when the tool opened.
   *
   * Abandoning the gesture is not enough on its own: the crop overlay commits
   * at the end of every drag and after every arrow-key nudge, so by the time
   * Escape is pressed there is usually no open gesture left to throw away and
   * the draft would stay on the clip for good. The original is therefore
   * written back explicitly whenever it still differs.
   */
  const restoreCrop = useCallback(() => {
    const origin = cropOrigin.current;
    if (!origin) return;
    abandonGesture();
    const current = projectRef.current.clips.find((c) => c.id === origin.clipId);
    if (!current || sameCrop(current.crop, origin.crop)) return;
    edit(
      (p) => ({
        ...p,
        clips: p.clips.map((c) => (c.id === origin.clipId ? { ...c, crop: origin.crop } : c)),
      }),
      `crop-cancel-${origin.clipId}`,
    );
  }, [abandonGesture, edit]);

  /**
   * Entering the crop tool picks a clip if none is selected, because a crop
   * with nothing to crop is a dead screen. Leaving it without applying puts
   * the clip's original crop back.
   */
  const setTool = useCallback(
    (t: VideoTool) => {
      if (toolRef.current === "crop" && t !== "crop" && cropOrigin.current) {
        restoreCrop();
        cropOrigin.current = null;
        setCropDraftState(null);
      }
      setToolState(t);
      if (t === "crop") {
        const p = projectRef.current;
        let clip =
          selection.kind === "clip" && selection.ids.length
            ? p.clips.find((c) => c.id === selection.ids[0]) ?? null
            : null;
        if (!clip) clip = topVideoClipAt(p, timeRef.current);
        if (!clip) clip = p.clips.find((c) => p.tracks.find((tr) => tr.id === c.trackId)?.kind === "video") ?? null;
        if (!clip) {
          toast("Add a clip before cropping", "bad");
          setToolState("select");
          return;
        }
        setSelection({ kind: "clip", ids: [clip.id] });
        cropOrigin.current = { clipId: clip.id, crop: clip.crop };
        setCropDraftState(clip.crop ?? { ...FULL_CROP });
      }
    },
    [restoreCrop, selection, toast],
  );

  /** A draft write is a live preview on the clip, so the monitor stays truthful. */
  const setCropDraft = useCallback(
    (c: Crop | null) => {
      setCropDraftState(c);
      const target = cropOrigin.current?.clipId;
      if (!target) return;
      preview((p) => ({
        ...p,
        clips: p.clips.map((cl) => (cl.id === target ? { ...cl, crop: c } : cl)),
      }));
    },
    [preview],
  );

  /**
   * Writes one clip's crop as a single undo step.
   *
   * Which of the two write paths is right depends on whether a drag is still
   * open: during one, `preview` amends the entry the drag already pushed, so
   * the whole drag stays one step. Once the overlay has committed — which it
   * does on every pointerup and every arrow-key nudge — there is no entry to
   * amend, and a `preview` here would push a *second* one, making the first
   * Ctrl-Z after "Apply crop" appear to do nothing.
   */
  const writeCrop = useCallback(
    (clipId: string, crop: Crop | null, label: string) => {
      const apply = (p: Project): Project => ({
        ...p,
        clips: p.clips.map((c) => (c.id === clipId ? { ...c, crop } : c)),
      });
      if (gesture.current) {
        preview(apply);
        commit(label);
      } else {
        edit(apply, label);
      }
    },
    [commit, edit, preview],
  );

  const applyCrop = useCallback(() => {
    const origin = cropOrigin.current;
    const draft = cropDraft;
    if (!origin) return;
    const full =
      !draft || (draft.w >= 0.999 && draft.h >= 0.999 && draft.x <= 0.001 && draft.y <= 0.001);
    // Deliberately only the clip's crop changes. The project keeps its output
    // size, so cropping never silently re-scales the export or forces a
    // re-encode decision; the renderer fits the cropped region into the frame.
    writeCrop(origin.clipId, full ? null : draft, `crop-${origin.clipId}`);
    cropOrigin.current = null;
    setCropDraftState(null);
    setToolState("select");
    toast(full ? "Crop cleared" : "Crop applied");
  }, [cropDraft, toast, writeCrop]);

  const cancelCrop = useCallback(() => {
    restoreCrop();
    cropOrigin.current = null;
    setCropDraftState(null);
    setToolState("select");
  }, [restoreCrop]);

  /* ---------- timeline actions ---------- */

  const splitAtPlayhead = useCallback(() => {
    const p = projectRef.current;
    const t = timeRef.current;
    const targets = p.clips.filter((c) => !c.locked && t > c.start + 1e-3 && t < clipEnd(c) - 1e-3);
    const chosen =
      selection.kind === "clip"
        ? targets.filter((c) => selection.ids.includes(c.id))
        : targets;
    const list = chosen.length ? chosen : targets;
    if (!list.length) {
      toast("Nothing to split at the playhead", "bad");
      return;
    }
    edit((cur) => list.reduce((acc, c) => T.splitAt(acc, c.id, t), cur), `split-${Date.now()}`);
    toast(list.length === 1 ? "Clip split" : `${list.length} clips split`);
  }, [edit, selection, toast]);

  const deleteSelection = useCallback(() => {
    if (selection.kind === "clip" && selection.ids.length) {
      const ids = selection.ids;
      edit(
        (p) => ids.reduce((acc, id) => T.removeClip(acc, id, ripple), p),
        `delete-${Date.now()}`,
      );
      setSelection({ kind: "none" });
      return;
    }
    if (selection.kind === "overlay") {
      const id = selection.id;
      edit((p) => ({ ...p, overlays: p.overlays.filter((o) => o.id !== id) }), `delete-${Date.now()}`);
      setSelection({ kind: "none" });
      return;
    }
    if (selection.kind === "caption") {
      const id = selection.id;
      edit((p) => ({ ...p, captions: p.captions.filter((c) => c.id !== id) }), `delete-${Date.now()}`);
      setSelection({ kind: "none" });
    }
  }, [edit, ripple, selection]);

  const duplicateSelection = useCallback(() => {
    if (selection.kind !== "clip" || !selection.ids.length) return;
    const p = projectRef.current;
    const picked = p.clips.filter((c) => selection.ids.includes(c.id));
    if (!picked.length) return;
    const made: string[] = [];
    edit((cur) => {
      let next = cur;
      for (const c of picked) {
        const copy: Clip = {
          ...c,
          id: `${c.id}d${Math.random().toString(36).slice(2, 7)}`,
          start: clipEnd(c),
        };
        made.push(copy.id);
        next = T.addClip(next, copy);
      }
      return next;
    }, `duplicate-${Date.now()}`);
    setSelection({ kind: "clip", ids: made });
  }, [edit, selection]);

  /* ---------- import ---------- */

  const computeWaveform = useCallback(async (assetId: string, blob: Blob, signal?: AbortSignal) => {
    try {
      const data = await waveformFor(blob, 2048, { signal });
      setWaveforms((cur) => new Map(cur).set(assetId, data));
    } catch {
      // A missing waveform is cosmetic; the clip still plays and exports.
    }
  }, []);

  const importFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter((f) => f.size > 0);
      if (!list.length) return;

      // Dropping twenty files used to commit you to all twenty. The probe
      // honours an AbortSignal at every await, so Cancel stops between files
      // and part-way through the current one.
      importAbort.current?.abort();
      const ac = new AbortController();
      importAbort.current = ac;

      let done = 0;
      let added = 0;
      let failed = 0;
      setImporting({ done: 0, total: list.length, name: list[0].name });
      for (const file of list) {
        if (ac.signal.aborted) break;
        setImporting({ done, total: list.length, name: file.name });
        try {
          const asset: MediaAsset = await probeFile(file, ac.signal);
          setBlobs((cur) => new Map(cur).set(asset.id, file));
          // `importAssetAsClip` adopts the frame format itself on an empty
          // project, which is why nothing here touches width/height/fps.
          edit((p) => importAssetAsClip(p, asset), `import-${asset.id}`);
          // The outcome matters: a refusal here is the difference between
          // "your work is safe" and "your work is safe but this file is not",
          // and the user can only act on it (save a project file, clear space)
          // if they are told. Not awaited — a 2 GB write must not hold up the
          // next file landing on the timeline.
          void saveAssetBlob(asset.id, file).then(
            (outcome) => {
              if (outcome.ok) return;
              setUnkeptMedia((cur) => (cur.includes(file.name) ? cur : [...cur, file.name]));
              toast(outcome.message, "bad");
            },
            () => {
              setUnkeptMedia((cur) => (cur.includes(file.name) ? cur : [...cur, file.name]));
            },
          );
          if (asset.hasAudio) void computeWaveform(asset.id, file, ac.signal);
          added += 1;
        } catch (err) {
          if ((err as DOMException | undefined)?.name === "AbortError") break;
          failed += 1;
          toast(`Could not read ${file.name}`, "bad");
        }
        done += 1;
      }
      setImporting(null);
      if (importAbort.current === ac) importAbort.current = null;

      // Saying "Added 3 files" after three failures is a lie the user acts on.
      if (ac.signal.aborted) {
        toast(added ? `Stopped — kept ${added} of ${list.length}` : "Import cancelled");
      } else if (added === 0) {
        if (failed > 1) toast(`Could not read any of those ${failed} files`, "bad");
      } else if (added === 1 && list.length === 1) {
        toast(`Added ${list[0].name}`);
      } else {
        toast(failed ? `Added ${added} of ${list.length} files` : `Added ${added} files`);
      }
    },
    [computeWaveform, edit, toast],
  );

  /** Stops an import in flight; what has already landed on the timeline stays. */
  const cancelImport = useCallback(() => importAbort.current?.abort(), []);

  /* ---------- the three jobs ---------- */

  /**
   * Put the editor into the state one of the first screen's three jobs needs.
   *
   * Each job is "select the clip, arm the tool, open the panel" — the same
   * thing the `?tool=` and `?panel=` deep links from `/video` do, which is
   * why none of this needed new machinery. The one that does real work is
   * *Make it vertical*: `fitProjectTo(..., "fill")` is the engine's own
   * reframe-for-social path, changing the frame **and** rescaling every clip
   * to cover it. Writing the frame alone is what used to turn "9:16" into a
   * letterboxed strip inside a vertical box.
   */
  const applyJob = useCallback(
    (job: JobId) => {
      const p = projectRef.current;
      const first = [...p.clips].sort((a, b) => a.start - b.start)[0];
      if (!first) return;
      setSelection({ kind: "clip", ids: [first.id] });

      if (job === "vertical") {
        // One `edit`, so it is one undo step and the History list names it.
        edit((q) => fitProjectTo(q, VERTICAL_FRAME, "fill"), "Make it vertical");
        setToolState("select");
        // Position and Scale live in the Transform panel, collapsed by
        // default. Writing its remembered state before the inspector renders
        // means it is already open on the first paint.
        setRemembered("clip.transform", true);
        // Two frames: one for React to render the newly-open panel, one for
        // the browser to lay it out. A missed scroll costs nothing, so this
        // is deliberately not worth an observer.
        const id = groupBodyId("clip.transform");
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            document.getElementById(id)?.scrollIntoView({ block: "center" }),
          ),
        );
      } else if (job === "captions") {
        // The captions tool takes over the whole inspector, which is right:
        // the job is writing subtitles, not adjusting a clip.
        setToolState("captions");
      } else {
        // Trim needs nothing armed — the handles are on the clip and the
        // select tool is what grabs them. Putting the playhead at zero is
        // the one thing that helps, because the first thing anybody trims is
        // the dead air before they started talking.
        setToolState("select");
        seek(0);
      }
      setArmedJob(job);
    },
    [edit, seek],
  );

  /**
   * Import, then arm. Done here rather than in the shell because the shell
   * would have to watch for the clip appearing, and a React effect that
   * reacts to its own state is both a cascading render and a lint error.
   */
  const startJob = useCallback(
    async (files: FileList | File[], job: JobId | null) => {
      pendingJob.current = job;
      setArmedJob(null);
      await importFiles(files);
      const want = pendingJob.current;
      pendingJob.current = null;
      if (want) applyJob(want);
    },
    [applyJob, importFiles],
  );

  const clearArmedJob = useCallback(() => setArmedJob(null), []);

  /* ---------- clipboard ---------- */

  const copySelection = useCallback(async () => {
    const p = projectRef.current;
    if (selection.kind === "overlay") {
      const payload = copyOverlays(p, [selection.id]);
      if (!payload) {
        toast("Nothing to copy", "bad");
        return;
      }
      await writeClipboard(payload);
      toast("Overlay copied");
      return;
    }
    if (selection.kind !== "clip" || !selection.ids.length) {
      toast("Select something first", "bad");
      return;
    }
    const payload = copyClips(p, selection.ids);
    if (!payload) {
      toast("Nothing to copy", "bad");
      return;
    }
    await writeClipboard(payload);
    // The look of the first clip rides along in memory only, so that
    // Cmd+Shift+V straight after a Cmd+C does what the user expects without
    // the attributes overwriting the clips on the system clipboard.
    const first = p.clips.find((c) => c.id === selection.ids[0]);
    if (first) rememberLocally(copyAttributes(first));
    toast(payload.clips.length === 1 ? "Clip copied" : `${payload.clips.length} clips copied`);
  }, [selection, toast]);

  const pasteAtPlayhead = useCallback(async () => {
    const payload = await readClipboard("epv/clips");
    // Cmd+V with a file on the OS clipboard is an import, handled by the
    // window `paste` listener below. Without this the same keystroke would
    // import the file *and* paste whatever this tab last copied.
    if (Date.now() - filePasteAt.current < 400) return;
    const p = projectRef.current;
    const at = timeRef.current;

    if (isOverlayPayload(payload)) {
      const res = pasteOverlays(p, payload, at);
      if (!res.newIds.length) {
        toast(res.note ?? "Nothing to paste", "bad");
        return;
      }
      edit(() => res.project, `paste-${Date.now()}`);
      setSelection({ kind: "overlay", id: res.newIds[0] });
      toast(res.note ?? "Overlay pasted");
      return;
    }
    if (!isClipsPayload(payload)) {
      toast("Nothing to paste", "bad");
      return;
    }
    const anchor =
      selection.kind === "clip" && selection.ids.length
        ? p.clips.find((c) => c.id === selection.ids[0])?.trackId ?? null
        : null;
    const res = pasteClips(p, payload, at, anchor);
    if (!res.newIds.length) {
      toast(res.note ?? "Nothing to paste", "bad");
      return;
    }
    edit(() => res.project, `paste-${Date.now()}`);
    setSelection({ kind: "clip", ids: res.newIds });
    toast(res.note ?? (res.newIds.length === 1 ? "Pasted 1 clip" : `Pasted ${res.newIds.length} clips`));
  }, [edit, selection, toast]);

  const pasteAttributesToSelection = useCallback(
    async (which: AttrKey[] = ALL_ATTRS) => {
      if (selection.kind !== "clip" || !selection.ids.length) {
        toast("Select the clips to paste the look onto", "bad");
        return;
      }
      const payload = await readClipboard("epv/attrs");
      if (!isAttrsPayload(payload)) {
        toast("Copy a clip first, then paste its look", "bad");
        return;
      }
      const ids = selection.ids;
      edit((p) => applyAttributes(p, ids, payload, which), `attrs-${Date.now()}`);
      toast(ids.length === 1 ? "Look pasted" : `Look pasted onto ${ids.length} clips`);
    },
    [edit, selection, toast],
  );

  /* ---------- project files ---------- */

  /**
   * Swaps the document wholesale.
   *
   * Everything derived from the old project has to go with it: the undo stack
   * (an undo across an Open would resurrect a project the user closed), the
   * selection, the crop gesture and the playhead. Object URLs from the old
   * assets are handed back here rather than at unmount, because an editor
   * that is open all afternoon would otherwise hold every project ever
   * opened in it.
   */
  const replaceProject = useCallback(
    (p: Project, nextBlobs?: Map<string, Blob>) => {
      const have = nextBlobs ?? blobsRef.current;
      const base = normalise(p);
      // A saved file carries no URLs; mint one for every asset whose bytes we
      // still hold so the restored edit plays straight away.
      const assets = base.assets.map((a) => {
        if (a.url.startsWith("blob:")) return a;
        const blob = have.get(a.id);
        return blob ? { ...a, url: URL.createObjectURL(blob) } : { ...a, url: "" };
      });
      const fresh = normalise({ ...base, assets });

      const keep = new Set(fresh.assets.map((a) => a.url));
      for (const old of projectRef.current.assets) {
        if (old.url.startsWith("blob:") && !keep.has(old.url)) URL.revokeObjectURL(old.url);
        if (old.poster?.startsWith("blob:")) URL.revokeObjectURL(old.poster);
      }

      gesture.current = false;
      cropOrigin.current = null;
      projectRef.current = fresh;
      history.reset(fresh);
      // A new document means a new trail: undo must never be able to reach
      // back into the project that was open before, and the labels must not
      // describe edits to a file that is no longer here.
      trailRef.current = FRESH_TRAIL;
      syncTrail();
      if (nextBlobs) {
        blobsRef.current = new Map(nextBlobs);
        setBlobs(new Map(nextBlobs));
      }
      setSelection({ kind: "none" });
      setToolState("select");
      setCropDraftState(null);
      setUnkeptMedia([]);
      setPlaying(false);
      setLoopState(null);
      setInPoint(null);
      setOutPoint(null);
      setExportResult(null);
      timeRef.current = 0;
      seekEpoch.current += 1;
      setTime(0);
      audioRef.current?.seek(0);
      setMissingAssets(fresh.assets.filter((a) => !have.has(a.id)).map((a) => a.id));
      for (const a of fresh.assets) {
        const blob = have.get(a.id);
        if (blob && a.hasAudio) void computeWaveform(a.id, blob);
      }
    },
    [computeWaveform, history, syncTrail],
  );

  const saveProjectFile = useCallback(
    (copy = false) => {
      const p = projectRef.current;
      try {
        const named = copy ? { ...p, name: `${p.name} copy` } : p;
        const name = projectFileName(named);
        downloadBlob(exportProjectFile(named), name);
        toast(`Saved ${name} — your media stays on this device`);
      } catch {
        toast("Could not write the project file", "bad");
      }
    },
    [toast],
  );

  const openProjectFile = useCallback(
    async (file: File) => {
      try {
        const opened = await importProjectFile(file);
        const missing = opened.assets.filter((a) => !blobsRef.current.has(a.id));
        replaceProject(opened);
        setRestored(false);
        if (missing.length) {
          setDialog("relink");
          toast(`Opened ${opened.name} — ${missing.length} file${missing.length > 1 ? "s" : ""} to locate`);
        } else {
          toast(`Opened ${opened.name}`);
        }
      } catch (e) {
        // A truncated or hand-edited file must never reach render.
        toast(e instanceof Error ? e.message : "That file is not an EPV project", "bad");
      }
    },
    [replaceProject, toast],
  );

  const pickProjectFile = useCallback(() => {
    if (typeof document === "undefined") return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = `${PROJECT_FILE_EXT},application/json`;
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void openProjectFile(file);
    };
    input.click();
  }, [openProjectFile]);

  const newProject = useCallback(async () => {
    replaceProject(emptyProject("Untitled video"), new Map());
    setWaveforms(new Map());
    setMissingAssets([]);
    setRestored(false);
    await clearProject();
    toast("Started a new project");
  }, [replaceProject, toast]);

  const relinkMissing = useCallback(
    async (assetId: string, file: File) => {
      try {
        const { url, stored } = await relinkAsset(assetId, file);
        const next = new Map(blobsRef.current).set(assetId, file);
        blobsRef.current = next;
        setBlobs(next);
        silentEdit((p) => ({
          ...p,
          assets: p.assets.map((a) => (a.id === assetId ? { ...a, url, size: file.size } : a)),
        }));
        setMissingAssets((cur) => cur.filter((id) => id !== assetId));
        const asset = projectRef.current.assets.find((a) => a.id === assetId);
        if (asset?.hasAudio) void computeWaveform(assetId, file);
        if (!stored.ok) toast(stored.message, "bad");
        else toast(`Re-linked ${file.name}`);
      } catch {
        toast(`Could not read ${file.name}`, "bad");
      }
    },
    [computeWaveform, silentEdit, toast],
  );

  /* ---------- capabilities ---------- */

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const c = await capabilities();
        if (!live) return;
        setCaps(c);
        if (!c.webCodecs) {
          setNote("WebCodecs is unavailable — export falls back to a realtime recording.");
        }
      } catch {
        if (live) setCaps(null);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!caps) return;
    try {
      setSuggested(recommendedSettings(projectRef.current, caps));
    } catch {
      setSuggested(null);
    }
    // Only when capabilities or the output format change: the dialog owns its
    // own state after that, and re-suggesting under the user would be rude.
  }, [caps, project.width, project.height, project.frameRate]);

  /* ---------- persistence ---------- */

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const saved = await loadProject();
        if (live && saved && saved.project.clips.length > 0) {
          history.reset(normalise(saved.project));
          trailRef.current = FRESH_TRAIL;
          syncTrail();
          projectRef.current = normalise(saved.project);
          if (saved.blobs.size) setBlobs(new Map(saved.blobs));
          setRestored(true);
          const missing = saved.missing.length;
          if (missing) {
            setMissingAssets(saved.missing);
            // Named, not silently blank: the relink dialog says which files
            // the browser could not keep and offers to locate each one.
            setDialog("relink");
          }
          toast(
            missing
              ? `Restored your last edit — ${missing} file${missing > 1 ? "s" : ""} need re-adding`
              : "Restored your last edit",
          );
        }
      } catch {
        // A corrupt autosave must never stop the editor opening.
      } finally {
        if (live) {
          restoring.current = false;
          setReady(true);
        }
      }
    })();
    return () => {
      live = false;
    };
    // Mount only: restoring twice would clobber the user's work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * One write, shared by the debounce below and by the flush on hide.
   *
   * `saveProject` resolves with an outcome rather than throwing on a refusal,
   * so both have to be read: the rejection path is for a database that will
   * not open at all, and `ok: false` is for a disk that is full.
   */
  const writeNow = useCallback(async () => {
    const doc = projectRef.current;
    if (doc.clips.length === 0 && doc.assets.length === 0) return;
    setSavingNow(true);
    try {
      const outcome = await saveProject(doc);
      setSavingNow(false);
      if (outcome.ok) {
        setSaveFailed(false);
        setSavedDoc(doc);
      } else {
        setSaveFailed(true);
      }
    } catch {
      // A full disk is not worth a dialog, but it is worth a word: the
      // user is about to close the tab believing their edit is kept.
      setSavingNow(false);
      setSaveFailed(true);
    }
  }, []);

  useEffect(() => {
    if (restoring.current || exporting) return;
    // Nothing worth saving yet, and nothing worth claiming to have saved.
    if (project.clips.length === 0 && project.assets.length === 0) return;
    const handle = window.setTimeout(() => void writeNow(), AUTOSAVE_MS);
    return () => window.clearTimeout(handle);
  }, [project, exporting, writeNow]);

  /**
   * The debounce leaves a 1.2-second hole: edit, then reload inside it, and
   * the edit is gone. On a desktop that is a rare race; on iOS Safari, which
   * the research says *"does not warn you, it reloads the page"* when a tab
   * gets expensive, it is the normal case. So the moment the page is hidden
   * — which is the last event a killed tab reliably gets, and the only one
   * the back/forward cache does not skip — the pending write happens at once.
   *
   * This is best-effort by nature: IndexedDB is asynchronous and the browser
   * may not let the transaction finish. It closes the common hole, it does
   * not make the promise absolute, and the badge never claims otherwise.
   */
  useEffect(() => {
    const flush = () => {
      if (restoring.current || savedDoc === projectRef.current) return;
      void writeNow();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [savedDoc, writeNow]);

  const hasContent = project.clips.length > 0 || project.assets.length > 0;
  const saveState: "idle" | "dirty" | "saving" | "saved" | "partial" | "error" = saveFailed
    ? "error"
    : savingNow
      ? "saving"
      : !hasContent
        ? "idle"
        : savedDoc === project
          ? unkeptMedia.length > 0
            ? "partial"
            : "saved"
          : "dirty";

  const discardRestored = useCallback(() => {
    history.reset(emptyProject("Untitled video"));
    trailRef.current = FRESH_TRAIL;
    syncTrail();
    projectRef.current = emptyProject("Untitled video");
    setBlobs(new Map());
    setWaveforms(new Map());
    setSelection({ kind: "none" });
    setRestored(false);
    seek(0);
    toast("Started a new project");
  }, [history, seek, syncTrail, toast]);

  /* ---------- export ---------- */

  const startExport = useCallback(
    async (settings: ExportSettings, kind: ExportKind = "video") => {
      if (abortRef.current) {
        toast("An export is already running", "bad");
        return;
      }
      pause();
      setExportResult(null);
      const controller = new AbortController();
      abortRef.current = controller;
      setExporting({
        stage: "preparing",
        progress: 0,
        frame: 0,
        frames: 0,
        eta: null,
        bytes: 0,
        message: "Preparing…",
      });
      try {
        /* All three paths share the progress record, the cancel token and
           the result slot, so the dialog does not need to know which one
           ran. The audio and GIF pipelines have existed in
           `export-extras.ts` since round 2 and nothing in the interface
           could reach them until now. */
        const deps = { blobs: blobsRef.current };
        const onProgress = (p: ExportProgress) => setExporting(p);
        const result =
          kind === "audio"
            ? await exportAudioOnly(projectRef.current, settings, deps, onProgress, controller.signal)
            : kind === "gif"
              ? await exportGif(
                  projectRef.current,
                  settings,
                  deps,
                  gifSettings(settings),
                  onProgress,
                  controller.signal,
                )
              : await exportProject(projectRef.current, settings, deps, onProgress, controller.signal);
        // The exporter reports a cancel or a failure through the result as
        // well as through a throw, so both paths have to be read.
        if (result.stage === "cancelled") {
          toast("Export cancelled");
        } else if (result.stage === "failed" || result.blob.size === 0) {
          toast(result.message || "Export failed", "bad");
        } else {
          // Saved straight away, because that is what the button promised —
          // but the dialog stays open on its summary, so the file size, the
          // time it took and a second download are all still to hand.
          downloadResult(result);
          setExportResult(result);
          toast(`Saved ${result.fileName}`);
        }
      } catch (err) {
        if (controller.signal.aborted) toast("Export cancelled");
        else toast(err instanceof Error ? `Export failed: ${err.message}` : "Export failed", "bad");
      } finally {
        abortRef.current = null;
        setExporting(null);
      }
    },
    [pause, toast],
  );

  /**
   * A single frame. No progress record: it is one decode and one draw, and a
   * bar that appears and vanishes inside 300 ms is worse than none. It goes
   * through the same `exportStill` the rest of the pipeline uses, so the
   * picture it saves is the picture the export would have written — the old
   * dialog re-implemented this against its own canvas and the two could
   * drift.
   */
  const exportFrame = useCallback(
    async (settings: ExportSettings, at: number) => {
      try {
        const blob = await exportStill(projectRef.current, at, settings, { blobs: blobsRef.current });
        if (!blob) {
          toast("That frame could not be rendered here", "bad");
          return;
        }
        downloadBlob(blob, `${settings.fileName || "frame"}.png`);
        toast(`Saved ${settings.fileName || "frame"}.png`);
      } catch {
        toast("That frame could not be rendered", "bad");
      }
    },
    [toast],
  );

  const cancelExport = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clearExportResult = useCallback(() => setExportResult(null), []);

  useEffect(() => {
    if (!exporting) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [exporting]);

  /* ---------- paste ---------- */

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) return;
      }
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        filePasteAt.current = Date.now();
        void importFiles(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [importFiles]);

  /* ---------- audio graph lifetime ---------- */

  /**
   * Created at mount rather than on the first click.
   *
   * That is only safe because the chain from the play button to
   * `AudioPreview.resume()` is synchronous: an AudioContext made outside a
   * gesture starts suspended, and browsers only let it resume from inside
   * one. Inserting an `await` anywhere between the click handler and
   * `audio.play()` would silently leave every session muted until the second
   * press, with no error to find.
   */
  useEffect(() => {
    audioRef.current = AudioPreview.create();
    const audio = audioRef.current;
    return () => {
      audio?.dispose();
      audioRef.current = null;
    };
  }, []);

  /**
   * Keeps the audio engine's copy of the document in step, and warms the
   * buffers it cannot play without.
   *
   * Some clips have to have their samples rewritten before a single one can
   * be scheduled — reversed, denoised, normalised, speed-ramped, or with
   * "Make the voice clear" on. Until that buffer exists the preview plays
   * the raw recording, which is in sync but is *not what the export will
   * contain*. `prime` builds them, off the scheduling path, through the same
   * `prepareSegment` the mixdown calls, so what is heard and what is written
   * are the same samples rather than two versions that agree by inspection.
   *
   * Two details that are easy to get wrong:
   *
   * - **It settles first.** `preview()` writes a new project on every
   *   pointer move of a drag, and `setProject` tears down and rebuilds
   *   everything scheduled ahead of the playhead. Sixty of those a second is
   *   an audible stutter; one, 150 ms after the gesture ends, is not.
   * - **Repeats are nearly free.** Decoded assets, warps and rewritten
   *   segments are all cached by content key, so an edit elsewhere in the
   *   timeline re-primes to a handful of map lookups.
   */
  useEffect(() => {
    if (!ready) return;
    const audio = audioRef.current;
    if (!audio) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      audio.setMedia(blobsRef.current);
      audio.setProject(projectRef.current);
      void audio.prime(ctl.signal);
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [project, blobs, ready]);

  /* ---------- unmount: hand every byte back ---------- */

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const asset of projectRef.current.assets) {
        if (asset.url.startsWith("blob:")) URL.revokeObjectURL(asset.url);
        if (asset.poster?.startsWith("blob:")) URL.revokeObjectURL(asset.poster);
      }
    };
  }, []);

  /* ---------- the object ---------- */

  return {
    project,
    edit,
    preview,
    commit,
    undo,
    redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    undoLabel: trailView.undoLabel,
    redoLabel: trailView.redoLabel,
    undoTrail: trailView.trail,
    undoSteps,

    time,
    playing,
    seek,
    stepFrames,
    play,
    pause,
    togglePlay,
    loop,
    setLoop,

    selection,
    select,
    tool,
    setTool,
    activeClip,

    cropDraft,
    setCropDraft,
    cropRatio,
    setCropRatio,
    applyCrop,
    cancelCrop,

    zoom,
    setZoom,
    scroll,
    setScroll,
    snapping,
    setSnapping,
    ripple,
    setRipple,

    blobs,
    importFiles,
    importing,
    cancelImport,
    waveforms,

    caps,
    exporting,
    exportResult,
    clearExportResult,
    startExport,
    cancelExport,
    exportFrame,

    copySelection,
    pasteAtPlayhead,
    pasteAttributesToSelection,

    replaceProject,
    saveProjectFile,
    openProjectFile,
    pickProjectFile,
    newProject,
    missingAssets,
    relinkMissing,

    toast,
    frameBox,

    /* internals */
    setFrameBox,
    inPoint,
    outPoint,
    markIn,
    markOut,
    clearInOut,
    looping: loop !== null,
    toggleLoop,
    rate,
    setRate,
    volume,
    setVolume,
    muted,
    setMuted,
    level,
    splitAtPlayhead,
    duplicateSelection,
    deleteSelection,
    gotoCut,
    dialog,
    setDialog,
    suggested,
    restored,
    discardRestored,
    note,
    setNote,
    toasts,
    dismissToast: dismiss,
    ready,
    saveState,
    unkeptMedia,
    startJob,
    applyJob,
    armedJob,
    clearArmedJob,
  };
}

/** Exposed for the playbar's duration readout and the timeline ruler. */
export function editorDuration(p: Project): number {
  return Math.max(projectDuration(p), 0);
}
