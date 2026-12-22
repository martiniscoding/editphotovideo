"use client";

import { useMemo, useState } from "react";
import type { AudioFx } from "@/video/audio/graph";
import { detectSilence, extractAudio, fxForClip, type Span } from "@/video/audio/mix";
import type { Clip, Project, Track } from "@/video/types";
import { clipDuration, clipEnd, uid } from "@/video/types";
import { BarButton, Hint, Row, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { clamp, detachAudio, fmtTimecode, patchClips, totalDuration } from "./util";

/**
 * The audio panel.
 *
 * `Clip` in `src/video/types.ts` carries volume, mute and fades, but the
 * mixer's own `AudioFx` (EQ, pan, denoise, normalise, pitch) has nowhere to
 * live on it. Rather than drop four controls the brief asks for, they are
 * stored in an `fx` bag on the clip, and `clipFx` below merges that bag over
 * `fxForClip`. Hand `clipFx` to `mixdown` as its `fxFor` option and preview,
 * mixdown and export all read the same settings:
 *
 *     mixdown(project, blobs, rate, ch, onProgress, signal, { fxFor: clipFx })
 *
 * The integrator can fold the bag into `Clip` proper whenever they like; it is
 * plain JSON either way, so it survives persistence as it stands.
 */

/** The subset of `AudioFx` this panel edits. Everything else keeps its default. */
export type ClipFxPatch = Partial<Pick<AudioFx, "eq" | "pan" | "denoise" | "normalize" | "pitchPreserved">>;

type ClipWithFx = Clip & { fx?: ClipFxPatch };

export function clipFxPatch(clip: Clip): ClipFxPatch {
  return (clip as ClipWithFx).fx ?? {};
}

/** The effects a clip actually gets: the mixer's defaults, then this panel's. */
export function clipFx(clip: Clip, track: Track): AudioFx {
  const base = fxForClip(clip, track);
  const patch = clipFxPatch(clip);
  return { ...base, ...patch, eq: { ...base.eq, ...(patch.eq ?? {}) } };
}

function withFx(clip: Clip, patch: ClipFxPatch): Partial<Clip> {
  const current = clipFxPatch(clip);
  const next: ClipFxPatch = {
    ...current,
    ...patch,
    eq: { low: 0, mid: 0, high: 0, ...current.eq, ...(patch.eq ?? {}) },
  };
  return { fx: next } as unknown as Partial<Clip>;
}

export function AudioPanel({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const eq = { low: 0, mid: 0, high: 0, ...clipFxPatch(clip).eq };
  const fx = clipFxPatch(clip);
  const length = clipDuration(clip);
  const asset = api.project.assets.find((a) => a.id === clip.assetId);
  const waveform = api.waveforms.get(clip.assetId) ?? null;
  const [gaps, setGaps] = useState<Span[] | null>(null);
  const [scanning, setScanning] = useState(false);

  const set = (patch: Partial<Clip>, label: string) =>
    api.edit((p) => patchClips(p, ids, patch), label);

  // A level taken from the stored peaks at the playhead, used while paused and
  // whenever the shell's own output meter is not available.
  const level = useMemo(() => {
    if (!waveform || !waveform.length) return 0;
    if (api.time < clip.start || api.time > clipEnd(clip)) return 0;
    const srcDur = asset?.duration && asset.duration > 0 ? asset.duration : Math.max(0.001, length);
    const mediaT = clip.inPoint + ((api.time - clip.start) / Math.max(0.001, length)) * (clip.outPoint - clip.inPoint);
    const idx = clamp(Math.floor((mediaT / srcDur) * waveform.length), 0, waveform.length - 1);
    const peak = Math.abs(waveform[idx] ?? 0);
    return clamp(peak * (clip.muted ? 0 : clip.volume), 0, 1.5);
  }, [waveform, api.time, clip, asset, length]);

  // The shell's own output meter when it is there, the stored peaks otherwise.
  const liveLevel = (api as { level?: number }).level;
  const shown = api.playing && typeof liveLevel === "number" ? liveLevel : level;
  const db = shown > 0.0005 ? 20 * Math.log10(shown) : -60;

  async function scanSilence() {
    const blob = api.blobs.get(clip.assetId);
    if (!blob) {
      api.toast("That clip's audio is not loaded", "bad");
      return;
    }
    setScanning(true);
    try {
      const buffer = await extractAudio(blob);
      if (!buffer) {
        api.toast("That clip has no audio to scan", "bad");
        return;
      }
      // −38 dBFS over a third of a second: quiet enough to be a pause, long
      // enough not to be a breath between two words.
      const found = detectSilence(buffer, -38, 0.35);
      const inside = (Array.isArray(found) ? found : [])
        .filter((g) => g && g.end > clip.inPoint && g.start < clip.outPoint)
        .map((g) => ({
          start: Math.max(g.start, clip.inPoint),
          end: Math.min(g.end, clip.outPoint),
        }))
        .filter((g) => g.end - g.start > 0.15);
      setGaps(inside);
      if (!inside.length) api.toast("No silent gaps worth cutting");
    } catch {
      api.toast("Could not scan this clip", "bad");
    } finally {
      setScanning(false);
    }
  }

  function applyGapRemoval(found: Span[]) {
    api.edit((p) => {
      const next = removeSilence(p, clip.id, found);
      return { ...next, duration: totalDuration(next) };
    }, "Remove silent gaps");
    setGaps(null);
  }

  const removed = gaps ? gaps.reduce((n, g) => n + (g.end - g.start) / Math.max(0.01, clip.speed), 0) : 0;

  return (
    <>
      <Group
      title="Audio"
      collapsible
      id="audio"
      note="Level, pan, fades, EQ, compression and noise clean-up."
    >
        {!asset?.hasAudio && <Hint>This clip has no audio track.</Hint>}
        <Slider
          label="Volume"
          value={Math.round(clip.volume * 100)}
          min={0}
          max={400}
          suffix="%"
          disabled={clip.muted}
          onChange={(v) => api.preview((p) => patchClips(p, ids, { volume: v / 100 }))}
          onCommit={() => api.commit("Volume")}
        />
        <div
          className="mt-1 h-2 w-full overflow-hidden rounded-full bg-shell-3"
          role="meter"
          aria-label="Level at the playhead"
          aria-valuemin={-60}
          aria-valuemax={6}
          aria-valuenow={Math.round(db)}
        >
          <div
            className={`h-full transition-[width] duration-75 ${level > 1 ? "bg-coral" : "bg-mint"}`}
            style={{ width: `${clamp(level, 0, 1.2) * 83}%` }}
          />
        </div>
        <p className="mt-1 font-mono text-[0.6875rem] text-shell-text/75">
          {db <= -59.5 ? "−∞" : `${db.toFixed(1)}`} dB at {fmtTimecode(api.time, api.project.frameRate)}
          {shown > 1 && <span className="ml-2 text-coral">clipping</span>}
        </p>
        <Toggle label="Mute" checked={clip.muted} onChange={(v) => set({ muted: v }, "Mute clip")} />
      </Group>

      <Group title="Fades" collapsible id="audio.fades">
        <Slider
          label="Fade in"
          value={Math.round(clip.audioFadeIn * 100) / 100}
          min={0}
          max={Math.max(0.5, length)}
          step={0.05}
          suffix="s"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { audioFadeIn: v }))}
          onCommit={() => api.commit("Audio fade")}
        />
        <Slider
          label="Fade out"
          value={Math.round(clip.audioFadeOut * 100) / 100}
          min={0}
          max={Math.max(0.5, length)}
          step={0.05}
          suffix="s"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { audioFadeOut: v }))}
          onCommit={() => api.commit("Audio fade")}
        />
      </Group>

      <Group title="Tone" collapsible id="audio.tone">
        <Slider
          label="Low"
          value={eq.low}
          min={-24}
          max={24}
          step={0.5}
          suffix=" dB"
          onChange={(v) => api.preview((p) => patchClips(p, ids, withFx(clip, { eq: { ...eq, low: v } })))}
          onCommit={() => api.commit("EQ")}
        />
        <Slider
          label="Mid"
          value={eq.mid}
          min={-24}
          max={24}
          step={0.5}
          suffix=" dB"
          onChange={(v) => api.preview((p) => patchClips(p, ids, withFx(clip, { eq: { ...eq, mid: v } })))}
          onCommit={() => api.commit("EQ")}
        />
        <Slider
          label="High"
          value={eq.high}
          min={-24}
          max={24}
          step={0.5}
          suffix=" dB"
          onChange={(v) => api.preview((p) => patchClips(p, ids, withFx(clip, { eq: { ...eq, high: v } })))}
          onCommit={() => api.commit("EQ")}
        />
        <Slider
          label="Pan"
          value={Math.round((fx.pan ?? 0) * 100)}
          min={-100}
          max={100}
          onChange={(v) => api.preview((p) => patchClips(p, ids, withFx(clip, { pan: v / 100 })))}
          onCommit={() => api.commit("Pan")}
        />
      </Group>

      <Group title="Clean up" collapsible id="audio.clean">
        <Toggle
          label="Normalise — match this clip to the project's loudness at export"
          checked={fx.normalize ?? false}
          onChange={(v) => set(withFx(clip, { normalize: v }), "Normalise")}
        />
        <Toggle
          label="Preserve pitch when the speed is not 1×"
          checked={fx.pitchPreserved ?? true}
          onChange={(v) => set(withFx(clip, { pitchPreserved: v }), "Preserve pitch")}
        />
        <Slider
          label="Remove background noise"
          value={Math.round((fx.denoise ?? 0) * 100)}
          min={0}
          max={100}
          onChange={(v) => api.preview((p) => patchClips(p, ids, withFx(clip, { denoise: v / 100 })))}
          onCommit={() => api.commit("Noise reduction")}
        />
        <Row>
          <BarButton onClick={() => api.edit((p) => detachAudio(p, clip.id), "Detach audio")}>
            <VIcon.Music /> Detach audio
          </BarButton>
          <BarButton onClick={() => void scanSilence()} disabled={scanning}>
            <VIcon.Scissors /> {scanning ? "Scanning…" : "Find silent gaps"}
          </BarButton>
        </Row>

        {gaps && (
          <div className="mt-3 rounded-[10px] border border-shell-line bg-shell-3/60 p-2.5">
            {gaps.length === 0 ? (
              <p className="text-[0.8125rem] text-shell-text">Nothing silent enough to cut.</p>
            ) : (
              <>
                <p className="text-[0.8125rem] text-shell-ink">
                  {gaps.length} {gaps.length === 1 ? "gap" : "gaps"} — {removed.toFixed(1)}s would come out.
                </p>
                <ul className="epv-scroll mt-1.5 max-h-28 overflow-y-auto font-mono text-[0.6875rem] text-shell-text">
                  {gaps.map((g, i) => (
                    <li key={`${g.start}-${i}`}>
                      {fmtTimecode(g.start, api.project.frameRate)} →{" "}
                      {fmtTimecode(g.end, api.project.frameRate)}
                    </li>
                  ))}
                </ul>
                <Row>
                  <BarButton primary onClick={() => applyGapRemoval(gaps)}>
                    Cut them
                  </BarButton>
                  <BarButton onClick={() => setGaps(null)}>Keep them</BarButton>
                </Row>
              </>
            )}
          </div>
        )}
      </Group>
    </>
  );
}

