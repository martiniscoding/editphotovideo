/**
 * Copy and paste for the timeline.
 *
 * Three separate things travel on the clipboard and they are deliberately
 * different shapes:
 *
 *   - **clips** — whole edits, with their timing, that land somewhere new;
 *   - **attributes** — a clip's *look* with none of its timing, which is how
 *     a grade is carried across a twelve-cut sequence without re-dragging a
 *     slider twelve times;
 *   - **overlays** — titles, shapes and masks, which live on the project
 *     rather than on a track.
 *
 * Two decisions are worth stating.
 *
 * First, everything goes out as JSON behind a magic prefix on the *system*
 * clipboard, so a user can copy a graded clip in one tab and paste it into a
 * second tab of the editor. The Clipboard API is routinely blocked (no user
 * gesture, no permission, insecure context, Firefox's missing `readText`), so
 * every call is best-effort and a module-scope store always holds the same
 * payload. Reading tolerates anything: a clipboard full of someone else's
 * text is a miss, never an exception.
 *
 * Second, paste never trusts the payload's geometry. Clips come back rebased
 * to zero and are placed through the real timeline operations, pushed forward
 * past whatever is already on the track, so a paste cannot overwrite work or
 * leave the document in a state `normalize` would have to repair.
 */

import type {
  BlendMode,
  Clip,
  ClipAudioFx,
  ColorAdjust,
  Crop,
  MediaAsset,
  Overlay,
  Project,
  Track,
  TrackKind,
  Transform,
} from "./types";
import { clipEnd, uid } from "./types";
import { addClip, addOverlay, addTrack, normalize, trackClips } from "./timeline";

/* ---------------------------------------------------------------------------
   Payload formats
--------------------------------------------------------------------------- */

/** Anything we put on the system clipboard starts with this. */
export const CLIPBOARD_PREFIX = "EPV-EDIT-v1:";

export type ClipboardPayload = {
  kind: "epv/clips";
  version: 1;
  savedAt: string;
  /** The frame the clips were cut against, so a paste can explain a mismatch. */
  frame: { width: number; height: number };
  /** Clip snapshots with fresh timing: the earliest starts at 0. */
  clips: Clip[];
  /** The kind of track each clip came off, parallel to `clips`. */
  kinds: TrackKind[];
  /** Source track id per clip, so relative stacking survives the trip. */
  from: string[];
  /** Assets the clips reference. Session URLs are stripped; bytes never travel. */
  assets: MediaAsset[];
  /** Asset ids referenced, for a quick "do we have the media?" check. */
  assetIds: string[];
  /** Seconds from the first clip's start to the last clip's end. */
  span: number;
};

export type OverlayPayload = {
  kind: "epv/overlays";
  version: 1;
  savedAt: string;
  /** Rebased so the earliest overlay starts at 0. */
  overlays: Overlay[];
  span: number;
};

/** Which parts of a look `pasteAttributes` should carry. */
export type AttrKey =
  | "crop"
  | "transform"
  | "color"
  | "lut"
  | "opacity"
  | "blend"
  | "audio";

export const ALL_ATTRS: AttrKey[] = [
  "crop",
  "transform",
  "color",
  "lut",
  "opacity",
  "blend",
  "audio",
];

export const ATTR_LABELS: Record<AttrKey, string> = {
  crop: "Crop",
  transform: "Position and rotation",
  color: "Colour",
  lut: "Look (LUT)",
  opacity: "Opacity",
  blend: "Blend mode",
  audio: "Volume and audio effects",
};

export type ClipAttributes = {
  kind: "epv/attrs";
  version: 1;
  savedAt: string;
  /** Where it came from, for the toast. */
  sourceName: string;
  crop: Crop | null;
  transform: Transform;
  color: ColorAdjust;
  lutId: string | null;
  lutStrength: number;
  opacity: number;
  blend: BlendMode;
  volume: number;
  fx: ClipAudioFx | null;
};

export type AnyPayload = ClipboardPayload | OverlayPayload | ClipAttributes;

export function isClipsPayload(v: AnyPayload | null): v is ClipboardPayload {
  return v !== null && v.kind === "epv/clips";
}

