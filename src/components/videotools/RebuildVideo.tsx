"use client";

import { Fragment, useCallback, useMemo, useRef, useState } from "react";
import {
  Button,
  Chips,
  Note,
  Ok,
  Panel,
  Row,
  Slider,
  TextInput,
  Warn,
  download,
} from "../tools/ToolShell";
import { demuxMp4 } from "../../video/mp4/demux";
import { inspectFile, type VideoFileInfo } from "../../video/mp4/inspect";
import { remuxContainer } from "../../video/mp4/remux";
import { type RandomMeta, randomMeta } from "../../video/mp4/randomTags";
import type { Mp4Tags } from "../../video/mp4/tags";
import { exportProject } from "../../video/export";
import { updateClip } from "../../video/timeline";
import {
  projectDuration,
  uid,
  type ExportProgress,
  type Project,
  type ShapeOverlay,
} from "../../video/types";
import { formatBytes } from "../../video/quality";
import { baseSettings, formatSettings } from "./derive";
import { useExportJob } from "./useExportJob";
import { baseName, useVideoSource } from "./useVideoSource";
import {
  ActionBar,
  Finish,
  JobProgress,
  SourceCard,
  VideoDropZone,
  VideoToolPage,
  WhyLocal,
  timecode,
} from "./VideoToolShell";

/**
 * Swap the container, rewrite what the file says about itself, and optionally
 * crop it and mark its corners.
 *
 * Unlisted on purpose: not in the nav, not in the sitemap. This is a
 * workbench, not one of the tools the site is for.
 *
 * The page has two speeds, and which one it uses is decided by whether any
 * pixel changes.
 *
 * **Nothing touches the picture.** MP4 and MOV are the same box format under
 * two names, so the compressed samples are copied straight across. Nothing is
 * decoded, nothing is re-compressed, and the picture and sound that come out
 * are byte for byte the ones that went in. A file converts about as fast as
 * the disk can read it.
 *
 * **A crop or corner marks.** Now every frame has to be decoded, drawn and encoded
 * again, which costs minutes instead of seconds and spends a generation of
 * quality. The page says so before you commit to it rather than after.
 *
 * The metadata half is the reason this earns its place. A phone writes more
 * into `udta` than anyone expects: the camera, the app, a timestamp accurate
 * to the second, and — on iOS and Android both — a `©xyz` atom holding the
 * coordinates the video was shot at. No player shows any of it.
 *
 * So the page measures instead of asserting. The same reader runs on the file
 * that came in and on the file that went out, and what you see at the end is
 * the second reading, not a claim about what the writer meant to do.
 */

type Facts = {
  width: number;
  height: number;
  duration: number;
  frameRate: number;
  hasAudio: boolean;
  hasVideo: boolean;
};

type Loaded = { file: File; info: VideoFileInfo; facts: Facts };
type Result = { blob: Blob; name: string; after: VideoFileInfo; reEncoded: boolean };

const META_MODES = [
  { id: "strip", label: "Remove everything" },
  { id: "random", label: "Invent everything" },
  { id: "keep", label: "Keep what is there" },
  { id: "custom", label: "Write my own" },
] as const;

type MetaMode = (typeof META_MODES)[number]["id"];

/** How far the corner brackets sit in from the frame edge, as a fraction. */
const CORNER_INSET = 0.028;

