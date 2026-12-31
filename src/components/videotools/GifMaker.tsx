"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Chips,
  Note,
  Panel,
  Row,
  Warn,
} from "../tools/ToolShell";
import { exportGif } from "../../video/export";
import type { GifSettings } from "../../video/export-extras";
import { formatBytes } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { RangeFields, RangePreview, TrimBar, type Range } from "./ClipPicker";
import { baseSettings, keepRange } from "./derive";
import { weighGif, type GifWeight } from "./gifWeight";
import { useExportJob } from "./useExportJob";
import { useSharedRenderer } from "./useSharedRenderer";
import { baseName, useVideoSource } from "./useVideoSource";
import {
  ActionBar,
  Finish,
  JobProgress,
  OtherTools,
  SourceCard,
  VideoDropZone,
  VideoToolPage,
  WhyLocal,
  timecode,
  useBlobUrl,
  useResettable,
  useSettled,
} from "./VideoToolShell";

/**
 * Video in, GIF out.
 *
 * This is the biggest single intent in the whole category — `gif maker` alone
 * is 1.5M searches a month, and ezgif.com takes 6.2M visits a month doing
 * essentially this one job — and it is the thing serious video editors bury
 * three menus deep as an export format. Here it is a page.
 *
 * The defaults are the research's: start at 0, five seconds, 480 px wide,
 * 15 frames a second. The user sees their own clip looping before they are
 * asked anything.
 *
 * The one number that matters is the weight, because a GIF that will not fit
 * in a Discord message is not a GIF. It is measured, not modelled — see
 * `gifWeight.ts` — and it updates whenever a control settles.
 */

const WIDTHS = [
  { id: "240", label: "240 px", hint: "Tiny. For an emoji-sized reaction." },
  { id: "320", label: "320 px", hint: "Small. Fine in a chat window." },
  { id: "480", label: "480 px", hint: "The usual choice. Readable, still sendable." },
  { id: "640", label: "640 px", hint: "Big. Looks good, costs about four times a 320." },
  { id: "960", label: "960 px", hint: "Very big. Only worth it for something with fine detail." },
] as const;

const RATES = [
  { id: "8", label: "Choppy", hint: "8 a second. Half the size of smooth, and obviously stuttery." },
  { id: "12", label: "Normal", hint: "12 a second. What most GIFs on the internet are." },
  { id: "15", label: "Smooth", hint: "15 a second. Noticeably nicer on movement." },
  { id: "20", label: "Smoothest", hint: "20 a second. Diminishing returns, and a third bigger again." },
] as const;

const COLOURS = [
  { id: "256", label: "All the colours", hint: "256 per frame — the most GIF can hold." },
  { id: "128", label: "Fewer", hint: "128 per frame. A little banding, maybe a fifth smaller." },
  { id: "64", label: "Fewest", hint: "64 per frame. Visibly posterised, and much smaller." },
] as const;

/** Places people are actually trying to fit a GIF into. */
const BUDGETS = [
  { id: "8", label: "Discord (8 MB)", bytes: 8 * 1024 * 1024 },
  { id: "2", label: "Chat (2 MB)", bytes: 2 * 1024 * 1024 },
  { id: "25", label: "Email (25 MB)", bytes: 25 * 1024 * 1024 },
] as const;

