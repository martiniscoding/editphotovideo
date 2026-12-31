"use client";

/**
 * "Remove silences" — the panel.
 *
 * The algorithm is the easy half. The hard half is that every review of every
 * product in this category says the same thing: the cuts were not wrong, they
 * were *unreviewable*. "It cut my laughter and I couldn't get it back." So
 * the shape of this screen is a direct answer to that:
 *
 *  1. **Nothing happens until Apply.** Scanning produces a proposal; the
 *     timeline is untouched until the one primary button is pressed.
 *  2. **The proposal is drawn, not described.** The strip under the heading
 *     is this clip's own waveform with the proposed cuts struck through it.
 *     A number of pauses tells you nothing about whether the right ones were
 *     found; a picture does.
 *  3. **Individual cuts can be kept.** Click one on the strip and it is
 *     spared. This is the whole answer to the laughter complaint, and it
 *     costs about fifteen lines.
 *  4. **The count updates live.** Re-planning is under a millisecond because
 *     the file is read once and only the proposal is recomputed, so the
 *     sliders move against a number that moves with them.
 *  5. **One undo step.** `applySilencePlan` returns the whole new project, so
 *     one Ctrl-Z puts every cut back.
 *
 * The level track is cached per asset at module scope, so clicking away to
 * another clip and back does not re-read a 300 MB file.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_SILENCE,
  applySilencePlan,
  clipStrip,
  collateralClips,
  effectiveOptions,
  planSilences,
  scanLevels,
  type LevelTrack,
  type SilenceOptions,
  type SilencePlan,
} from "@/video/audio/silence";
import { clipDuration, clipEnd, clipRamp, projectDuration, type Clip } from "@/video/types";
import { BarButton, Chip, Hint, Row, Slider, Toggle } from "../editor/ui";
import { Busy, Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { fmtDuration } from "./util";

/* ---------------------------------------------------------------------------
   The scan cache

   A 30-minute track's level data is about 1.5 MB, and reading it takes three
   seconds. Four of them is six megabytes, which is nothing next to re-reading
   the file every time the selection changes.
--------------------------------------------------------------------------- */

const SCANS = new Map<string, LevelTrack>();
const SCAN_LIMIT = 4;

function remember(assetId: string, levels: LevelTrack): void {
  SCANS.delete(assetId);
  SCANS.set(assetId, levels);
  while (SCANS.size > SCAN_LIMIT) {
    const oldest = SCANS.keys().next().value;
    if (oldest === undefined) break;
    SCANS.delete(oldest);
  }
}

/* ---------------------------------------------------------------------------
   The three named settings

   The research's own wording: Gentle (leave breathing room) / Normal / Tight
   (podcast style). Each is a complete set of the three real numbers, which
   stay visible and adjustable under "Adjust" for anyone who wants them.
--------------------------------------------------------------------------- */

type PresetName = "gentle" | "normal" | "tight";

const PRESETS: Record<PresetName, SilenceOptions> = {
  gentle: { overFloor: 5, minSilence: 0.9, padding: 0.4, gentle: true },
  normal: { ...DEFAULT_SILENCE },
  tight: { overFloor: 14, minSilence: 0.25, padding: 0.1, gentle: true },
};

function presetOf(o: SilenceOptions): PresetName | null {
  for (const name of ["gentle", "normal", "tight"] as PresetName[]) {
    const p = PRESETS[name];
    if (
      Math.abs(p.overFloor - o.overFloor) < 0.01 &&
      Math.abs(p.minSilence - o.minSilence) < 0.001 &&
      Math.abs(p.padding - o.padding) < 0.001
    ) {
      return name;
    }
  }
  return null;
}

/** mm:ss, the way a duration is read out loud. */
const dur = (s: number) => fmtDuration(Math.max(0, s));

/* ---------------------------------------------------------------------------
   The strip
--------------------------------------------------------------------------- */

const STRIP_BUCKETS = 220;
const STRIP_H = 44;

