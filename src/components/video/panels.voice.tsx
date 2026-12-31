"use client";

/**
 * "Make the voice clear" — the panel.
 *
 * One button. Behind it is a high-pass, a mud cut, a presence lift, a
 * de-esser that only runs when the recording is bright enough to need one,
 * a compressor and a loudness match — six decisions that already existed in
 * this editor as five separate controls plus a meter, and that nobody who
 * says "make the audio better" wants to meet one at a time. The individual
 * controls stay exactly where they were, in Tone and Clean up, one band
 * further down the inspector.
 *
 * Two things in here are not obvious.
 *
 * **The A/B restarts the transport.** `AudioPreview` is handed the project
 * when playback starts, so flipping the setting mid-play would not be heard.
 * Pausing and playing again on the next task is the only way to be sure the
 * ear is comparing what the file will actually contain.
 *
 * **"Check it" measures the real thing.** It runs the exact function the
 * exporter runs, over the whole clip, and reports the loudness and the peak
 * it got. A panel that estimated from a sample would be quoting a number the
 * file will not have.
 */

import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_VOICE,
  clipVoice,
  enhanceVoiceDetailed,
  voiceSettings,
  type VoiceFx,
  type VoiceReport,
} from "@/video/audio/clarity";
import { extractAudio } from "@/video/audio/mix";
import { sliceBuffer } from "@/video/audio/mix";
import { clipDuration, clipEnd, type Clip, type Project } from "@/video/types";
import { BarButton, Hint, Row, Slider } from "../editor/ui";
import { Busy, Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";

function writeVoice(p: Project, clipId: string, voice: VoiceFx | null): Project {
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (c.id !== clipId) return c;
      const fx = { ...(c.fx ?? {}) };
      if (voice) fx.voice = voice;
      else delete fx.voice;
      return { ...c, fx };
    }),
  };
}

const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "—");

