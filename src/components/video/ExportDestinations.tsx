"use client";

/**
 * The first screen of the export dialog: *where is this going?*
 *
 * Everything the old dialog asked for first — quality, resolution, bitrate —
 * is derived from the answer and printed on the card, so nothing is hidden
 * and nothing has to be guessed at. The arithmetic lives in
 * `destinations.ts`, including the note on whose numbers are whose.
 *
 * The card you pick is the card you get: the line on it is computed from the
 * exact `ExportSettings` that clicking it installs, so there is no second
 * model to drift out of step with the encoder.
 */

import { formatBytes } from "@/editor/encode";
import type { Capabilities, ExportSettings, Project } from "@/video/types";
import { Chip, Hint } from "../editor/ui";
import { Group } from "./ui.video";
import EnhancePreview from "./EnhancePreview";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import {
  DESTINATIONS,
  MESSAGE_TARGET_BYTES,
  SYMPTOMS,
  factsFor,
  factsLine,
  settingsForDestination,
  symptomOf,
  type DestinationId,
} from "./destinations";

export default function ExportDestinations({
  api,
  project,
  duration,
  settings,
  setSettings,
  destination,
  onPick,
  onOther,
}: {
  api: EditorApi;
  project: Project;
  duration: number;
  settings: ExportSettings;
  setSettings: (fn: (s: ExportSettings) => ExportSettings) => void;
  destination: DestinationId;
  onPick: (id: DestinationId) => void;
  /** Switches the dialog to the audio / frame / GIF screen. */
  onOther: () => void;
}) {
  const caps: Capabilities | null = api.caps;
  const symptom = symptomOf(settings.enhance);

  return (
    <>
      <Group title="Where is this going?">
        <div className="grid gap-2">
          {DESTINATIONS.map((d) => {
            const chosen = destination === d.id;
            if (d.id === "other") {
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={onOther}
                  className="flex items-center justify-between gap-3 rounded-[11px] border border-shell-line bg-shell-3 p-3 text-left transition-colors hover:border-green-on-shell/60"
                >
                  <span>
                    <span className="block text-[0.9375rem] font-semibold text-shell-ink">
                      {d.label}
                    </span>
                    <span className="mt-0.5 block text-[0.8125rem] leading-[1.45] text-shell-text">
                      {d.hint}
                    </span>
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-shell-text">
                    ›
                  </span>
                </button>
              );
            }

            // Built from the same function that will be installed on click,
            // so the promise on the card and the settings that keep it are
            // one object, not two guesses.
            const would = settingsForDestination(d.id, settings, project, caps, duration);
            const facts = factsFor(would, project, caps, duration, d.id);
            const tooBig = d.id === "message" && facts.bytes > MESSAGE_TARGET_BYTES * 1.05;
            // On a browser with no H.264 encoder — Firefox on most platforms —
            // every one of these cards quietly produces a WebM. The card named
            // a service that does not accept WebM and said nothing about it,
            // so the first the user heard was the upload being refused.
            const notMp4 = would.container !== "mp4";

            return (
              <button
                key={d.id}
                type="button"
                aria-pressed={chosen}
                onClick={() => onPick(d.id)}
                className={`flex items-start justify-between gap-3 rounded-[11px] border p-3 text-left transition-colors ${
                  chosen
                    ? "border-green-on-shell bg-green-on-shell/10"
                    : "border-shell-line bg-shell-3 hover:border-green-on-shell/60"
                }`}
              >
                <span className="min-w-0">
                  <span className="block text-[0.9375rem] font-semibold text-shell-ink">
                    {d.label}
                  </span>
                  <span className="mt-0.5 block text-[0.8125rem] leading-[1.45] text-shell-text">
                    {d.hint}
                  </span>
                  <span className="mt-1.5 block font-mono text-[0.75rem] text-green-on-shell">
                    {factsLine(facts, formatBytes)}
                  </span>
                  {notMp4 && (
                    <span className="mt-1 block text-[0.75rem] leading-[1.4] text-coral">
                      This browser cannot make an MP4, so this will be a .webm file.{" "}
                      {d.id === "social" || d.id === "youtube"
                        ? "Most upload forms refuse WebM — Chrome, Edge or Safari will give you an MP4."
                        : "Open this page in Chrome, Edge or Safari to get an MP4."}
                    </span>
                  )}
                  {tooBig && (
                    // The one card that makes a promise about a *limit* has
                    // to say when it cannot keep it, rather than producing a
                    // file the user discovers is refused at the other end.
                    <span className="mt-1 block text-[0.75rem] leading-[1.4] text-coral">
                      Still over 16 MB at the lowest useful quality — this clip is too long to
                      send whole. Trim it, or send it in two parts.
                    </span>
                  )}
                </span>
                {chosen && (
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-green-on-shell">
                    <VIcon.Check />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </Group>

      <Group
        title="Improve quality"
        collapsible
        id="export.symptom"
        defaultOpen={false}
        active={symptom !== null && symptom !== "none"}
        note="Clean up a clip that looks soft, blocky or noisy on the way out."
      >
        {/* Named by the symptom, not by the filter. Seven words like
            "deblock" and "clarity" are seven unknowns to someone who only
            knows their clip looks bad; three symptoms are three things
            anyone can check by looking at their own footage. The expert
            sliders are all still there under "Set it myself". */}
        <Hint>What is wrong with it? Drag the divider to compare.</Hint>
        <EnhancePreview
          api={api}
          enhance={settings.enhance}
          width={480}
          height={270}
          kernel={settings.scaleKernel}
        />
        <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
          {SYMPTOMS.map((s) => (
            <Chip
              key={s.id}
              title={s.hint}
              active={symptom === s.id}
              onClick={() => setSettings((cur) => ({ ...cur, enhance: { ...s.value } }))}
            >
              {s.label}
            </Chip>
          ))}
        </div>
        <p className="mt-2 text-[0.8125rem] leading-[1.5] text-shell-text">
          {SYMPTOMS.find((s) => s.id === symptom)?.hint ??
            "Your own settings. The sliders behind “Set it myself” are what moved."}
        </p>
        <p className="mt-2 rounded-[9px] border border-shell-line bg-shell-3/60 px-2.5 py-2 text-[0.8125rem] leading-[1.5] text-shell-text">
          This cleans up what is there. It cannot add detail that was never recorded.
        </p>
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------------------
   The second screen: the things that are not a video file
--------------------------------------------------------------------------- */

export function ExportOther({
  settings,
  duration,
  onBack,
  onAudio,
  onFrame,
  onGif,
  busy,
}: {
  settings: ExportSettings;
  duration: number;
  onBack: () => void;
  onAudio: () => void;
  onFrame: () => void;
  onGif: () => void;
  busy: boolean;
}) {
  // A GIF is one palette per frame and no inter-frame compression, so the
  // honest estimate is bytes-per-pixel-per-frame rather than a bitrate. ~0.22
  // bytes per pixel after LZW on typical footage, measured on this encoder's
  // own output; the long edge is additionally capped at 1280 by the exporter.
  const gifFps = Math.max(5, Math.min(15, Math.round(settings.frameRate)));
  const scale = Math.min(1, 1280 / Math.max(settings.width, settings.height));
  const gifBytes = Math.round(
    settings.width * scale * settings.height * scale * 0.22 * gifFps * Math.min(duration, 600),
  );

  return (
    <Group title="Not a video file">
      <div className="grid gap-2">
        <Choice
          title="Just the sound"
          hint="The mixed soundtrack on its own, as an .m4a. Finishes in seconds however long the video is."
          onClick={onAudio}
          disabled={busy}
        />
        <Choice
          title="This frame as a picture"
          hint="A PNG of the frame under the playhead, at the full export size and with the clean-up pass applied."
          onClick={onFrame}
          disabled={busy}
        />
        <Choice
          title="A looping GIF"
          hint={`${gifFps} frames a second, loops forever, plays anywhere. Rough size: ${(gifBytes / 1e6).toFixed(0)} MB — GIFs are enormous, so keep it short.`}
          onClick={onGif}
          disabled={busy}
        />
      </div>
      <button
        type="button"
        onClick={onBack}
        className="mt-3 text-[0.8125rem] font-semibold text-green-on-shell hover:text-shell-ink"
      >
        ← Back to where it is going
      </button>
    </Group>
  );
}

function Choice({
  title,
  hint,
  onClick,
  disabled,
}: {
  title: string;
  hint: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-[11px] border border-shell-line bg-shell-3 p-3 text-left transition-colors hover:border-green-on-shell/60 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span className="block text-[0.9375rem] font-semibold text-shell-ink">{title}</span>
      <span className="mt-0.5 block text-[0.8125rem] leading-[1.45] text-shell-text">{hint}</span>
    </button>
  );
}