export function isOverlayPayload(v: AnyPayload | null): v is OverlayPayload {
  return v !== null && v.kind === "epv/overlays";
}

export function isAttrsPayload(v: AnyPayload | null): v is ClipAttributes {
  return v !== null && v.kind === "epv/attrs";
}

/* ---------------------------------------------------------------------------
   Copying clips
--------------------------------------------------------------------------- */

/** Object URLs are session-scoped; a payload that carried one would lie. */
function stripAsset(a: MediaAsset): MediaAsset {
  return { ...a, url: "", poster: null };
}

function kindOfTrack(p: Project, trackId: string): TrackKind {
  for (const t of p.tracks) if (t.id === trackId) return t.kind;
  return "video";
}

/**
 * Snapshots the named clips. Returns null when nothing copyable was named,
 * so the caller can say "nothing selected" rather than putting an empty
 * payload on the clipboard and silently blanking what was there.
 */
export function copyClips(p: Project, ids: string[]): ClipboardPayload | null {
  const wanted = new Set(ids);
  const picked = p.clips.filter((c) => wanted.has(c.id)).sort((a, b) => a.start - b.start);
  if (!picked.length) return null;

  const base = picked[0].start;
  let end = 0;
  for (const c of picked) end = Math.max(end, clipEnd(c) - base);

  const assetIds: string[] = [];
  for (const c of picked) if (!assetIds.includes(c.assetId)) assetIds.push(c.assetId);

  return {
    kind: "epv/clips",
    version: 1,
    savedAt: new Date().toISOString(),
    frame: { width: p.width, height: p.height },
    // Rebased to zero: where a paste lands is the playhead's business, not
    // the copy's, and an absolute start would make cross-project paste absurd.
    clips: picked.map((c) => ({ ...c, start: Math.max(0, c.start - base) })),
    kinds: picked.map((c) => kindOfTrack(p, c.trackId)),
    from: picked.map((c) => c.trackId),
    assets: p.assets.filter((a) => assetIds.includes(a.id)).map(stripAsset),
    assetIds,
    span: end,
  };
}

/* ---------------------------------------------------------------------------
   Pasting clips
--------------------------------------------------------------------------- */

export type PasteResult = {
  project: Project;
  newIds: string[];
  /** Plain-words explanation when something was dropped or moved. Else null. */
  note: string | null;
};

function tracksOfKind(p: Project, kind: TrackKind): Track[] {
  return p.tracks.filter((t) => t.kind === kind);
}

/**
 * How far forward the whole paste has to slide so that nothing on any target
 * track is overwritten. Returns 0 when the clips already fit.
 */
function pushPast(
  p: Project,
  placed: Array<{ trackId: string; offset: number; len: number }>,
  at: number,
): number {
  let shift = 0;
  // A handful of passes is plenty: each one lands the paste past at least one
  // blocking clip, and tracks hold a finite number of them.
  for (let pass = 0; pass < 64; pass++) {
    let worst = 0;
    for (const item of placed) {
      const start = at + shift + item.offset;
      const stop = start + item.len;
      for (const other of trackClips(p, item.trackId)) {
        if (clipEnd(other) <= start + 1e-4 || other.start >= stop - 1e-4) continue;
        worst = Math.max(worst, clipEnd(other) - start);
      }
    }
    if (worst <= 1e-4) return shift;
    shift += worst;
  }
  return shift;
}

/**
 * Drops a payload onto the timeline at `at` seconds.
 *
 * `trackId` is a preference, not an instruction: it is used for the first
 * group of clips of its own kind, and the rest fan out onto the tracks above
 * it, new ones being made when the payload came from a taller stack than this
 * project has. Clips whose media this project does not know are refused —
 * bytes never travel on a clipboard, so pasting them would make blank clips.
 */