/**
 * Replaces one clip with the pieces between its silent ranges, laid end to
 * end, and pulls everything later on the track back by what was removed. Doing
 * it here rather than through a sequence of split/delete calls keeps it to one
 * undo entry and avoids a half-cut timeline if a range is malformed.
 */
export function removeSilence(p: Project, clipId: string, gaps: Span[]): Project {
  const clip = p.clips.find((c) => c.id === clipId);
  if (!clip || !gaps.length) return p;

  const ordered = [...gaps].sort((a, b) => a.start - b.start);
  const keep: Array<{ in: number; out: number }> = [];
  let cursor = clip.inPoint;
  for (const g of ordered) {
    const s = clamp(g.start, clip.inPoint, clip.outPoint);
    const e = clamp(g.end, clip.inPoint, clip.outPoint);
    if (s - cursor > 0.02) keep.push({ in: cursor, out: s });
    cursor = Math.max(cursor, e);
  }
  if (clip.outPoint - cursor > 0.02) keep.push({ in: cursor, out: clip.outPoint });
  if (!keep.length) return p;

  const speed = Math.max(0.01, clip.speed);
  let at = clip.start;
  const pieces: Clip[] = keep.map((k, i) => {
    const first = i === 0;
    const last = i === keep.length - 1;
    const piece: Clip = {
      ...clip,
      // The first piece keeps the original id so a selection survives the cut.
      id: first ? clip.id : uid("c"),
      start: at,
      inPoint: k.in,
      outPoint: k.out,
      transition: first ? clip.transition : null,
      fadeIn: first ? clip.fadeIn : 0,
      audioFadeIn: first ? clip.audioFadeIn : 0,
      fadeOut: last ? clip.fadeOut : 0,
      audioFadeOut: last ? clip.audioFadeOut : 0,
      keyframes: first ? clip.keyframes : [],
    };
    at += (k.out - k.in) / speed;
    return piece;
  });

  const oldEnd = clipEnd(clip);
  const shift = at - oldEnd; // negative: everything after moves left
  const clips = p.clips
    .filter((c) => c.id !== clipId)
    .map((c) =>
      c.trackId === clip.trackId && c.start >= oldEnd - 1e-6
        ? { ...c, start: Math.max(0, c.start + shift) }
        : c,
    );
  return { ...p, clips: [...clips, ...pieces] };
}