/** A metadata reading, with location called out rather than listed like the rest. */
function TagList({ info }: { info: VideoFileInfo }) {
  const rows: Array<[string, string]> = [];
  const t = info.tags;
  if (t.title) rows.push(["Title", t.title]);
  if (t.artist) rows.push(["Author", t.artist]);
  if (t.album) rows.push(["Album", t.album]);
  if (t.comment) rows.push(["Comment", t.comment]);
  if (t.date) rows.push(["Date", t.date]);
  if (t.genre) rows.push(["Genre", t.genre]);
  if (t.encoder) rows.push(["Made with", t.encoder]);
  if (t.copyright) rows.push(["Copyright", t.copyright]);
  if (info.creationTime) rows.push(["Created", info.creationTime.toLocaleString()]);

  if (info.clean) return <Ok>Nothing. This file carries no metadata at all.</Ok>;

  return (
    <div className="space-y-3">
      {info.location && (
        <Warn>
          This file records where it was shot — <strong>{info.location}</strong>. That is a
          location accurate to about a metre, and no player will ever show it to you.
        </Warn>
      )}
      {rows.length > 0 && (
        <dl className="divide-y divide-edge rounded-[12px] bg-night ring-1 ring-edge">
          {rows.map(([k, v]) => (
            <div key={k} className="flex gap-4 px-4 py-2.5">
              <dt className="w-28 shrink-0 text-[0.875rem] text-muted">{k}</dt>
              <dd className="min-w-0 break-words text-[0.875rem] text-bright">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {info.extra.length > 0 && (
        <Note>
          Plus {info.extra.length} other {info.extra.length === 1 ? "atom" : "atoms"} this reader
          does not name ({info.extra.join(", ")}). They travel with the file too.
        </Note>
      )}
    </div>
  );
}

export default function RebuildVideo() {
  const src = useVideoSource({ needsPicture: false });
  const job = useExportJob();

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [copyProgress, setCopyProgress] = useState(0);
  const copyAbort = useRef<AbortController | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const [target, setTarget] = useState<"mp4" | "mov">("mp4");
  const [metaMode, setMetaMode] = useState<MetaMode>("strip");
  const [custom, setCustom] = useState<Mp4Tags>({});
  const [stampDate, setStampDate] = useState("");
  /**
   * The invented identity, drawn once and shown before it is written.
   *
   * Held in state rather than generated at export time so that what the panel
   * displays is what lands in the file. A tool that writes something other
   * than what it just showed you is not one you can check.
   */
  const [rolled, setRolled] = useState<RandomMeta>(() => randomMeta());
  const reroll = useCallback(() => setRolled(randomMeta()), []);

  const [cropPct, setCropPct] = useState(0);
  const [cornersOn, setCornersOn] = useState(false);
  const [cornerArm, setCornerArm] = useState(0.04);
  const [cornerOpacity, setCornerOpacity] = useState(0.8);

  // Any pixel change means the fast path is off the table.
  const reEncode = cropPct > 0 || cornersOn;

  const reset = useCallback(() => {
    setLoaded(null);
    setResult(null);
    setError(null);
    setCropPct(0);
    setCornersOn(false);
    job.clear();
    src.reset();
  }, [job, src]);

  const open = useCallback(async (file: File) => {
    setOpening(true);
    setError(null);
    setResult(null);
    try {
      const [info, parsed] = await Promise.all([inspectFile(file), demuxMp4(file)]);
      const video = parsed.tracks.find((t) => t.kind === "video" && t.samples.length > 0);
      const audio = parsed.tracks.find((t) => t.kind === "audio" && t.samples.length > 0);
      setLoaded({
        file,
        info,
        facts: {
          width: video?.width ?? 0,
          height: video?.height ?? 0,
          duration: parsed.duration,
          frameRate: video?.frameRate ?? 0,
          hasAudio: !!audio,
          hasVideo: !!video,
        },
      });
      // Default to the other container, which is the whole point of the page.
      setTarget(info.flavour === "mov" ? "mp4" : "mov");
      // A fresh identity per file, so rebuilding several in a row does not
      // stamp the same invented author on all of them.
      setRolled(randomMeta());
    } catch (e) {
      setError(
        e instanceof Error && e.message
          ? `That file could not be read as MP4 or MOV. ${e.message}`
          : "That file could not be read as MP4 or MOV.",
      );
      setLoaded(null);
    } finally {
      setOpening(false);
    }
  }, []);

  /**
   * Import the file into a project, which only the render path needs.
   *
   * Called from the two controls that turn that path on, rather than from an
   * effect watching them. An effect would run on every render — the hook
   * hands back a fresh object each time — and `loading` does not flip until
   * the state update lands, so there is a window where the same file gets
   * imported twice and the second import races the first.
   */
  const ensureProject = useCallback(() => {
    if (loaded && !src.source && !src.loading) src.open(loaded.file);
  }, [loaded, src]);

  const tags = useMemo<Mp4Tags | undefined>(
    () =>
      metaMode === "custom"
        ? custom
        : metaMode === "keep"
          ? loaded?.info.tags
          : metaMode === "random"
            ? rolled.tags
            : undefined,
    [metaMode, custom, loaded, rolled],
  );
  const creationTime = useMemo(
    () =>
      metaMode === "random"
        ? rolled.creationTime
        : metaMode === "custom" && stampDate
          ? new Date(`${stampDate}T12:00:00`)
          : null,
    [metaMode, stampDate, rolled],
  );

  /** The source project with the crop and the corner marks applied. */
  const prepared = useMemo<Project | null>(() => {
    if (!src.source) return null;
    let p = src.source.project;
    const clip = p.clips[0];
    if (cropPct > 0 && clip) {
      // Centred: half the percentage comes off each side.
      const inset = cropPct / 200;
      p = updateClip(p, clip.id, {
        crop: { x: inset, y: inset, w: 1 - inset * 2, h: 1 - inset * 2 },
      });
    }
    const span = Math.max(0.1, projectDuration(p));
    if (cornersOn) {
      // One overlay, not eight rectangles: the brackets are a single path in
      // `drawShapeOverlay`, so every arm gets the same cap and they cannot
      // drift out of line with each other.
      const marks: ShapeOverlay = {
        id: uid("ov"),
        name: "Corner marks",
        hidden: false,
        locked: false,
        start: 0,
        end: span,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        opacity: cornerOpacity,
        animateIn: "none",
        animateOut: "none",
        animateDuration: 0,
        kind: "shape",
        shape: "corners",
        w: 1 - CORNER_INSET * 2,
        h: 1 - CORNER_INSET * 2,
        fill: null,
        stroke: "rgb(255,255,255)",
        strokeWidth: 0.0045,
        radius: 0,
        armLength: cornerArm,
      };
      p = { ...p, overlays: [...p.overlays, marks] };
    }
    return p;
  }, [src.source, cropPct, cornersOn, cornerArm, cornerOpacity]);

  /** Read back what we actually wrote, rather than trusting that we wrote it. */
  const finishWith = useCallback(async (blob: Blob, name: string, reEncoded: boolean) => {
    const after = await inspectFile(blob);
    setResult({ blob, name, after, reEncoded });
    download(blob, name);
  }, []);

  const runCopy = useCallback(async () => {
    if (!loaded) return;
    // Measured at roughly 100 MB a second, so a phone-sized clip is instant
    // and a long 4K one is not: worth a bar and a way out of it.
    const ac = new AbortController();
    copyAbort.current = ac;
    setWorking(true);
    setCopyProgress(0);
    setError(null);
    try {
      const out = await remuxContainer(loaded.file, {
        brand: target,
        tags,
        creationTime,
        signal: ac.signal,
        onProgress: setCopyProgress,
      });
      await finishWith(out.blob, `${baseName(loaded.file.name)}.${target}`, false);
    } catch (e) {
      // A cancel is not a failure and should not paint a red box.
      if (ac.signal.aborted) setError(null);
      else setError(e instanceof Error ? e.message : "Something went wrong writing the file.");
    } finally {
      if (copyAbort.current === ac) copyAbort.current = null;
      setWorking(false);
    }
  }, [loaded, target, tags, creationTime, finishWith]);

  const cancelCopy = useCallback(() => copyAbort.current?.abort(), []);

  const runRender = useCallback(() => {
    if (!loaded || !prepared || !src.source || !src.caps) return;
    setError(null);
    const source = src.source;
    const caps = src.caps;
    const name = baseName(loaded.file.name);
    job.run(async (onProgress, signal) => {
      const base = baseSettings(prepared, caps, name);
      const settings = formatSettings(base, caps, "mp4", source.asset.hasAudio);
      // Held in an object so the closure assignment survives narrowing.
      const seen: { last: ExportProgress | null } = { last: null };
      const exported = await exportProject(
        prepared,
        settings,
        { blobs: source.blobs },
        (p) => {
          seen.last = p;
          onProgress(p);
        },
        signal,
      );
      // The encoder only writes MP4, and it writes no tags. A second pass puts
      // the file in the container that was asked for and stamps the metadata
      // — and because that pass copies samples rather than re-encoding them,
      // it costs a read and a write, not another generation of quality.
      // A failed export resolves rather than throwing: it comes back with
      // stage "failed" and an empty blob. `useExportJob` knows to report that
      // as an error, but only if we hand it straight back — setting our own
      // result first would paint "Done — 0 B" over a job that never ran. That
      // is exactly what happens on a machine with no WebGL2 context.
      if (exported.stage === "failed" || exported.blob.size === 0) return exported;

      const needsPass = target === "mov" || tags !== undefined || creationTime !== null;
      let blob = exported.blob;
      let fileName = exported.fileName;
      if (needsPass) {
        if (seen.last) {
          onProgress({ ...seen.last, progress: 0.99, message: "Writing the container" });
        }
        const out = await remuxContainer(exported.blob, {
          brand: target,
          tags,
          creationTime,
          signal,
        });
        blob = out.blob;
        fileName = `${name}.${target}`;
      }
      // Read back what we wrote, for the panel below. The job saves the file
      // itself, so nothing is downloaded here.
      setResult({ blob, name: fileName, after: await inspectFile(blob), reEncoded: true });
      return { ...exported, blob, fileName };
    });
  }, [loaded, prepared, src.source, src.caps, job, target, tags, creationTime]);

  // A remux carries one video and one audio track. Anything else in the file
  // — a second audio language, subtitles, the timed-metadata track a phone
  // writes — is dropped, and dropping it quietly is the kind of thing someone
  // only discovers once the original is gone.
  const carried = loaded ? (loaded.facts.hasVideo ? 1 : 0) + (loaded.facts.hasAudio ? 1 : 0) : 0;
  const dropped = loaded ? Math.max(0, loaded.info.trackCount - carried) : 0;

  const from = loaded?.info.flavour.toUpperCase() ?? "";
  const to = target.toUpperCase();
  const preparing = reEncode && (src.loading || (!src.source && !src.error));
  const busy = working || job.running;

  return (
    <VideoToolPage
      title="Rebuild a video"
      lede="Swap between MP4 and MOV without re-encoding, and decide what the file says about itself. Leave the picture alone and it comes out bit-identical — only the container and the metadata change."
    >
      <div className="space-y-6">
        {!loaded && (
          <>
            <VideoDropZone
              onFile={open}
              busy={opening}
              label="Drop an MP4 or MOV here"
              hint="nothing is uploaded — it is read on this machine"
            />
            {error && <Warn>{error}</Warn>}
            <WhyLocal />
          </>
        )}

        {loaded && (
          <>
            <SourceCard
              facts={{
                name: loaded.file.name,
                size: loaded.file.size,
                width: loaded.facts.width,
                height: loaded.facts.height,
                duration: loaded.facts.duration,
                frameRate: loaded.facts.frameRate,
                hasAudio: loaded.facts.hasAudio,
                hasVideo: loaded.facts.hasVideo,
              }}
              onReset={reset}
            >
              <Note>
                Read as {from}
                {loaded.info.majorBrand ? ` (${loaded.info.majorBrand.trim()})` : ""} ·{" "}
                {timecode(loaded.facts.duration)}
              </Note>
            </SourceCard>

            {dropped > 0 && (
              <Warn>
                This file holds {loaded.info.trackCount} tracks and only {carried} will be
                carried across — one video and one sound. The{" "}
                {dropped === 1 ? "other one" : `other ${dropped}`} will not be in the output.
                That is usually a second audio language, subtitles, or the metadata track a
                phone records alongside the picture.
              </Warn>
            )}

            <Panel title="What this file says about you">
              <TagList info={loaded.info} />
            </Panel>

            <Panel title="Container">
              <Row label="Write it as">
                <Chips
                  options={[
                    { id: "mp4" as const, label: "MP4" },
                    { id: "mov" as const, label: "MOV (QuickTime)" },
                  ]}
                  value={target}
                  onChange={setTarget}
                />
              </Row>
              <Note>
                {target === loaded.info.flavour
                  ? `This file is already ${to}. Writing it again is still useful if you are changing the metadata.`
                  : `${from} and ${to} are the same format under two names, so this is a copy, not a conversion.`}
              </Note>
            </Panel>

            <Panel title="Metadata">
              <Row label="What to write">
                <Chips options={META_MODES} value={metaMode} onChange={setMetaMode} />
              </Row>
              {metaMode === "strip" && (
                <Note>
                  The output gets no title, no author, no dates, no location — no metadata box at
                  all.
                </Note>
              )}
              {metaMode === "random" && (
                <div className="mt-4 space-y-4">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    {(
                      [
                        ["Title", rolled.tags.title],
                        ["Author", rolled.tags.artist],
                        ["Album", rolled.tags.album],
                        ["Comment", rolled.tags.comment],
                        ["Date", rolled.tags.date],
                        ["Genre", rolled.tags.genre],
                        ["Made with", rolled.tags.encoder],
                        ["Copyright", rolled.tags.copyright],
                        ["Created", rolled.creationTime.toLocaleString()],
                      ] as Array<[string, string | undefined]>
                    )
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <Fragment key={k}>
                          <dt className="text-neutral-500">{k}</dt>
                          <dd className="font-mono text-xs break-all">{v}</dd>
                        </Fragment>
                      ))}
                  </dl>
                  <Button onClick={reroll} tone="quiet">
                    Roll again
                  </Button>
                  <Note>
                    Drawn fresh for every file, and written exactly as shown. The old tags are
                    gone either way — this differs from removing them only in that the output
                    carries a story instead of a blank.
                  </Note>
                  <Warn>
                    Invented tags are not anonymity. A file with none looks like every other
                    stripped file; a file with these looks like itself and nothing else. If the
                    aim is to give away less, <strong>Remove everything</strong> is the stronger
                    choice.
                  </Warn>
                </div>
              )}
              {metaMode === "keep" && (
                <Note>
                  Everything named above is carried across. Anything this reader could not name is
                  not, so &ldquo;keep&rdquo; is still a narrowing.
                </Note>
              )}
              {metaMode === "custom" && (
                <div className="mt-4 space-y-4">
                  <Row label="Title">
                    <TextInput
                      value={custom.title ?? ""}
                      placeholder="leave blank to write nothing"
                      onChange={(e) => setCustom((c) => ({ ...c, title: e.target.value }))}
                    />
                  </Row>
                  <Row label="Author">
                    <TextInput
                      value={custom.artist ?? ""}
                      placeholder="leave blank to write nothing"
                      onChange={(e) => setCustom((c) => ({ ...c, artist: e.target.value }))}
                    />
                  </Row>
                  <Row label="Copyright">
                    <TextInput
                      value={custom.copyright ?? ""}
                      placeholder="leave blank to write nothing"
                      onChange={(e) => setCustom((c) => ({ ...c, copyright: e.target.value }))}
                    />
                  </Row>
                  <Row label="Comment">
                    <TextInput
                      value={custom.comment ?? ""}
                      placeholder="leave blank to write nothing"
                      onChange={(e) => setCustom((c) => ({ ...c, comment: e.target.value }))}
                    />
                  </Row>
                  <Row label="Creation date">
                    <TextInput
                      type="date"
                      value={stampDate}
                      onChange={(e) => setStampDate(e.target.value)}
                    />
                  </Row>
                  <Note>
                    A blank field writes nothing at all, which is not the same as writing an empty
                    value. Leave the date blank and the headers carry zero.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="Picture">
              <Row label={`Crop ${cropPct > 0 ? `${cropPct}%` : "off"}`}>
                <Slider
                  value={cropPct}
                  min={0}
                  max={10}
                  step={1}
                  onChange={(v) => {
                    setCropPct(v);
                    if (v > 0) ensureProject();
                  }}
                />
              </Row>
              <Row label="Corner marks">
                <Chips
                  options={[
                    { id: "off" as const, label: "None" },
                    { id: "on" as const, label: "Four corners" },
                  ]}
                  value={cornersOn ? "on" : "off"}
                  onChange={(v) => {
                    setCornersOn(v === "on");
                    if (v === "on") ensureProject();
                  }}
                />
              </Row>
              {cornersOn && (
                <div className="mt-4 space-y-4">
                  <Row label={`Arm length ${(cornerArm * 100).toFixed(1)}% of frame height`}>
                    <Slider
                      value={cornerArm}
                      min={0.015}
                      max={0.12}
                      step={0.005}
                      onChange={setCornerArm}
                    />
                  </Row>
                  <Row label={`Opacity ${Math.round(cornerOpacity * 100)}%`}>
                    <Slider
                      value={cornerOpacity}
                      min={0.1}
                      max={1}
                      step={0.05}
                      onChange={setCornerOpacity}
                    />
                  </Row>
                  <Note>
                    Four right-angled brackets, one at each corner, with nothing along the edges
                    between them. They sit {(CORNER_INSET * 100).toFixed(1)}% in from the frame
                    edge.
                  </Note>
                </div>
              )}
              {reEncode ? (
                <Warn>
                  Changing the picture means every frame has to be decoded, drawn and encoded
                  again. That costs minutes rather than seconds and spends a generation of
                  quality — the output will not be identical to the input any more.
                </Warn>
              ) : (
                <Note>
                  Both off, so nothing touches the picture and the copy stays bit-identical.
                </Note>
              )}
            </Panel>

            {error && <Warn>{error}</Warn>}
            {src.error && reEncode && <Warn>{src.error}</Warn>}

            {result ? (
              <Finish
                headline={
                  result.reEncoded
                    ? `Done — ${to}, ${formatBytes(result.blob.size)}, re-encoded.`
                    : `Done — ${to}, ${formatBytes(result.blob.size)}, nothing re-encoded.`
                }
                fileName={result.name}
                detail={
                  result.reEncoded
                    ? "The picture was redrawn, so this is a new encode."
                    : "The picture and sound are the same bytes that went in."
                }
                onAgain={reset}
                againLabel="Rebuild another"
                onDownload={() => download(result.blob, result.name)}
              >
                <div className="space-y-3">
                  <p className="text-[0.875rem] font-semibold text-bright">
                    What the finished file says, read back off the output:
                  </p>
                  <TagList info={result.after} />
                </div>
              </Finish>
            ) : working ? (
              <JobProgress
                job={{
                  progress: copyProgress,
                  message: "Copying the media across, nothing re-encoded",
                  eta: null,
                }}
                onCancel={cancelCopy}
              />
            ) : job.running && job.progress ? (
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
                <Button
                  onClick={reEncode ? runRender : runCopy}
                  disabled={busy || (reEncode && !prepared)}
                >
                  {busy ? "Working…" : preparing ? "Opening…" : `Write ${to}`}
                </Button>
                {!busy && (
                  <Note>
                    {metaMode === "strip"
                      ? "Metadata removed"
                      : metaMode === "keep"
                        ? "Metadata kept"
                        : metaMode === "random"
                          ? "Metadata invented"
                          : "Metadata replaced"}{" "}
                    · {reEncode ? "re-encode" : "no re-encode"}
                  </Note>
                )}
              </ActionBar>
            )}
          </>
        )}
      </div>
    </VideoToolPage>
  );
}