/**
 * The clip's waveform with the proposed cuts over it. Clicking a cut keeps
 * that pause; clicking anywhere else moves the playhead there, so a pause can
 * be listened to before it is spared.
 */
function Strip({
  levels,
  clip,
  cuts,
  kept,
  onToggle,
  onSeek,
  playhead,
}: {
  levels: LevelTrack;
  clip: Clip;
  cuts: { start: number; end: number }[];
  kept: Set<string>;
  onToggle: (key: string) => void;
  onSeek: (t: number) => void;
  playhead: number | null;
}) {
  const bars = useMemo(() => clipStrip(levels, clip, STRIP_BUCKETS), [levels, clip]);
  const length = Math.max(0.001, clipDuration(clip));
  const x = (t: number) => ((t - clip.start) / length) * 100;

  return (
    <div className="mt-2">
      <svg
        viewBox={`0 0 ${STRIP_BUCKETS} ${STRIP_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`This clip's sound, with ${cuts.length} pauses marked for removal`}
        className="h-11 w-full cursor-crosshair rounded-[8px] border border-shell-line bg-shell-3"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const f = (e.clientX - box.left) / Math.max(1, box.width);
          onSeek(clip.start + f * length);
        }}
      >
        {/* The pauses, behind the wave, so the wave stays readable. */}
        {cuts.map((c) => {
          const key = c.start.toFixed(2);
          const spared = kept.has(key);
          const left = (x(c.start) / 100) * STRIP_BUCKETS;
          const w = Math.max(1.2, ((c.end - c.start) / length) * STRIP_BUCKETS);
          return (
            <rect
              key={key}
              x={left}
              y={0}
              width={w}
              height={STRIP_H}
              className={spared ? "fill-mint/25" : "fill-coral/35"}
              style={{ cursor: "pointer" }}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(key);
              }}
            >
              <title>
                {spared
                  ? `Kept — ${(c.end - c.start).toFixed(1)}s pause. Click to cut it.`
                  : `Cutting ${(c.end - c.start).toFixed(1)}s. Click to keep it.`}
              </title>
            </rect>
          );
        })}
        {Array.from(bars).map((v, i) => {
          const h = Math.max(1, v * (STRIP_H - 4));
          return (
            <rect
              key={i}
              x={i + 0.15}
              y={(STRIP_H - h) / 2}
              width={0.7}
              height={h}
              className="fill-shell-ink/55"
            />
          );
        })}
        {playhead !== null && (
          <rect
            x={(x(playhead) / 100) * STRIP_BUCKETS}
            y={0}
            width={0.6}
            height={STRIP_H}
            className="fill-violet"
          />
        )}
      </svg>
      <p className="mt-1 text-[0.6875rem] leading-[1.45] text-shell-text/70">
        Click a marked pause to keep it. Click anywhere else to listen from there.
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   The panel
--------------------------------------------------------------------------- */

type ScanState = {
  /** Which file this proposal belongs to. */
  assetId: string;
  levels: LevelTrack | null;
  /** Keys (`start.toFixed(2)`) of the pauses the user has spared. */
  kept: Set<string>;
  error: string | null;
};

/** The state a freshly selected file starts in: its cached scan, if any. */
function freshScan(assetId: string): ScanState {
  return { assetId, levels: SCANS.get(assetId) ?? null, kept: new Set(), error: null };
}

