"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Button,
  Chips,
  Note,
  Ok,
  Panel,
  Row,
  TextInput,
  Warn,
} from "../tools/ToolShell";
import { exportProject } from "../../video/export";
import { estimateTime, formatBytes, formatDuration } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { correctedPlan, planForBytes, type SizePlan } from "./derive";

/**
 * What actually happened to the size, in the user's terms.
 *
 * Reporting a growth as "0% smaller" is how a tool loses someone's trust in
 * one step: they came to make a file smaller, got a bigger one, and were told
 * it worked. Say the true thing in both directions.
 */
function shrinkLine(before: number, after: number): string {
  const tail = " Nothing left this tab.";
  if (after <= before) {
    const pct = Math.round((1 - after / Math.max(1, before)) * 100);
    if (pct <= 0) return `About the same size as what you started with.${tail}`;
    return `${pct}% smaller than what you started with.${tail}`;
  }
  const pct = Math.round((after / Math.max(1, before) - 1) * 100);
  return `${pct}% larger than what you started with — your original was already more efficient than this, so keep it.${tail}`;
}
import { useExportJob } from "./useExportJob";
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
} from "./VideoToolShell";

/**
 * "Get this under 25 MB."
 *
 * The second-biggest intent in the category and the one where the vocabulary
 * matters most: 90,500 people a month search for a video compressor and not
 * one of them wants a bitrate field. They have been handed a number by a form
 * — 25 MB for email, 10 MB for Discord, 16 MB for WhatsApp — and they want a
 * file under it.
 *
 * So the question is the destination, the answer is a predicted size in
 * megabytes, and everything in between (bits per pixel, which resolution rung
 * to drop to, whether the soundtrack still fits) is arithmetic the machine
 * does in `planForBytes`. The one honest extra: browser encoders treat a
 * bitrate as a suggestion, so when a run lands over the line the page says so
 * and offers a corrected second pass rather than pretending.
 */

const DESTINATIONS = [
  { id: "discord", label: "Discord (10 MB)", bytes: 10 * 1024 * 1024 },
  { id: "whatsapp", label: "WhatsApp (16 MB)", bytes: 16 * 1024 * 1024 },
  { id: "email", label: "Email (25 MB)", bytes: 25 * 1024 * 1024 },
  { id: "nitro", label: "Discord Nitro (500 MB)", bytes: 500 * 1024 * 1024 },
  { id: "slack", label: "Slack (1 GB)", bytes: 1024 * 1024 * 1024 },
  { id: "custom", label: "A number I was given", bytes: 0 },
] as const;

type DestId = (typeof DESTINATIONS)[number]["id"];

/** "25", "25mb", "25 MB", "900kb" → bytes. */
function parseMegabytes(text: string): number | null {
  const m = text.trim().toLowerCase().match(/^([\d.]+)\s*(gb|mb|kb|g|m|k)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2] ?? "mb";
  const mult = unit.startsWith("g") ? 1024 ** 3 : unit.startsWith("k") ? 1024 : 1024 ** 2;
  return Math.round(n * mult);
}