export function pasteClips(
  p: Project,
  payload: ClipboardPayload,
  at: number,
  trackId?: string | null,
): PasteResult {
  const have = new Set(p.assets.map((a) => a.id));
  const keep: number[] = [];
  let dropped = 0;
  for (let i = 0; i < payload.clips.length; i++) {
    if (have.has(payload.clips[i].assetId)) keep.push(i);
    else dropped++;
  }
  if (!keep.length) {
    return {
      project: p,
      newIds: [],
      note:
        dropped > 0
          ? "Those clips use media this project does not have. Add the file first, then paste."
          : "Nothing to paste.",
    };
  }

  // Distinct source tracks, in the order they first appear, per kind. Two
  // clips that shared a track still share one here, so a stacked copy pastes
  // back as a stack rather than collapsing into one line.
  const groups = new Map<string, { kind: TrackKind; order: number }>();
  for (const i of keep) {
    const src = payload.from[i] ?? "v1";
    if (groups.has(src)) continue;
    const kind = payload.kinds[i] ?? "video";
    groups.set(src, { kind, order: groups.size });
  }

  let next = p;
  const target = new Map<string, string>();
  for (const kind of ["video", "audio"] as TrackKind[]) {
    const sources = [...groups.entries()].filter(([, g]) => g.kind === kind).map(([id]) => id);
    if (!sources.length) continue;
    const existing = tracksOfKind(next, kind);
    const preferred = trackId ? existing.findIndex((t) => t.id === trackId) : -1;
    const base = preferred >= 0 ? preferred : 0;
    for (let i = 0; i < sources.length; i++) {
      const list = tracksOfKind(next, kind);
      const wantIndex = base + i;
      let track = list[wantIndex] ?? null;
      // A locked track is not somewhere a paste may land; make a fresh one.
      if (!track || track.locked) {
        next = addTrack(next, kind);
        const grown = tracksOfKind(next, kind);
        track = grown[grown.length - 1];
      }
      target.set(sources[i], track.id);
    }
  }

  const items = keep.map((i) => {
    const c = payload.clips[i];
    const src = payload.from[i] ?? "v1";
    return {
      clip: c,
      trackId: target.get(src) ?? next.tracks[0].id,
      offset: Math.max(0, c.start),
      len: Math.max(1 / 240, clipEnd(c) - c.start),
    };
  });

  const landed = Math.max(0, at);
  const shift = pushPast(next, items, landed);

  const lutIds = new Set(next.luts.map((l) => l.id));
  let lostLut = 0;
  const newIds: string[] = [];
  for (const item of items) {
    const keepLut = item.clip.lutId === null || lutIds.has(item.clip.lutId);
    if (!keepLut) lostLut++;
    const copy: Clip = {
      ...item.clip,
      id: uid("c"),
      trackId: item.trackId,
      start: landed + shift + item.offset,
      // A head transition overlaps whatever came before it on the *old*
      // track; carrying it here would blend into an unrelated clip.
      transition: null,
      lutId: keepLut ? item.clip.lutId : null,
    };
    newIds.push(copy.id);
    next = addClip(next, copy);
  }

  const notes: string[] = [];
  if (dropped) notes.push(`${dropped} clip${dropped > 1 ? "s" : ""} skipped — their media is not in this project`);
  if (shift > 1e-3) notes.push(`moved ${shift.toFixed(2)}s later to keep clear of what was there`);
  if (lostLut) notes.push("a custom LUT was dropped");

  return {
    project: normalize(next),
    newIds,
    note: notes.length ? `Pasted; ${notes.join("; ")}.` : null,
  };
}

/* ---------------------------------------------------------------------------
   Attributes — a clip's look, without its timing
--------------------------------------------------------------------------- */

export function copyAttributes(clip: Clip): ClipAttributes {
  return {
    kind: "epv/attrs",
    version: 1,
    savedAt: new Date().toISOString(),
    sourceName: clip.name,
    crop: clip.crop ? { ...clip.crop } : null,
    transform: { ...clip.transform },
    color: { ...clip.color },
    lutId: clip.lutId,
    lutStrength: clip.lutStrength,
    opacity: clip.opacity,
    blend: clip.blend,
    volume: clip.volume,
    fx: clip.fx ? { ...clip.fx, eq: clip.fx.eq ? { ...clip.fx.eq } : undefined } : null,
  };
}

/**
 * Carries a look onto other clips. Timing, media and keyframes are
 * deliberately untouched: a graded 12-cut sequence keeps its cuts.
 *
 * A clip that animates one of these properties keeps its keyframes, so the
 * pasted static value is what the animation is offset from — same rule the
 * inspector's sliders already follow.
 */