export function SilencePanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const assetId = clip.assetId;
  const [scan, setScan] = useState<ScanState>(() => freshScan(assetId));
  const [progress, setProgress] = useState<number | null>(null);
  const [options, setOptions] = useState<SilenceOptions>({ ...DEFAULT_SILENCE });
  const [adjusting, setAdjusting] = useState(false);
  const abort = useRef<AbortController | null>(null);

  /*
   * Selecting a different file must show that file's proposal — its cached
   * scan if it has one, nothing if it has not — and never the previous
   * clip's cuts drawn over another waveform.
   *
   * It is *derived* rather than written: a state write during render is a
   * wasted render and, under the React compiler's lint rules, an error.
   * `state` below is what this render is about; every write goes through
   * `patch`, which rebases onto the right file first, so a scan that lands
   * after the selection moved cannot write itself into the new file's slot.
   * The Inspector also mounts this panel under `key={clip.assetId}`, which
   * makes the mismatch impossible in practice — this keeps it correct even
   * where it is not.
   */
  const state = scan.assetId === assetId ? scan : freshScan(assetId);
  const { levels, kept, error } = state;

  const patch = useCallback(
    (fn: (s: ScanState) => ScanState) =>
      setScan((s) => fn(s.assetId === assetId ? s : freshScan(assetId))),
    [assetId],
  );

  // A scan in flight when the panel goes away must not keep reading the file.
  useEffect(() => {
    const ctl = abort;
    return () => {
      ctl.current?.abort();
      ctl.current = null;
    };
  }, []);

  const plan: SilencePlan | null = useMemo(
    () => (levels ? planSilences(levels, clip, options) : null),
    [levels, clip, options],
  );

  /** The plan with the spared pauses taken out of it. What Apply uses. */
  const effective: SilencePlan | null = useMemo(() => {
    if (!plan) return null;
    if (kept.size === 0) return plan;
    const cuts = plan.cuts.filter((c) => !kept.has(c.start.toFixed(2)));
    let removed = 0;
    for (const c of cuts) removed += c.end - c.start;
    return { ...plan, cuts, removed };
  }, [plan, kept]);

  const before = projectDuration(api.project);
  const after = effective ? Math.max(0, before - effective.removed) : before;
  const collateral = effective ? collateralClips(api.project, effective) : 0;

  const fail = useCallback(
    (message: string | null) => patch((s) => ({ ...s, error: message })),
    [patch],
  );

  const runScan = useCallback(async () => {
    const blob = api.blobs.get(assetId);
    if (!blob) {
      fail("This clip's file is not loaded on this device.");
      return;
    }
    const ctl = new AbortController();
    abort.current = ctl;
    fail(null);
    setProgress(0);
    try {
      const found = await scanLevels(blob, {
        signal: ctl.signal,
        onProgress: (f) => setProgress(f),
      });
      if (ctl.signal.aborted) return;
      if (!found) {
        fail("There is no sound in this clip to scan.");
        return;
      }
      remember(assetId, found);
      setScan({ assetId, levels: found, kept: new Set(), error: null });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        fail("That clip's sound could not be read.");
      }
    } finally {
      if (abort.current === ctl) abort.current = null;
      setProgress(null);
    }
  }, [api, assetId, fail]);

  /** Drops the proposal, keeping the (expensive) level data cached. */
  const clearPlan = useCallback(
    () => patch((s) => ({ ...s, levels: null, kept: new Set(), error: null })),
    [patch],
  );

  function apply() {
    const p = effective;
    if (!p || p.cuts.length === 0) return;
    const n = p.cuts.length;
    api.edit((proj) => applySilencePlan(proj, p), `Removed ${n} pause${n === 1 ? "" : "s"}`);
    api.toast(`Removed ${n} pause${n === 1 ? "" : "s"} · Ctrl-Z puts them back`);
    // The clip has become several clips, so the proposal no longer describes
    // anything. The level track stays cached; only the proposal is dropped.
    clearPlan();
    setAdjusting(false);
  }

  const inClip = api.time >= clip.start && api.time <= clipEnd(clip);
  const ramped = clipRamp(clip) !== null;
  const eff = effectiveOptions(options);
  const preset = presetOf(options);

  return (
    <Group
      title="Remove silences"
      collapsible
      id="audio.silence"
      note="Find the pauses in this clip and take them out. Nothing is cut until you say so."
    >
      {ramped ? (
        /* A speed ramp makes media time a non-linear function of timeline
           time, so a cut list cannot be mapped between them and
           `planSilences` refuses. Say so *before* the scan rather than after
           it: reading a 300 MB file for thirty seconds to then report that it
           was never going to work is the rudest possible version of this. */
        <>
          <p className="text-[0.8125rem] font-semibold text-shell-ink">
            This clip has a speed ramp
          </p>
          <p className="mt-1 text-[0.8125rem] leading-[1.5] text-shell-text">
            Its sound and its timeline do not run at the same rate, so pauses cannot be cut out of
            it. Remove the ramp under Movement if you want to tighten it up.
          </p>
        </>
      ) : progress !== null ? (
        <Busy
          label="Listening for pauses…"
          progress={progress}
          detail="Reading the whole clip once. Nothing is being changed."
          onCancel={() => abort.current?.abort()}
        />
      ) : !levels ? (
        <>
          <Hint>
            Finds the dead air in this clip and shows you what it would cut, before it cuts
            anything.
          </Hint>
          <Row>
            <BarButton primary onClick={() => void runScan()}>
              <VIcon.Scissors /> Find the pauses
            </BarButton>
          </Row>
        </>
      ) : !plan || plan.problem !== null ? (
        <Problem plan={plan} onRescan={() => void runScan()} onDismiss={clearPlan} />
      ) : plan.cuts.length === 0 ? (
        <>
          <Hint>No pauses long enough to be worth cutting. Try “Tight”.</Hint>
          <Row>
            <Chip onClick={() => setOptions({ ...PRESETS.tight })}>Tight</Chip>
            <BarButton onClick={clearPlan}>Cancel</BarButton>
          </Row>
        </>
      ) : (
        <>
          <p className="text-[0.9375rem] font-semibold leading-[1.3] text-shell-ink">
            {effective && effective.cuts.length > 0
              ? `${effective.cuts.length} pause${effective.cuts.length === 1 ? "" : "s"} found`
              : "Every pause kept"}
            <span className="ml-2 font-mono text-[0.8125rem] font-normal tabular-nums text-shell-text">
              {dur(before)} → {dur(after)}
            </span>
          </p>

          <Strip
            levels={levels}
            clip={clip}
            cuts={plan.cuts}
            kept={kept}
            playhead={inClip ? api.time : null}
            onToggle={(key) =>
              patch((s) => {
                const next = new Set(s.kept);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return { ...s, kept: next };
              })
            }
            onSeek={(t) => api.seek(t)}
          />

          <div className="mt-2.5">
            <p className="mb-1 text-[0.75rem] text-shell-text">How much to cut</p>
            <Row>
              <Chip
                grow
                active={preset === "gentle"}
                onClick={() => setOptions({ ...PRESETS.gentle })}
                title="Only the long pauses, and plenty of room left around them"
              >
                Gentle
              </Chip>
              <Chip
                grow
                active={preset === "normal"}
                onClick={() => setOptions({ ...PRESETS.normal })}
              >
                Normal
              </Chip>
              <Chip
                grow
                active={preset === "tight"}
                onClick={() => setOptions({ ...PRESETS.tight })}
                title="Podcast style: every pause shortened as far as it will go"
              >
                Tight
              </Chip>
            </Row>
          </div>

          <Toggle
            label="Avoid harsh cuts — leave more room and dissolve each join"
            checked={options.gentle}
            onChange={(v) => setOptions({ ...options, gentle: v })}
          />

          {collateral > 0 && (
            <Hint>
              {collateral} other clip{collateral === 1 ? "" : "s"} cross{collateral === 1 ? "es" : ""}{" "}
              these pauses. {collateral === 1 ? "It" : "They"} will be shortened to match, so
              everything stays in sync. Lock a track to leave it alone.
            </Hint>
          )}

          <Row>
            <BarButton
              primary
              onClick={apply}
              disabled={!effective || effective.cuts.length === 0}
            >
              Apply
            </BarButton>
            <BarButton onClick={() => setAdjusting(!adjusting)}>
              {adjusting ? "Hide settings" : "Adjust"}
            </BarButton>
            <BarButton onClick={clearPlan}>Cancel</BarButton>
          </Row>

          {adjusting && (
            <div className="mt-2 rounded-[10px] border border-shell-line bg-shell-3/60 p-2.5">
              <Slider
                label="Count as quiet below"
                value={Math.round(options.overFloor)}
                min={2}
                max={20}
                suffix=" dB over the room"
                onChange={(v) => setOptions({ ...options, overFloor: v })}
              />
              <Slider
                label="Only pauses longer than"
                value={Math.round(options.minSilence * 100) / 100}
                min={0.15}
                max={2}
                step={0.05}
                suffix=" s"
                onChange={(v) => setOptions({ ...options, minSilence: v })}
              />
              <Slider
                label="Leave this much of each pause"
                value={Math.round(options.padding * 100) / 100}
                min={0.05}
                max={0.6}
                step={0.05}
                suffix=" s"
                onChange={(v) => setOptions({ ...options, padding: v })}
              />
              <p className="mt-1.5 font-mono text-[0.6875rem] leading-[1.6] text-shell-text/75">
                room {plan.noiseFloorDb.toFixed(0)} dB · voice {plan.speechDb.toFixed(0)} dB ·
                cutting under {plan.thresholdDb.toFixed(0)} dB
                <br />
                in use: {eff.minSilence.toFixed(2)}s minimum, {eff.padding.toFixed(2)}s kept
                {eff.crossfade > 0 ? `, ${Math.round(eff.crossfade * 1000)}ms dissolve` : ""}
              </p>
            </div>
          )}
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

/**
 * The "it cannot work on this clip" screens.
 *
 * Reporting zero cuts on a track with music under it is a lie by omission:
 * the detector did not fail to find pauses, there were none to find. Each of
 * these says which it is and what to do instead.
 */
function Problem({
  plan,
  onRescan,
  onDismiss,
}: {
  plan: SilencePlan | null;
  onRescan: () => void;
  onDismiss: () => void;
}) {
  const problem = plan?.problem ?? null;
  const copy: Record<string, { title: string; body: string }> = {
    "never-quiet": {
      title: "The background never gets quiet enough to find pauses",
      body:
        "Something runs all the way through this clip — music, traffic, or a loud room — so there is no quiet to tell a pause apart from speech. Clean the sound up first with “Make the voice clear” and “Remove background noise”, then try again.",
    },
    "all-quiet": {
      title: "This clip is silent all the way through",
      body: "There is nothing here loud enough to be speech, so there is nothing to cut around.",
    },
    ramped: {
      title: "This clip has a speed ramp",
      body:
        "Its sound and its timeline do not run at the same rate, so pauses cannot be cut out of it yet. Remove the ramp first if you want to tighten it up.",
    },
    "too-short": {
      title: "This clip is too short to scan",
      body: "There is not enough audio here to measure a noise floor from.",
    },
  };
  const c = copy[problem ?? "too-short"] ?? copy["too-short"];
  return (
    <>
      <p className="text-[0.8125rem] font-semibold text-shell-ink">{c.title}</p>
      <p className="mt-1 text-[0.8125rem] leading-[1.5] text-shell-text">{c.body}</p>
      {plan && problem === "never-quiet" && (
        <p className="mt-1.5 font-mono text-[0.6875rem] text-shell-text/75">
          room {plan.noiseFloorDb.toFixed(0)} dB · voice {plan.speechDb.toFixed(0)} dB — only{" "}
          {(plan.speechDb - plan.noiseFloorDb).toFixed(0)} dB between them
        </p>
      )}
      <Row>
        <BarButton onClick={onRescan}>Scan again</BarButton>
        <BarButton onClick={onDismiss}>Close</BarButton>
      </Row>
    </>
  );
}