export default function GifMaker() {
  const src = useVideoSource();
  const job = useExportJob();
  /* The weigher runs part of the export pipeline on every settled change, so
     it draws through the page's one context rather than building a new one
     each time -- see useSharedRenderer. */
  const getRenderer = useSharedRenderer();

  // The research's defaults, per file: start at 0, five seconds, 480 px, 15 fps.
  const sourceKey = src.source?.asset.id ?? "";
  const [range, setRange] = useResettable<Range>(sourceKey, () => ({
    a: 0,
    b: Math.min(5, src.source?.asset.duration ?? 5),
  }));
  const [scrub, setScrub] = useState<number | null>(null);
  const [width, setWidth] = useState<string>("480");
  const [rate, setRate] = useState<string>("15");
  const [colours, setColours] = useState<string>("256");

  /* The measurement, tagged with the settings it was taken for — so "are we
     out of date" is derived rather than stored, and nothing sets state
     synchronously inside an effect. */
  const [measured, setMeasured] = useState<{ key: string; weight: GifWeight | null } | null>(null);

  /* ---- what the user picked, as numbers the engine wants ---- */

  const duration = src.source?.asset.duration ?? 0;

  const project = useMemo(() => {
    if (!src.source) return null;
    return keepRange(src.source.project, range.a, range.b);
  }, [src.source, range.a, range.b]);

  const dims = useMemo(() => {
    const a = src.source?.asset;
    if (!a || a.width <= 0) return { w: 480, h: 270 };
    const w = Number(width);
    const h = Math.max(2, Math.round((w * a.height) / a.width));
    return { w, h };
  }, [src.source, width]);

  const gif: GifSettings = useMemo(
    () => ({ frameRate: Number(rate), colors: Number(colours), dither: 1, loop: 0 }),
    [rate, colours],
  );

  const settings = useMemo(() => {
    if (!project || !src.caps || !src.source) return null;
    return {
      ...baseSettings(project, src.caps, `${baseName(src.source.file.name)}`),
      width: dims.w,
      height: dims.h,
      frameRate: gif.frameRate,
      includeAudio: false,
      burnCaptions: false,
      scaleKernel: "bicubic" as const,
    };
  }, [project, src.caps, src.source, dims.w, dims.h, gif.frameRate]);

  const frames = Math.max(1, Math.ceil(Math.max(0, range.b - range.a) * gif.frameRate));

  /* ---- the measured weight ---- */

  // Nothing is measured while a slider is moving: every reading is three real
  // frames through the real encoder.
  const settled = useSettled(
    `${range.a.toFixed(2)}|${range.b.toFixed(2)}|${width}|${rate}|${colours}|${sourceKey}`,
    350,
  );

  useEffect(() => {
    if (!project || !settings || !src.source || job.running) return;
    const controller = new AbortController();
    let live = true;
    const forKey = settled;
    const renderer = getRenderer();
    void weighGif(
      project,
      settings,
      { blobs: src.source.blobs, ...(renderer ? { renderer } : {}) },
      gif,
      controller.signal,
    )
      .then((w) => {
        if (live) setMeasured({ key: forKey, weight: w });
      })
      .catch(() => {
        if (live) setMeasured({ key: forKey, weight: null });
      });
    return () => {
      live = false;
      controller.abort();
    };
    // `settled` is the trigger; the rest are read at the moment it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, job.running, getRenderer]);

  const weight = measured?.weight ?? null;
  const weighing = !job.running && project !== null && measured?.key !== settled;

  /* ---- fit it under a number ---- */

  /**
   * One click to land under a budget.
   *
   * We already know what this GIF weighs, and GIF size is close to linear in
   * pixels × frames, so the factor we need is simply target/current. Frame
   * rate comes down first because losing frames hurts a GIF far less than
   * losing resolution, then width steps down the preset ladder.
   */
  const fitUnder = useCallback(
    (targetBytes: number) => {
      if (!weight || weight.bytes <= 0) return;
      let factor = targetBytes / weight.bytes;
      if (factor >= 1) return;

      let nextRate = Number(rate);
      for (const candidate of [12, 8]) {
        if (factor >= 1) break;
        if (candidate >= nextRate) continue;
        const gain = nextRate / candidate;
        nextRate = candidate;
        factor *= gain;
      }
      let nextWidth = Number(width);
      for (const candidate of [640, 480, 320, 240]) {
        if (factor >= 1) break;
        if (candidate >= nextWidth) continue;
        const gain = (nextWidth / candidate) ** 2;
        nextWidth = candidate;
        factor *= gain;
      }
      setRate(String(nextRate));
      setWidth(String(nextWidth));
      if (factor < 1) {
        // Nothing left to give but colours, and then length.
        setColours("64");
      }
    },
    [weight, rate, width],
  );

  /* ---- the run ---- */

  const make = useCallback(() => {
    if (!project || !settings || !src.source) return;
    const deps = { blobs: src.source.blobs };
    job.run((onProgress, signal) => exportGif(project, settings, deps, gif, onProgress, signal));
  }, [project, settings, src.source, gif, job]);

  // The finished GIF, shown as itself. Revoked when it is replaced.
  const gifUrl = useBlobUrl(job.result?.blob);

  const tooLong = frames > 600;

  return (
    <VideoToolPage
      title="Make a GIF from a video"
      lede="Drop a video, pick the few seconds you want, and get a looping GIF. The size it will come out at is measured and shown before you commit, because that is the only thing that ever goes wrong with a GIF."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop a video here to make a GIF" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="A GIF of any length, from a file of any size." />
          <Note>
            MP4, MOV, WebM and anything else this browser can play. The file is read straight
            off your disk — there is no upload, so a 2 GB source starts instantly.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5">
          <SourceCard
            facts={{
              name: src.source.file.name,
              size: src.source.file.size,
              width: src.source.asset.width,
              height: src.source.asset.height,
              duration: src.source.asset.duration,
              frameRate: src.source.asset.frameRate,
              hasAudio: src.source.asset.hasAudio,
              hasVideo: src.source.asset.hasVideo,
            }}
            onReset={() => {
              job.clear();
              src.reset();
            }}
          />

          {job.result && gifUrl ? (
            <Finish
              headline={`Done — ${job.result.width} × ${job.result.height}, ${formatBytes(job.result.blob.size)}, loops for ever, no watermark.`}
              fileName={job.result.fileName}
              detail="Nothing left this tab."
              onDownload={job.saveAgain}
              onAgain={() => job.clear()}
              againLabel="Make another from this video"
            >
              {/* The actual file, playing. Not a mock-up of it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={gifUrl}
                alt="The GIF that was just made"
                className="mx-auto block max-h-[42vh] w-auto max-w-full rounded-[12px] ring-1 ring-edge"
              />
            </Finish>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start">
            <div className="grid gap-5">
              <Panel title="The bit you want">
                <RangePreview
                  url={src.source.asset.url}
                  range={range}
                  scrub={scrub}
                  className="mb-4"
                />
                <TrimBar
                  duration={duration}
                  value={range}
                  onChange={setRange}
                  posterUrl={src.source.asset.url}
                  onScrub={setScrub}
                />
                <div className="mt-4">
                  <RangeFields duration={duration} value={range} onChange={setRange} />
                </div>
              </Panel>
            </div>

            <div className="grid gap-5">
              <Panel title="How it should look">
                <Row label="How wide">
                  <Chips
                    options={WIDTHS.map((w) => ({ id: w.id, label: w.label, title: w.hint }))}
                    value={width}
                    onChange={setWidth}
                  />
                </Row>
                <Row label="How smooth">
                  <Chips
                    options={RATES.map((r) => ({ id: r.id, label: r.label, title: r.hint }))}
                    value={rate}
                    onChange={setRate}
                  />
                </Row>
                <Row label="Colours">
                  <Chips
                    options={COLOURS.map((c) => ({ id: c.id, label: c.label, title: c.hint }))}
                    value={colours}
                    onChange={setColours}
                  />
                </Row>
                <Note>
                  {RATES.find((r) => r.id === rate)?.hint}{" "}
                  {COLOURS.find((c) => c.id === colours)?.hint}
                </Note>
              </Panel>

              <Panel title="What you will get">
                <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                  {weighing && !weight
                    ? "weighing…"
                    : weight
                      ? formatBytes(weight.bytes)
                      : "—"}
                </p>
                <p className="mt-1.5 text-[0.9375rem] text-dim">
                  {dims.w} × {dims.h} · {frames} frames · {timecode(Math.max(0, range.b - range.a))}
                </p>
                <div className="mt-3">
                  <Note>
                    {weight
                      ? `Measured by encoding three frames of your own clip, not guessed. The finished file lands within a few per cent of this.${weighing ? " Re-measuring…" : ""}`
                      : "Pick a range and this will measure itself."}
                  </Note>
                </div>

                <div className="mt-5">
                  <Row label="Make it fit">
                    <div className="flex flex-wrap gap-2">
                      {BUDGETS.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          disabled={!weight || weight.bytes <= b.bytes}
                          onClick={() => fitUnder(b.bytes)}
                          className="rounded-full bg-night px-3.5 py-1.5 text-[0.875rem] font-semibold text-dim ring-1 ring-edge transition-colors enabled:hover:text-bright disabled:cursor-not-allowed disabled:opacity-35"
                        >
                          Under {b.label}
                        </button>
                      ))}
                    </div>
                  </Row>
                  <Note>
                    These drop the frame rate first, then the width, until the measured size
                    fits. Greyed out means it already does.
                  </Note>
                </div>
              </Panel>

              {tooLong && (
                <Warn>
                  {frames} frames is a lot for a GIF — the format stores every frame almost
                  whole, so this will be slow to make and large to send. Most chats cap at
                  8 MB. Dragging the end handle in to about 10 seconds is usually the fix, and
                  if you need the whole thing,{" "}
                  <a href="/video/compress/" className="font-semibold text-bright underline">
                    compressing it to a size
                  </a>{" "}
                  keeps the sound and will be far smaller.
                </Warn>
              )}

              {job.error && (
                <Warn>
                  {job.error} A shorter range or a narrower width almost always gets through.
                </Warn>
              )}
            </div>
          </div>

          {job.running && job.progress ? (
            <JobProgress
              job={{
                progress: job.progress.progress,
                message: job.progress.message,
                eta: job.progress.eta,
              }}
              onCancel={job.cancel}
            />
          ) : (
            <ActionBar>
              <Button onClick={make} disabled={!project || projectDuration(project) <= 0}>
                Make the GIF
              </Button>
              <span className="text-[0.875rem] text-muted">
                {weight ? `about ${formatBytes(weight.bytes)}` : "no watermark, no sign-up"}
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/gif/" />
        </div>
      )}
    </VideoToolPage>
  );
}