export function pasteAttributes(
  p: Project,
  ids: string[],
  attrs: ClipAttributes,
  which: AttrKey[] = ALL_ATTRS,
): Project {
  const want = new Set(which);
  if (!want.size || !ids.length) return p;
  const targets = new Set(ids);
  const lutIds = new Set(p.luts.map((l) => l.id));

  const clips = p.clips.map((c) => {
    if (!targets.has(c.id) || c.locked) return c;
    const next: Clip = { ...c };
    if (want.has("crop")) next.crop = attrs.crop ? { ...attrs.crop } : null;
    if (want.has("transform")) next.transform = { ...attrs.transform };
    if (want.has("color")) next.color = { ...attrs.color };
    if (want.has("lut")) {
      const ok = attrs.lutId === null || lutIds.has(attrs.lutId);
      next.lutId = ok ? attrs.lutId : null;
      next.lutStrength = attrs.lutStrength;
    }
    if (want.has("opacity")) next.opacity = attrs.opacity;
    if (want.has("blend")) next.blend = attrs.blend;
    if (want.has("audio")) {
      next.volume = attrs.volume;
      if (attrs.fx) next.fx = { ...attrs.fx, eq: attrs.fx.eq ? { ...attrs.fx.eq } : undefined };
      else delete next.fx;
    }
    return next;
  });

  return normalize({ ...p, clips });
}

/* ---------------------------------------------------------------------------
   Overlays
--------------------------------------------------------------------------- */

export function copyOverlays(p: Project, ids: string[]): OverlayPayload | null {
  const wanted = new Set(ids);
  const picked = p.overlays.filter((o) => wanted.has(o.id)).sort((a, b) => a.start - b.start);
  if (!picked.length) return null;
  const base = picked[0].start;
  let span = 0;
  for (const o of picked) span = Math.max(span, o.end - base);
  return {
    kind: "epv/overlays",
    version: 1,
    savedAt: new Date().toISOString(),
    overlays: picked.map((o) => ({ ...o, start: Math.max(0, o.start - base), end: Math.max(0.02, o.end - base) })),
    span,
  };
}

/**
 * Pastes overlays at `at`. An image overlay whose asset this project does not
 * have is refused for the same reason a clip is: it would paste a hole.
 */
export function pasteOverlays(
  p: Project,
  payload: OverlayPayload,
  at: number,
): { project: Project; newIds: string[]; note: string | null } {
  const have = new Set(p.assets.map((a) => a.id));
  const landed = Math.max(0, at);
  let next = p;
  const newIds: string[] = [];
  let dropped = 0;
  for (const o of payload.overlays) {
    if (o.kind === "image" && !have.has(o.assetId)) {
      dropped++;
      continue;
    }
    const copy = {
      ...o,
      id: uid("o"),
      start: landed + o.start,
      end: landed + Math.max(o.start + 0.02, o.end),
    } as Overlay;
    newIds.push(copy.id);
    next = addOverlay(next, copy);
  }
  if (!newIds.length) {
    return { project: p, newIds: [], note: dropped ? "Those overlays use an image this project does not have." : null };
  }
  return {
    project: next,
    newIds,
    note: dropped ? `${dropped} image overlay${dropped > 1 ? "s" : ""} skipped — the picture is not in this project.` : null,
  };
}

/* ---------------------------------------------------------------------------
   The clipboard itself

   The in-memory store is the source of truth; the system clipboard is a bonus
   that makes tab-to-tab paste work where the browser allows it. Writes go to
   both, reads prefer the system clipboard (it may hold something newer from
   another tab) and fall back to memory.
--------------------------------------------------------------------------- */

type Memory = {
  clips: ClipboardPayload | null;
  overlays: OverlayPayload | null;
  attrs: ClipAttributes | null;
};

const memory: Memory = { clips: null, overlays: null, attrs: null };

function remember(payload: AnyPayload): void {
  if (payload.kind === "epv/clips") memory.clips = payload;
  else if (payload.kind === "epv/overlays") memory.overlays = payload;
  else memory.attrs = payload;
}