export default function CompressVideo() {
  const src = useVideoSource({ needsPicture: false });
  const job = useExportJob();

  const [dest, setDest] = useState<DestId>("email");
  const [customText, setCustom] = useState("25 MB");
  const [keepAudio, setKeepAudio] = useState(true);
  /** Set when a run came out over the line and the user asked for a retry. */
  const [override, setOverride] = useState<SizePlan | null>(null);

  const target = useMemo(() => {
    if (dest !== "custom") return DESTINATIONS.find((d) => d.id === dest)?.bytes ?? 0;
    return parseMegabytes(customText) ?? 0;
  }, [dest, customText]);

  const duration = src.source ? projectDuration(src.source.project) : 0;

  const plan = useMemo(() => {
    if (!src.source || !src.caps || target <= 0) return null;
    // "Make it under 25 MB" must never hand back something larger than what
    // was dropped in. Spending the whole 25 MB on a 3 MB file is what the
    // budget maths does if you let it, and the result is a five-times-bigger
    // file reported as a success.
    const budget = Math.min(target, src.source.file.size);
    return planForBytes(src.source.project, src.caps, budget, {
      name: `${baseName(src.source.file.name)}-small`,
      keepAudio,
    });
  }, [src.source, src.caps, target, keepAudio]);

  const active = override ?? plan;

  const eta = useMemo(() => {
    if (!active || !src.source || !src.caps) return null;
    return estimateTime(active.settings, src.source.project, src.caps);
  }, [active, src.source, src.caps]);

  const run = useCallback(() => {
    if (!active || !src.source) return;
    const deps = { blobs: src.source.blobs };
    const project = src.source.project;
    const settings = active.settings;
    job.run((onProgress, signal) => exportProject(project, settings, deps, onProgress, signal));
  }, [active, src.source, job]);

  const squeeze = useCallback(() => {
    if (!active || !job.result) return;
    setOverride(correctedPlan(active, job.result.blob.size, target, duration));
    job.clear();
  }, [active, job, target, duration]);

  const alreadySmaller = src.source !== null && target > 0 && src.source.file.size <= target;
  const overshot = job.result !== null && target > 0 && job.result.blob.size > target;

  return (
    <VideoToolPage
      title="Compress a video to a size"
      lede="Name the limit you were given — 10 MB for Discord, 25 MB for email, 16 MB for WhatsApp — and get a file under it. You are never asked for a bitrate; the predicted size is shown before anything starts."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop the video that is too big" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="No upload means the 2 GB file you are trying to shrink starts shrinking immediately." />
          <Note>
            This is the tool where staying on your own machine is a plain practical win: a
            500 MB upload to a compression site costs you the upload before any compressing
            starts, and then the download again afterwards.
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
              setOverride(null);
              src.reset();
            }}
          />

          {job.result && !overshot && (
            <Finish
              headline={`Done — ${job.result.width} × ${job.result.height}, ${formatBytes(job.result.blob.size)}, under your ${formatBytes(target)}, no watermark.`}
              fileName={job.result.fileName}
              detail={shrinkLine(src.source.file.size, job.result.blob.size)}
              onDownload={job.saveAgain}
              onAgain={() => {
                job.clear();
                setOverride(null);
              }}
              againLabel="Try a different size"
            />
          )}

          {job.result && overshot && (
            <Warn>
              That came out at {formatBytes(job.result.blob.size)} — {formatBytes(job.result.blob.size - target)}{" "}
              over the {formatBytes(target)} you asked for. Browser encoders treat a bitrate as
              a suggestion rather than a cap, and this clip gave it more motion than it
              expected.{active?.impossible ? (
                <span className="mt-2 block">
                  This is as small as {timecode(duration)} of video goes here — the encoder will
                  not drop below its own floor, so another pass hands back the very same file.
                  Trimming it shorter on the{" "}
                  <a href="/video/trim/" className="font-semibold text-bright underline">
                    trim page
                  </a>{" "}
                  is what actually gets it under {formatBytes(target)}.
                </span>
              ) : (
                <>
                  {" "}The file is already in your downloads if it is close enough; otherwise one
                  more pass with the rate corrected by exactly that much will land under it.
                  <span className="mt-3 block">
                    <Button onClick={squeeze}>Squeeze it under {formatBytes(target)}</Button>
                  </span>
                </>
              )}
            </Warn>
          )}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
            <Panel title="How small does it need to be?">
              <Row label="Where is it going">
                <Chips
                  options={DESTINATIONS.map((d) => ({ id: d.id, label: d.label }))}
                  value={dest}
                  onChange={(id) => {
                    setDest(id);
                    setOverride(null);
                  }}
                />
              </Row>
              {dest === "custom" && (
                <Row label="The number">
                  <TextInput
                    value={customText}
                    inputMode="decimal"
                    placeholder="25 MB"
                    aria-label="Target size"
                    onChange={(e) => {
                      setCustom(e.target.value);
                      setOverride(null);
                    }}
                  />
                </Row>
              )}
              {dest === "custom" && target <= 0 && (
                <Warn>
                  &ldquo;{customText}&rdquo; is not a size we can read. Try a number with a
                  unit — 25 MB, 900 KB, 1.5 GB. A bare number is read as megabytes.
                </Warn>
              )}

              <div className="mt-4">
                <Row label="The sound">
                  <Chips
                    options={[
                      { id: "keep", label: "Keep it" },
                      { id: "drop", label: "Drop it (smaller)" },
                    ]}
                    value={keepAudio ? "keep" : "drop"}
                    onChange={(v) => {
                      setKeepAudio(v === "keep");
                      setOverride(null);
                    }}
                  />
                </Row>
                {!src.source.asset.hasAudio && (
                  <Note>This file has no sound in it anyway, so this changes nothing.</Note>
                )}
              </div>

              {alreadySmaller && (
                <div className="mt-4">
                  <Note>
                    This file is already {formatBytes(src.source.file.size)}, under that limit —
                    so you are done, and the honest advice is to keep the one you have. Running
                    it anyway re-encodes from an already-compressed source, which loses a little
                    quality; this page will aim at the size you came in with rather than at{" "}
                    {formatBytes(target)}, so it will not hand you back something bigger.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="What you will get">
              {active ? (
                <>
                  <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                    {formatBytes(active.predicted)}
                  </p>
                  <p className="mt-1.5 text-[0.9375rem] text-dim">
                    {formatBytes(src.source.file.size)} → about {formatBytes(active.predicted)} ·{" "}
                    {active.settings.width} × {active.settings.height} · {timecode(duration)}
                  </p>
                  <div className="mt-3">
                    {active.resized ? (
                      <Note>
                        To hit {formatBytes(target)} this drops to {active.settings.width} ×{" "}
                        {active.settings.height}. Below about {formatBytes(target)} there are
                        not enough bits to keep {src.source.asset.width} ×{" "}
                        {src.source.asset.height} from going blocky, and a smaller sharp
                        picture beats a big mushy one on a phone screen.
                      </Note>
                    ) : (
                      <Ok>
                        Same {active.settings.width} × {active.settings.height} as your
                        original. It should look much the same.
                      </Ok>
                    )}
                  </div>
                  {active.droppedAudio && (
                    <div className="mt-3">
                      <Warn>
                        There is no room for the sound inside {formatBytes(target)} at this
                        length, so this export will be silent. Raising the limit, or trimming
                        the clip shorter first, is the way to keep it.
                      </Warn>
                    </div>
                  )}
                  {active.impossible && (
                    <div className="mt-3">
                      <Warn>
                        {formatBytes(target)} for {timecode(duration)} of video is beyond what
                        any encoder can make watchable — that is roughly{" "}
                        {Math.round(target / Math.max(1, duration) / 1024)} KB a second. You
                        will get a file, and it will look like a mosaic. Trimming it shorter
                        on the{" "}
                        <a href="/video/trim/" className="font-semibold text-bright underline">
                          trim page
                        </a>{" "}
                        is the only real fix.
                      </Warn>
                    </div>
                  )}
                  <div className="mt-3">
                    <Note>
                      {eta !== null ? `Takes ${formatDuration(eta)} on a machine like this one. ` : ""}
                      The prediction is the encoder&apos;s own rate budget, so it is usually
                      within a few per cent — and if it misses high, the page will say so and
                      offer a corrected pass.
                    </Note>
                  </div>
                </>
              ) : (
                <Note>Pick a limit and the predicted size appears here.</Note>
              )}

              {job.error && (
                <div className="mt-4">
                  <Warn>{job.error}</Warn>
                </div>
              )}
            </Panel>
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
              <Button onClick={run} disabled={!active}>
                {override ? "Run the corrected pass" : "Compress it"}
              </Button>
              <span className="text-[0.875rem] text-muted">
                {active ? `about ${formatBytes(active.predicted)}` : "pick a limit first"}
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/compress/" />
        </div>
      )}
    </VideoToolPage>
  );
}