export function VoicePanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const voice = clipVoice(clip);
  const on = voice !== null;
  // The measurement belongs to one clip at one strength; `for` records which,
  // so a stale number is dropped during render rather than in an effect.
  const [measured, setMeasured] = useState<{ for: string; report: VoiceReport | null }>({
    for: "",
    report: null,
  });
  const [checking, setChecking] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const restart = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const a = abort;
    const r = restart;
    return () => {
      a.current?.abort();
      a.current = null;
      if (r.current) clearTimeout(r.current);
    };
  }, []);

  // A measurement describes one clip at one strength over one range. Rather
  // than clear it when any of those change — which is a state write during
  // render, and a second render for nothing — the key it was taken under is
  // stored with it and checked here. A stale report is simply not shown, and
  // the next measurement overwrites it.
  const measureKey = `${clip.id}|${on ? voice.amount.toFixed(3) : "off"}|${clip.inPoint.toFixed(3)}|${clip.outPoint.toFixed(3)}`;
  const report = measured.for === measureKey ? measured.report : null;

  const set = (next: VoiceFx | null, label: string) => {
    api.edit((p) => writeVoice(p, clip.id, next), label);
  };

  /**
   * Flip the setting and play the same moment again, so the comparison is of
   * one passage against itself rather than of two different sentences.
   */
  function audition(next: VoiceFx | null) {
    set(next, next ? "Make the voice clear" : "Plain voice");
    const t = api.time >= clip.start && api.time < clipEnd(clip) ? api.time : clip.start;
    api.pause();
    if (restart.current) clearTimeout(restart.current);
    // Next task, not this one: the edit has to be in the store before the
    // transport re-reads the project it is going to play.
    restart.current = setTimeout(() => {
      api.seek(t);
      api.play();
    }, 0);
  }

  async function check() {
    const blob = api.blobs.get(clip.assetId);
    if (!blob) {
      setError("This clip's file is not loaded on this device.");
      return;
    }
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setChecking(0);
    try {
      const whole = await extractAudio(blob, ctl.signal);
      if (!whole) {
        setError("There is no sound in this clip.");
        return;
      }
      // Measure exactly what the export will process: this clip's own range.
      const segment = sliceBuffer(whole, clip.inPoint, clip.outPoint);
      const r = await enhanceVoiceDetailed(
        segment,
        voiceSettings(voice ?? { enabled: true, amount: 1 }) ?? DEFAULT_VOICE,
        { signal: ctl.signal, onProgress: (f) => setChecking(f) },
      );
      setMeasured({ for: measureKey, report: r.report });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setError("That clip's sound could not be read.");
      }
    } finally {
      if (abort.current === ctl) abort.current = null;
      setChecking(null);
    }
  }

  const long = clipDuration(clip) > 120;

  return (
    <Group
      title="Make the voice clear"
      collapsible
      id="audio.voice"
      active={on}
      note="One button: cuts the rumble, lifts the words out, evens the level and sets the loudness."
    >
      {!on ? (
        <>
          <Hint>
            For a recording that sounds thin, boomy, or too quiet in places. It is reversible,
            and the individual controls below are untouched by it.
          </Hint>
          <Row>
            <BarButton primary onClick={() => set({ enabled: true, amount: 1 }, "Make the voice clear")}>
              <VIcon.Wand /> Make the voice clear
            </BarButton>
          </Row>
        </>
      ) : (
        <>
          <p className="text-[0.8125rem] leading-[1.5] text-shell-ink">
            On. Rumble under 80&nbsp;Hz removed, words lifted out of the muddle, loud and quiet
            parts evened up, and the whole clip set to a comfortable loudness.
          </p>

          <Row>
            <BarButton onClick={() => audition(null)} title="Play this passage without it">
              Hear it without
            </BarButton>
            <BarButton onClick={() => audition({ enabled: true, amount: voice.amount })}>
              Hear it with
            </BarButton>
          </Row>
          {long && (
            <p className="mt-1 text-[0.6875rem] leading-[1.45] text-shell-text/70">
              This clip is {Math.round(clipDuration(clip) / 60)} minutes long, so the first switch
              takes a second while the sound is prepared.
            </p>
          )}

          <Slider
            label="Strength"
            value={Math.round(voice.amount * 100)}
            min={0}
            max={100}
            suffix="%"
            onChange={(v) =>
              api.preview((p) => writeVoice(p, clip.id, { enabled: true, amount: v / 100 }))
            }
            onCommit={() => api.commit("Make the voice clear")}
          />
          <p className="-mt-0.5 text-[0.6875rem] leading-[1.45] text-shell-text/70">
            Lower it to keep more of the room. The loudness is set either way.
          </p>

          {checking !== null ? (
            <div className="mt-2">
              <Busy
                label="Listening to the whole clip…"
                progress={checking}
                onCancel={() => abort.current?.abort()}
              />
            </div>
          ) : report ? (
            <div className="mt-2 rounded-[10px] border border-shell-line bg-shell-3/60 p-2.5">
              <p className="text-[0.8125rem] leading-[1.5] text-shell-ink">
                {report.gainDb > 0.5
                  ? `About ${Math.round(report.gainDb)} dB louder`
                  : report.gainDb < -0.5
                    ? `About ${Math.round(-report.gainDb)} dB quieter`
                    : "Already at the right level"}
                {report.compressionDb > 1
                  ? `, and ${Math.round(report.compressionDb)} dB steadier at its loudest.`
                  : "."}
                {report.deEssDb > 0.5
                  ? ` Sharp s sounds eased by ${report.deEssDb.toFixed(1)} dB.`
                  : " No de-essing needed."}
              </p>
              <p className="mt-1 font-mono text-[0.6875rem] leading-[1.6] text-shell-text/75">
                loudness {f1(report.beforeLufs)} → {f1(report.afterLufs)} LUFS · peak{" "}
                {f1(20 * Math.log10(Math.max(1e-9, report.afterPeak)))} dBFS ·{" "}
                {report.afterPeak < 1 ? "no clipping" : "CLIPPING"}
                <br />
                room {f1(report.noiseFloorDb)} dBFS
                {report.noiseFloorDb > -40 && " — noisy; try Remove background noise below"}
              </p>
            </div>
          ) : null}

          <Row>
            {checking === null && (
              <BarButton onClick={() => void check()}>Check what it did</BarButton>
            )}
            <BarButton danger onClick={() => set(null, "Plain voice")}>
              Turn it off
            </BarButton>
          </Row>
        </>
      )}

      {error && (
        <p className="mt-2 text-[0.8125rem] text-coral" role="alert">
          {error}
        </p>
      )}
    </Group>
  );
}