/**
 * Puts a payload in the in-tab store without touching the system clipboard.
 * Used to stash a clip's look alongside the clips themselves, since the two
 * cannot both occupy the one text slot the OS gives us.
 */
export function rememberLocally(payload: AnyPayload): void {
  remember(payload);
}

/** Last thing copied in this tab, whatever the browser allowed. */
export function localClipboard(): Memory {
  return memory;
}

export function encodePayload(payload: AnyPayload): string {
  return CLIPBOARD_PREFIX + JSON.stringify(payload);
}

/**
 * Reads one of ours out of arbitrary clipboard text. Anything else — a URL, a
 * paragraph, truncated JSON — is a miss, not an error.
 */
export function decodePayload(text: string): AnyPayload | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(CLIPBOARD_PREFIX)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed.slice(CLIPBOARD_PREFIX.length));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const kind = (raw as { kind?: unknown }).kind;
  if (kind === "epv/clips") {
    const v = raw as Partial<ClipboardPayload>;
    if (!Array.isArray(v.clips) || !v.clips.length) return null;
    return {
      kind: "epv/clips",
      version: 1,
      savedAt: typeof v.savedAt === "string" ? v.savedAt : "",
      frame: v.frame && typeof v.frame.width === "number" ? v.frame : { width: 1920, height: 1080 },
      clips: v.clips,
      kinds: Array.isArray(v.kinds) ? v.kinds : v.clips.map(() => "video" as TrackKind),
      from: Array.isArray(v.from) ? v.from : v.clips.map((c) => c.trackId),
      assets: Array.isArray(v.assets) ? v.assets : [],
      assetIds: Array.isArray(v.assetIds) ? v.assetIds : v.clips.map((c) => c.assetId),
      span: typeof v.span === "number" ? v.span : 0,
    };
  }
  if (kind === "epv/overlays") {
    const v = raw as Partial<OverlayPayload>;
    if (!Array.isArray(v.overlays) || !v.overlays.length) return null;
    return { kind: "epv/overlays", version: 1, savedAt: v.savedAt ?? "", overlays: v.overlays, span: v.span ?? 0 };
  }
  if (kind === "epv/attrs") {
    const v = raw as Partial<ClipAttributes>;
    if (!v.transform || !v.color) return null;
    return {
      kind: "epv/attrs",
      version: 1,
      savedAt: typeof v.savedAt === "string" ? v.savedAt : "",
      sourceName: typeof v.sourceName === "string" ? v.sourceName : "a clip",
      crop: v.crop ?? null,
      transform: v.transform,
      color: v.color,
      lutId: typeof v.lutId === "string" ? v.lutId : null,
      lutStrength: typeof v.lutStrength === "number" ? v.lutStrength : 1,
      opacity: typeof v.opacity === "number" ? v.opacity : 1,
      blend: (v.blend ?? "normal") as BlendMode,
      volume: typeof v.volume === "number" ? v.volume : 1,
      fx: v.fx ?? null,
    };
  }
  return null;
}

/** Writes to memory always, and to the system clipboard when it is allowed. */
export async function writeClipboard(payload: AnyPayload): Promise<void> {
  remember(payload);
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(encodePayload(payload));
    }
  } catch {
    // Blocked without a gesture, or no permission. Memory already has it, so
    // paste inside this tab still works and nothing needs saying.
  }
}

/**
 * Reads whichever of ours is on the clipboard. `prefer` picks which in-memory
 * payload to fall back to when the system clipboard holds nothing of ours.
 */
export async function readClipboard(prefer: AnyPayload["kind"]): Promise<AnyPayload | null> {
  let fromSystem: AnyPayload | null = null;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      fromSystem = decodePayload(await navigator.clipboard.readText());
    }
  } catch {
    // Firefox has no readText for pages, Safari asks, Chrome needs a gesture.
  }
  if (fromSystem && fromSystem.kind === prefer) return fromSystem;
  const mine =
    prefer === "epv/clips" ? memory.clips : prefer === "epv/overlays" ? memory.overlays : memory.attrs;
  // Something of ours but of the wrong sort still beats nothing when memory
  // is empty: the caller can tell the user what it actually holds.
  return mine ?? fromSystem;
}
